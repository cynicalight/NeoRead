// Headless, offline entrypoint checks. The model/search endpoints are local;
// pnpm, npm, Go, SQLite, the packaged Pi SDK and the shell are real.
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { proxyEnvironment } from "./agent-network.mjs";

const dir = await realpath(await mkdtemp(join(tmpdir(), "cli-workbench-")));
const modelKey = "synthetic-model";
const searchKey = "synthetic-search";
const model = "cli-test";
let web = false;
let step = 0;
const failures = [];
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/sample.pdf") {
      res.end(await readFile("apps/web/public/samples/reading-notes.pdf"));
      return;
    }
    const raw = await text(req);
    const body = JSON.parse(raw);
    assert(!raw.includes(searchKey) && !raw.includes(modelKey));
    if (req.url.startsWith("/v1/tools/")) {
      assert(web && req.headers.authorization === "Bearer " + searchKey);
      if (req.url === "/v1/tools/search") {
        assert.equal(body.count, 10);
        res.end(
          JSON.stringify({
            results: [
              {
                title: "Fixture",
                url: "https://1.1.1.1/fixture",
                summary: "summary-proof",
              },
            ],
          }),
        );
      } else {
        assert.equal(req.url, "/v1/tools/fetch");
        assert.equal(body.url, "https://1.1.1.1/fixture");
        res.end(JSON.stringify({ title: "Fixture", content: "page-proof" }));
      }
      return;
    }
    assert.equal(req.headers.authorization, "Bearer " + modelKey);
    assert.equal(body.model, model);
    const tools = body.tools.map((t) => t.function.name);
    for (const name of ["web_search", "web_fetch"])
      assert.equal(tools.includes(name), web);
    assert(tools.includes("bash") && tools.includes("library_import"));
    assert(raw.includes("cli-attachment-proof"));
    assert(raw.includes("Reading with a question") && !raw.includes("%PDF-"));
    res.setHeader("Content-Type", "text/event-stream");
    const send = (delta, finish_reason) =>
      res.write(
        "data: " +
          JSON.stringify({
            model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    const calls = [
      ["web_search", { query: "fixture" }],
      ["web_fetch", { url: "https://1.1.1.1/fixture" }, "summary-proof"],
      [
        "bash",
        {
          command:
            "test -z \"$CLI_SECRET_TEST\" && curl --noproxy '*' -fsS " +
            url +
            "/sample.pdf -o sample.pdf && printf downloaded",
        },
        "page-proof",
      ],
      [
        "library_import",
        { library: "papers", paths: [join(dir, "sample.pdf")] },
        "downloaded",
      ],
      [
        "library_import",
        { library: "papers", paths: [join(dir, "sample.pdf")] },
        "imported",
      ],
    ];
    const i = step++;
    if (web && i < calls.length) {
      const [name, args, proof] = calls[i];
      if (proof) assert(raw.includes(proof));
      send(
        {
          tool_calls: [
            {
              index: 0,
              id: "fixture_" + i,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        null,
      );
      send({}, "tool_calls");
    } else {
      if (web) assert(raw.includes("existing"));
      send({ content: "cli-ok" }, null);
      send({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  } catch (err) {
    failures.push(err);
    res.statusCode = 400;
    res.end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = "http://127.0.0.1:" + server.address().port;
try {
  assert.throws(() =>
    proxyEnvironment({ HTTP_PROXY: "http://name:private@localhost:1" }),
  );
  assert.throws(() =>
    proxyEnvironment({ HTTPS_PROXY: "http://localhost:1/?secret=invalid" }),
  );
  assert.equal(
    proxyEnvironment({ https_proxy: "http://localhost:1234" }).HTTPS_PROXY,
    "http://localhost:1234",
  );
  await writeFile(join(dir, "note.md"), "cli-attachment-proof");
  await writeFile(
    join(dir, "input.pdf"),
    await readFile("apps/web/public/samples/reading-notes.pdf"),
  );
  // A local rejecting proxy proves actual routing without contacting a model.
  let connects = 0;
  server.on("connect", (req, socket) => {
    if (req.url === "fixture.invalid:443") connects++;
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  });
  const probe = spawn(
    process.execPath,
    [
      "scripts/agent-run.mjs",
      "run",
      "--provider",
      "api",
      "--api-url",
      "https://fixture.invalid",
      "--model",
      model,
      "--api-tools",
      "--prompt",
      "proxy check",
    ],
    {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NEOREAD_CLI_PROXY: "env",
        HTTPS_PROXY: url,
      },
      stdio: ["ignore", "pipe", "inherit"],
      timeout: 90000,
    },
  );
  const probeExit = once(probe, "exit");
  const denied = await text(probe.stdout);
  assert.equal((await probeExit)[0], 1);
  assert.equal(connects, 1);
  assert.match(denied, /"event":"error"/);
  console.log(JSON.stringify({ proxyConnects: connects, rejected: true }));
  for (const runner of ["npm", "pnpm"]) {
    step = 0;
    web = runner === "pnpm";
    const args = runner === "npm" ? ["run", "agent:run", "--"] : ["agent:run"];
    args.push(
      "--provider",
      "api",
      "--model",
      model,
      "--api-url",
      url,
      "--api-tools",
      "--api-key-stdin",
      "--search-provider",
      "deepseek",
      "--search-url",
      url,
      "--search-key-stdin",
      web ? "--web-search" : "--web-search=false",
      "--permission",
      "full-access",
      "--workspace",
      dir,
      "--attach",
      "note.md",
      "--attach",
      "input.pdf",
      "--prompt",
      "offline fixture",
    );
    const p = spawn(runner, args, {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE,
        SystemRoot: process.env.SystemRoot,
        CLI_SECRET_TEST: "do-not-forward",
        NEOREAD_CLI_PROXY: "env",
        HTTP_PROXY: "http://127.0.0.1:1",
        HTTPS_PROXY: "http://127.0.0.1:1",
        NO_PROXY: "localhost,127.0.0.1,::1",
      },
      stdio: ["pipe", "pipe", "inherit"],
      timeout: 90000,
    });
    const exit = once(p, "exit");
    p.stdin.end(modelKey + "\n" + searchKey + "\n");
    const output = await text(p.stdout);
    assert(!output.includes(modelKey) && !output.includes(searchKey));
    const events = output
      .split("\n")
      .filter((v) => v.startsWith("{"))
      .map((v) => JSON.parse(v));
    if (failures.length) throw failures[0];
    const [code] = await exit;
    assert.equal(code, 0, events.at(-1)?.error);
    assert.equal(events.at(-1)?.text, "cli-ok");
    assert.equal(events.at(-1).documents.length, web ? 1 : 0);
    assert.equal(step, web ? 6 : 1);
    console.log(
      JSON.stringify({
        runner,
        web,
        modelCalls: step,
        documents: events.at(-1).documents.length,
        exit: code,
      }),
    );
  }
} finally {
  server.close();
  await rm(dir, { recursive: true, force: true });
}
