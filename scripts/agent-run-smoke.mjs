// Only the OpenAI endpoint is scripted. All tool results come back through Pi.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { json } from "node:stream/consumers";

export function sendFixtureReply(res, model, index, call, answer) {
  res.setHeader("Content-Type", "text/event-stream");
  const send = (delta, finish_reason) => {
    const choices = [{ index: 0, delta, finish_reason }];
    res.write(`data: ${JSON.stringify({ model, choices })}\n\n`);
  };
  if (call) {
    const [name, args] = call;
    send(
      {
        tool_calls: [
          {
            index: 0,
            id: `fixture_${index}`,
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      },
      null,
    );
  } else {
    send({ content: answer }, null);
  }
  send({}, call ? "tool_calls" : "stop");
  res.end("data: [DONE]\n\n");
}

// The model asks Pi to write this file, then asks the shell to run it twice.
// A fixed ZipInfo timestamp makes both the input and the workbook deterministic.
const workbook = `import sys
from zipfile import ZipFile, ZipInfo

ns = 'http://schemas.openxmlformats.org/'
rel = ns + 'officeDocument/2006/relationships'
sheet = ns + 'spreadsheetml/2006/main'
media = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
with ZipFile(sys.argv[1], 'x') as z:
    def part(path, xml):
        z.writestr(ZipInfo(path), xml)
    def link(path, kind, target):
        part(path, f'<Relationships xmlns="{ns}package/2006/relationships"><Relationship Id="rId1" Type="{rel}/{kind}" Target="{target}"/></Relationships>')
    part('[Content_Types].xml', f'''<Types xmlns="{ns}package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="{media}sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="{media}worksheet+xml"/>
    </Types>''')
    link('_rels/.rels', 'officeDocument', 'xl/workbook.xml')
    link('xl/_rels/workbook.xml.rels', 'worksheet', 'worksheets/sheet1.xml')
    part('xl/workbook.xml', f'<workbook xmlns="{sheet}" xmlns:r="{rel}"><sheets><sheet name="Notes" sheetId="1" r:id="rId1"/></sheets></workbook>')
    part('xl/worksheets/sheet1.xml', f'''<worksheet xmlns="{sheet}"><sheetData><row r="1">
      <c r="A1" t="inlineStr"><is><t>NeoRead</t></is></c><c r="B1"><v>42</v></c>
    </row></sheetData></worksheet>''')
print('workbook-written')
`;

const inspectWorkbook = `from zipfile import ZipFile
from xml.etree import ElementTree as ET
with ZipFile('notes.xlsx') as z:
    assert z.testzip() is None
    parts = {name: ET.fromstring(z.read(name)) for name in z.namelist()}
    assert len(parts['[Content_Types].xml']) == 4
    book = parts['_rels/.rels'][0].attrib['Target']
    assert parts[book][0][0].attrib['name'] == 'Notes'
    sheet = parts['xl/_rels/workbook.xml.rels'][0].attrib['Target']
    cells = parts['xl/' + sheet][0][0]
    assert [(cell.attrib['r'], ''.join(cell.itertext())) for cell in cells] == [('A1','NeoRead'), ('B1','42')]
`;

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const model = "neoread-offline";
const windows = process.platform === "win32";
const shell = windows ? "powershell" : "bash";
const python = windows ? "python" : "python3";

async function scenario(
  run,
  dir,
  permission,
  flags,
  calls,
  expected,
  answer = () => `ok:${permission}`,
) {
  let step = 0;
  let failure;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, "POST");
      const body = await json(req);
      assert.equal(body.model, model);
      const names = body.tools.map((t) => t.function.name);
      assert(
        !names.some((n) => n.startsWith("workspace_") || n.startsWith("web_")),
      );
      if (permission === "read-only") {
        for (const name of [shell, "write", "edit", "library_import"])
          assert(!names.includes(name), `只读模式出现了 ${name}`);
      }
      const index = step++;
      assert(index <= calls.length, "模型请求重复");
      if (index) {
        const result = body.messages.findLast((m) => m.role === "tool");
        assert.equal(
          result?.tool_call_id,
          `fixture_${index - 1}`,
          "工具结果错位",
        );
        await calls[index - 1][2]?.(result.content, body.messages);
      }
      const call = calls[index];
      if (call) assert(names.includes(call[0]), `缺少工具 ${call[0]}`);
      sendFixtureReply(res, model, index, call, call ? "" : answer());
    } catch (err) {
      failure ??= err;
      res.writeHead(400).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { code, output } = await run([
      "--provider",
      "api",
      "--model",
      model,
      "--api-url",
      `http://127.0.0.1:${server.address().port}/v1`,
      "--api-tools",
      "--api-vision",
      "--web-search=false",
      "--workspace",
      dir,
      "--prompt",
      `离线工具验收：${permission}`,
      ...flags,
    ]);
    if (failure) throw failure;
    assert(output.trim(), "CLI 未返回 JSONL，请检查 Go 宿主和 Pi 运行环境");
    const events = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const start = events[0];
    const end = events.at(-1);
    assert.equal(code, 0, end.error ?? "CLI 异常结束");
    assert.equal(start.event, "started");
    assert.equal(start.permission, permission);
    assert.equal(
      start.approval,
      permission === "read-only" ? "each" : "default",
    );
    assert.equal(start.workExtensions, false);
    assert.equal(start.webSearch, false);
    assert.equal(step, calls.length + 1);
    assert.equal(end.event, "done");
    assert.equal(end.runId, start.runId);
    assert.equal(end.sessionId, start.sessionId);
    assert.equal(end.focusedDocumentId, start.focusedDocumentId);
    assert.equal(end.text, answer());
    const approvals = events.filter((e) => e.event === "approval");
    const decisions = events.filter((e) => e.event === "approval_end");
    assert.equal(decisions.length, approvals.length);
    const actual = approvals.map((a, i) => {
      assert(a.id && a.id === decisions[i].id, "审批事件错位");
      assert(!("args" in a), "不应输出原始工具参数");
      if (permission === "default") assert(a.reason, "缺少审批原因");
      return [a.name, decisions[i].decision, a.canRemember];
    });
    assert.deepEqual(actual, expected);
    return end;
  } catch (err) {
    throw Error(`${permission} 第 ${step} 次模型请求：${err.message}`, {
      cause: err,
    });
  } finally {
    server.close();
  }
}

