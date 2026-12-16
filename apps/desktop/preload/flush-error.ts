/**
 * Text for the "阅读数据尚未保存" dialog. A rejected Error shows its own
 * message instead of "Error: …"; the result is never empty, because an empty
 * detail would let the window close as if the save had succeeded.
 */
export function flushErrorDetail(error: unknown) {
  const message =
    typeof error === "object" && error !== null && "message" in error
      ? String(error.message)
      : "";
  return message || String(error) || "保存失败";
}
