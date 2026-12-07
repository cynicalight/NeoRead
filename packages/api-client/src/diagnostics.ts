import {
  diagnosticError,
  diagnosticRoute,
  type DiagnosticEvent,
} from "../../neoread-core/src/diagnostics";

let reporter: ((event: DiagnosticEvent) => void) | undefined;
export function setDiagnosticReporter(next?: (event: DiagnosticEvent) => void) {
  reporter = next;
}
export function reportDiagnostic(event: DiagnosticEvent) {
  try {
    reporter?.(event);
  } catch {
    /* Logging cannot change API behavior. */
  }
}
const readMethods: Record<string, true> = {
  GET: true,
  HEAD: true,
  OPTIONS: true,
};
/**
 * Routine fast reads (polling, chapters) were over 90% of all log lines;
 * writes, failures and slow calls are what a diagnosis needs.
 */
export function reportRequestFinish(
  event: DiagnosticEvent & { method: string; status?: number },
) {
  if (
    readMethods[event.method.toUpperCase()] &&
    event.status !== undefined &&
    event.status < 400 &&
    (event.durationMs ?? 0) < 1000
  )
    return;
  reportDiagnostic(event);
}
export async function diagnosticFetch(path: string, init: RequestInit = {}) {
  const started = performance.now();
  const route = diagnosticRoute(path);
  const method = init.method || "GET";
  try {
    const response = await fetch(path, init);
    reportRequestFinish({
      level: response.ok ? "info" : "error",
      event: "api.finish",
      route,
      method,
      status: response.status,
      requestId: response.headers.get("X-NeoRead-Request-ID") || undefined,
      durationMs: Math.round(performance.now() - started),
    });
    return response;
  } catch (error) {
    reportDiagnostic({
      level: init.signal?.aborted ? "info" : "error",
      event: init.signal?.aborted ? "api.cancelled" : "api.failed",
      route,
      method,
      durationMs: Math.round(performance.now() - started),
      ...diagnosticError(error),
    });
    throw error;
  }
}
