import { afterEach, expect, it, vi } from "vitest";
import { reportRequestFinish, setDiagnosticReporter } from "./diagnostics";
afterEach(() => setDiagnosticReporter());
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
