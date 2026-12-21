// A syntactically valid identifier can still be a name, hostname or secret.
// Allow new combinations of protocol words, not arbitrary provider strings.
const words = new Set(
  "response message content block start stop delta done added completed failed incomplete created in progress queued cancelled error output item text part reasoning summary encrypted annotation function call arguments refusal safety moderation policy filter check blocked warning notice update metadata status usage limit rate custom tool input search file web code interpreter image generation partial audio transcript new future event unknown experimental extension ping keep alive heartbeat server processing analysis classification guardrail triggered violation result results redacted sensitive restricted token tokens count context window compaction applied".split(
    " ",
  ),
);
export function safeProviderEvent(value: unknown): string {
  if (value === "none" || value === "") return "none";
  if (
    typeof value !== "string" ||
    value.length > 64 ||
    !/^(?:response\.|message_|content_block_)[a-z._]+$/.test(value)
  )
    return "unrecognized";
  return value.split(/[._]/).every((word) => words.has(word))
    ? value
    : "unrecognized";
}
