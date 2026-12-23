import { createHash } from "node:crypto";
import { writeSync } from "node:fs";
import { freemem, totalmem } from "node:os";

let currentStage = "bootstrap";
let currentPage = 0;
const started = performance.now();

export function stage(value: string, page = 0, onnxVersion = "") {
  currentStage = value;
  currentPage = page;
  emit({ status: "start", onnxVersion });
}

export function safeError(error: unknown) {
  const value = error as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
    cause?: unknown;
  } | null;
  const name = typeof value?.name === "string" ? value.name : "";
  let code = typeof value?.code === "string" ? value.code : "";
  let cause = value?.cause;
  // Native binding wrappers often put the loader code on Error.cause.
  for (let depth = 0; !code && cause && depth < 4; depth++) {
    const nested = cause as { code?: unknown; cause?: unknown };
    if (typeof nested.code === "string") code = nested.code;
    cause = nested.cause;
  }
  const message = typeof value?.message === "string" ? value.message : "";
  return {
    errorType: [
      "Error",
      "TypeError",
      "RangeError",
      "SyntaxError",
      "PasswordException",
      "InvalidPDFException",
      "MissingPDFException",
      "UnknownErrorException",
    ].includes(name)
      ? name
      : "unknown",
    errorCode: [
      "ENOENT",
      "EACCES",
      "EPERM",
      "ENOSPC",
      "ENOMEM",
      "ERR_DLOPEN_FAILED",
      "MODULE_NOT_FOUND",
      "ERR_MODULE_NOT_FOUND",
    ].includes(code)
      ? code
      : "unknown",
    // Messages can contain document text, paths, or credentials. Keep only a
    // fingerprint to correlate failures, never their raw message or stack.
    errorFingerprint: createHash("sha256")
      .update(name + "\n" + code + "\n" + message)
      .digest("hex")
      .slice(0, 16),
  };
}

// Node's Windows loader often exposes only the localized system message.
// Never send the message (which includes the module path) to the parent.
export function windowsLoaderError(error: unknown) {
  for (let depth = 0; error && depth < 5; depth++) {
    const { win32Code, winerror, message, cause } = error as {
      win32Code?: unknown;
      winerror?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    const code = win32Code ?? winerror;
    if (
      typeof code === "number" &&
      Number.isInteger(code) &&
      code > 0 &&
      code <= 65535
    )
      return { windowsError: code, windowsErrorSource: "native" };
    if (typeof message === "string") {
      const first = message.split(/\r?\n/, 1)[0] ?? "";
      const known = [
        [/access is denied|拒绝访问/i, 5],
        [/specified module could not be found|找不到指定的模块/i, 126],
        [/specified procedure could not be found|找不到指定的程序/i, 127],
        [/not a valid win32 application|不是有效的 win32 应用程序/i, 193],
        [/filename or extension is too long|文件名或扩展名太长/i, 206],
        [/initialization routine failed|初始化例程失败/i, 1114],
      ] as const;
      for (const [pattern, windowsError] of known) {
        if (pattern.test(first))
          return { windowsError, windowsErrorSource: "message" };
      }
    }
    error = cause;
  }
  return { windowsErrorSource: "unknown" };
}

export function failure(error: unknown, component: string) {
  emit({
    status: "failed",
    ...safeError(error),
    ...(component && { component }),
    ...(process.platform === "win32" && component && windowsLoaderError(error)),
  });
}

function emit(fields: Record<string, string | number | undefined>) {
  const memory = process.memoryUsage();
  // Flush before entering native code: an abrupt process termination must not
  // lose the last stage in Node's asynchronous pipe buffer.
  writeSync(
    1,
    JSON.stringify({
      event: "diagnostic",
      nodeVersion: process.versions.node,
      electronVersion: process.versions.electron ?? "",
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      externalBytes: memory.external,
      freeMemoryBytes: freemem(),
      totalMemoryBytes: totalmem(),
      stage: currentStage,
      page: currentPage,
      durationMs: Math.round(performance.now() - started),
      ...fields,
    }) + "\n",
  );
}
