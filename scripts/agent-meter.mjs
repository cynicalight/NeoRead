// Observe the real packaged entry point. Never log payloads or change pipe flow.
import { appendFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
const trace = process.env.NEOREAD_AGENT_TRACE;
const decoder = new StringDecoder();
let partial = "";
function count(direction, line) {
  const frame = JSON.parse(line);
  const body = frame.params ?? frame.result ?? frame.error ?? frame;
  const attempt =
    body.attemptId ??
    (frame.method === "turn/start" ? frame.id : undefined) ??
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
await import("../apps/agent/dist/main.mjs");
