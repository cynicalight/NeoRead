// Brands the provider icon already shows (see ProviderIdentity), so the
// compact label can drop them without losing which vendor the model is from.
const vendorPrefix =
  /^(?:claude|gemini|gpt|openai|qwen|deepseek|glm|kimi)[\s_-]+(?=\S)/i;

/** A model's name without its vendor prefix, for places that already show the
 * vendor icon: `gpt-6.2-astra` → `6.2 astra`, `Claude Sonnet 5.5` → `Sonnet 5.5`.
 * Names from other vendors are returned unchanged. */
export function compactModelName(name: string) {
  const trimmed = name.trim();
  const prefix = vendorPrefix.exec(trimmed);
  if (!prefix) return name;
  const rest = trimmed
    .slice(prefix[0].length)
    // Hyphenated IDs spell versions as `4-5`; show them as `4.5`.
    .replace(/(?<=(?:^|[\s_-])\d{1,2})-(?=\d{1,2}(?:$|[\s_-]))/g, ".")
    .replace(/[\s_-]+/g, " ")
    .trim();
  return rest || name;
}