export async function runSmoke(home, env, run) {
  const dir = join(home, "work");
  const library = join(home, "library");
  await mkdir(dir);
  const pdf = await readFile("apps/web/public/samples/reading-notes.pdf");
  const lines = "正文：保留这一行，不能截断。\n".repeat(4096);
  const oldText = "## 待核对的末节";
  const newText = "## 已核对的末节";
  const note = `${lines}${oldText}\n结尾\n`;
  await writeFile(join(dir, "long.md"), note);
  await writeFile(join(dir, "pixel.png"), Buffer.from(png, "base64"));
  await writeFile(join(dir, "paper.pdf"), pdf);
  const importArgs = { library: "papers", paths: [join(dir, "paper.pdf")] };
  const imported = (content, status) => {
    const { items, failed } = JSON.parse(content);
    assert.equal(failed, 0);
    assert.equal(items.length, 1);
    assert.equal(items[0].status, status);
    return items[0].document.id;
  };
  let documentId;
  const explicitPage = { fromPage: 1, toPage: 1 };
  const denied = () =>
    assert.rejects(stat(join(dir, "denied.xlsx")), { code: "ENOENT" });
  const done = await scenario(
    run,
    dir,
    "default",
    [
      "--library-out",
      library,
      "--approval-answer",
      "deny",
      "--approval-answer",
      "approve",
    ],
    [
      [
        "read",
        { path: "pixel.png" },
        (_, messages) => {
          assert(
            messages.some(
              (m) =>
                Array.isArray(m.content) &&
                m.content.some(
                  (part) =>
                    part.image_url?.url === `data:image/png;base64,${png}`,
                ),
            ),
            "模型未收到原始图片",
          );
        },
      ],
      [
        "read",
        { path: "long.md", offset: 4097, limit: 2 },
        (text) => {
          assert(
            text.includes(oldText) && !text.includes("正文"),
            "长文定位失败",
          );
        },
      ],
      ["edit", { path: "long.md", edits: [{ oldText, newText }] }],
      ["write", { path: "workbook.py", content: workbook }],
      [shell, { command: `${python} -I workbook.py denied.xlsx` }, denied],
      [
        shell,
        { command: `${python} -I workbook.py notes.xlsx` },
        (text) => {
          assert(
            text.includes("workbook-written"),
            "未生成 Excel，请检查 Python 3 和 Shell",
          );
        },
      ],
      [
        "library_import",
        importArgs,
        (text) => {
          documentId = imported(text, "imported");
          explicitPage.documentId = documentId;
        },
      ],
      [
        "library_import",
        importArgs,
        (text) => assert.equal(imported(text, "existing"), documentId),
      ],
      [
        "read_passage",
        explicitPage,
        (text) => {
          const { items } = JSON.parse(text);
          assert(
            items.some(
              (item) =>
                item.location.page === 1 &&
                item.sourceId &&
                /Start\s+with\s+a\s+question/.test(item.text),
            ),
            "无焦点时未能按文档 ID 读取刚导入的 PDF",
          );
        },
      ],
      [
        "present_artifact",
        { title: "验收工作簿", path: "notes.xlsx" },
        (text) => {
          assert.equal(JSON.parse(text).staged, true);
        },
      ],
    ],
    [
      [shell, "deny", false],
      [shell, "approve", false],
    ],
  );
  await denied();
  assert(
    (await readFile(join(dir, "long.md"), "utf8")) ===
      note.replace(oldText, newText),
    "长文修改不准确",
  );
  assert.equal(done.documents.length, 1);
  assert.equal(done.documents[0].id, documentId);
  assert.equal(done.documents[0].library, "papers");
  const stored = await readFile(join(library, "papers", `${documentId}.pdf`));
  assert(stored.equals(pdf), "PDF 原件不一致");
  execFileSync(python, ["-I", "-c", inspectWorkbook], { env, cwd: dir });
  const xlsx = done.artifacts.find((a) => a.filename === "notes.xlsx");
  assert.equal(xlsx?.kind, "file");
  assert.equal(xlsx.size, (await stat(join(dir, "notes.xlsx"))).size);
  console.log(
    JSON.stringify({
      event: "smoke",
      permission: "default",
      image: "pixel.png",
      editedLine: 4097,
      script: "workbook.py",
      deniedFileAbsent: true,
      workbook: xlsx.filename,
      bytes: xlsx.size,
      cells: ["NeoRead", 42],
      imports: ["imported", "existing"],
      readByDocumentId: true,
      documents: done.documents.length,
    }),
  );
  await scenario(
    run,
    dir,
    "read-only",
    [
      "--permission",
      "read-only",
      "--approval",
      "each",
      "--approval-answer",
      "approve",
    ],
    [
      [
        "read",
        { path: "long.md", offset: 4097, limit: 1 },
        (text) => {
          assert(text.includes(newText), "只读模式未读到修改后的末节");
        },
      ],
    ],
    [["read", "approve", false]],
  );
  console.log(
    JSON.stringify({
      event: "smoke",
      permission: "read-only",
      approval: "each",
      read: "long.md",
    }),
  );
  const command = windows
    ? "Set-Content full.txt full-ok -Encoding ascii"
    : "printf full-ok > full.txt";
  await scenario(
    run,
    dir,
    "full-access",
    ["--permission", "full-access"],
    [[shell, { command }]],
    [],
  );
  assert.equal(
    (await readFile(join(dir, "full.txt"), "utf8")).trim(),
    "full-ok",
  );
  console.log(
    JSON.stringify({
      event: "smoke",
      permission: "full-access",
      approvals: 0,
      written: "full.txt",
    }),
  );
  await writeFile(
    join(dir, "book.epub"),
    await readFile("apps/web/public/samples/the-art-of-reading.epub"),
  );
  let passage;
  let corpusRevision;
  const focused = await scenario(
    run,
    dir,
    "default",
    [
      "--library",
      "papers,books",
      "--focus-document",
      "papers:paper.pdf",
      "--page",
      "2",
      "--seed",
      "books:book.epub",
    ],
    [
      [
        "library_status",
        {},
        (text, messages) => {
          const status = JSON.parse(text);
          assert.equal(status.documents, 2, "聚焦不应限制书库范围");
          assert.equal(status.currentDocumentId, documentId);
          const prompt = messages
            .filter((m) => m.role === "user")
            .flatMap((m) => m.content)
            .map((part) => (typeof part === "string" ? part : part.text))
            .join("");
          assert.match(prompt, /"fromPage":2,"toPage":2/);
          assert.doesNotMatch(prompt, /Preserve\s+the\s+source\s+location/);
        },
      ],
      [
        "read_passage",
        { fromPage: 2, toPage: 2 },
        (text) => {
          const payload = JSON.parse(text);
          corpusRevision = payload.corpusRevision;
          assert(corpusRevision, "缺少顶层 corpusRevision");
          passage = payload.items.find((p) =>
            /Preserve\s+the\s+source\s+location/.test(p.text),
          );
          assert(passage?.sourceId, "缺少原文与可引用来源");
          assert.equal(passage.corpusRevision, undefined);
          assert.equal(passage.contentHash, undefined);
          assert.equal(passage.location.page, 2);
        },
      ],
      [
        "present_artifact",
        { title: "阅读笔记", markdown: "笔记应保留原文位置。", publish: true },
        (text) => assert.equal(JSON.parse(text).publishesOnCompletion, true),
      ],
    ],
    [],
    () => `笔记应保留原文位置 [${passage.sourceId}]`,
  );
  assert.equal(focused.focusedDocumentId, documentId);
  assert.deepEqual(focused.readingLocation, { type: "pdf", page: 2 });
  assert.equal(focused.references.length, 1);
  const [ref] = focused.references;
  assert.equal(ref.sourceId, passage.sourceId);
  assert.equal(ref.corpusRevision, corpusRevision);
  assert.equal(
    ref.contentHash,
    createHash("sha256").update(passage.text).digest("hex"),
  );
  assert.equal(ref.location.page, 2);
  assert(
    focused.artifacts.some(
      (a) => a.kind === "markdown" && a.messageId === focused.messageId,
    ),
    "聚焦文档后未保存本轮报告",
  );
  console.log(
    JSON.stringify({
      event: "smoke",
      permission: "default",
      page: ref.location.page,
      cited: ref.sourceId,
      documents: focused.documents.length,
      report: "阅读笔记",
    }),
  );
  console.log(JSON.stringify({ event: "done", smoke: true, cases: 4 }));
}
