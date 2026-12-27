import { afterEach, expect, it, vi } from "vitest";
import { diagnosticFetch, reportRequestFinish, setDiagnosticReporter } from "./diagnostics";
afterEach(() => {
  setDiagnosticReporter();
  vi.unstubAllGlobals();
});

it("distinguishes session operations without recording turn identifiers or filters", async () => {
  const report = vi.fn();
  setDiagnosticReporter(report);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
  await diagnosticFetch("/api/chat-sessions?workspaceId=private&documentId=paper");
  await diagnosticFetch("/api/chat-sessions/thread/runs/turn/read-sources/attempt/source");
  expect(report.mock.calls.map(([event]) => event.route)).toEqual([
    "/api/chat-sessions",
    "/api/chat-sessions/:id/runs/:id/read-sources/:id/:id",
  ]);
});
it("drops routine fast reads but keeps writes, failures and slow calls", () => {
  const report = vi.fn();
  setDiagnosticReporter(report);
  const finish = (method: string, status: number, durationMs?: number) =>
    reportRequestFinish({
      level: "info",
      event: "api.finish",
      method,
      status,
      durationMs,
    });
  finish("GET", 200, 12);
  finish("get", 304);
  finish("GET", 200, 1500);
  finish("GET", 500, 3);
  finish("POST", 200, 3);
  expect(report.mock.calls.map(([e]) => `${e.method} ${e.status}`)).toEqual([
    "GET 200",
    "GET 500",
    "POST 200",
  ]);
});
