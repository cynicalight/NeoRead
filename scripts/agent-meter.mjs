// Observe the real packaged entry point. Never log payloads or change pipe flow.
import { appendFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
const trace = process.env.NEOREAD_AGENT_TRACE;
const measureTranslation = Boolean(process.env.NEOREAD_TRANSLATION_LAB);
const modules = new Set();
if (measureTranslation) {
  registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      const name = url.match(
        /\/@earendil-works\/(pi-ai|pi-coding-agent)\//,
      )?.[1];
      if (name) modules.add(name);
      return loaded;
    },
  });
}
const decoder = new StringDecoder();
let partial = "";
function count(direction, line) {
  const frame = JSON.parse(line);
  const body = frame.params ?? frame.result ?? frame.error ?? frame;
  const attempt =
    body.attemptId ??
    (frame.method?.endsWith("/start") ? frame.id : undefined) ??
    body.input?.runId ??
    body.runId ??
    "";
  const sync = body.history?.mode ?? (body.input?.entries ? "full" : "");
  appendFileSync(
    trace,
    JSON.stringify({
      pid: process.pid,
      attempt,
      direction,
      bytes: Buffer.byteLength(line),
      sync,
      kind: frame.method ?? frame.type ?? "response",
      ...(measureTranslation && {
        modules: [...modules],
        chat: Boolean(body.input?.tools?.length),
        firstTextAt:
          frame.method === "item/text/delta" && body.text
            ? performance.timeOrigin + performance.now()
            : undefined,
        entries: body.entries?.length,
        failed: Boolean(frame.error),
      }),
    }) + "\n",
  );
}
const emit = process.stdin.emit;
process.stdin.emit = function (event, ...args) {
  if (event === "data") {
    partial += decoder.write(args[0]);
    let end;
    while ((end = partial.indexOf("\n")) !== -1) {
      count("in", partial.slice(0, end + 1));
      partial = partial.slice(end + 1);
    }
  }
  return emit.call(this, event, ...args);
};
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (line, ...args) => {
  count("out", line);
  return write(line, ...args);
};
await import(
  measureTranslation
    ? "../apps/agent/dist/main.mjs"
    : pathToFileURL(process.env.NEOREAD_AGENT_LAB_ENTRY).href
);
