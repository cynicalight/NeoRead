// Adapted from Orca (MIT), see public/orca-rail-LICENSE.txt.
/** The rail never draws more ticks than this; a longer thread is sampled and listed. */
export const NATIVE_CHAT_RAIL_MAX_TICKS = 20;

/** Each tick's hit height: 4.5px padding either side of a 2px mark. */
export const NATIVE_CHAT_RAIL_TICK_PITCH_PX = 11;
const NATIVE_CHAT_RAIL_MIN_TICKS = 3;
/** The rail is centered in the list, so this share leaves room above and below it before the composer. */
const NATIVE_CHAT_RAIL_MAX_HEIGHT_SHARE = 0.7;

/** Ticks that fit within 70% of the list pane's height, capped at the long-thread maximum. */
export function nativeChatRailTickCapacity(listHeight: number): number {
  const fit = Math.floor(
    (listHeight * NATIVE_CHAT_RAIL_MAX_HEIGHT_SHARE) /
      NATIVE_CHAT_RAIL_TICK_PITCH_PX,
  );
  return Math.min(
    NATIVE_CHAT_RAIL_MAX_TICKS,
    Math.max(NATIVE_CHAT_RAIL_MIN_TICKS, fit),
  );
}

export type NativeChatRailItem = {
  id: string;
  raw: string;
  sent: string;
  text: string;
  timestamp: number | null;
  hasImages: boolean;
};
// Orca's assistantReplyProse, applied to NeoRead's saved or in-flight Markdown.
export function replyPreview(markdown: string) {
  let fence = "";
  let result = "";
  for (const [raw] of markdown.matchAll(/[^\r\n]+/g)) {
    const line = raw.trim();
    if (fence) {
      if (line.startsWith(fence) && !line.replaceAll(fence.charAt(0), ""))
        fence = "";
      continue;
    }
    fence = line.match(/^(`{3,}|~{3,})/)?.[0] ?? "";
    if (fence) continue;
    const text = line
      .replace(/^(?:[#>]+|[-*+]|\d+[.)])\s+/, "")
      .replace(/\*\*|`/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    result += (result ? " " : "") + text;
    if (result.length >= 200) break;
  }
  return truncateOutlinePreview(result, 200);
}
/** Sample evenly while keeping both ends, the active tick and every focused/previewed tick. */
export function selectNativeChatRailTicks({
  items,
  keepIds = [],
  maxTicks = NATIVE_CHAT_RAIL_MAX_TICKS,
}: {
  items: readonly NativeChatRailItem[];
  keepIds?: readonly (string | null)[];
  maxTicks?: number;
}): readonly NativeChatRailItem[] {
  if (items.length <= maxTicks) {
    return items;
  }

  const maxIndex = items.length - 1;
  const sampled = new Set<number>();
  for (let slot = 0; slot < maxTicks; slot += 1) {
    sampled.add(Math.round((slot * maxIndex) / (maxTicks - 1)));
  }

  const kept = new Set<number>([0, maxIndex]);
  for (const id of keepIds) {
    const index = id === null ? -1 : items.findIndex((item) => item.id === id);
    if (index >= 0) {
      kept.add(index);
    }
  }
  for (const keep of kept) {
    if (sampled.has(keep)) {
      continue;
    }
    sampled.add(keep);
    // Evict only unkept interior neighbors so sampling cannot imply a false thread start/end.
    let evict: number | null = null;
    let evictDistance = Number.POSITIVE_INFINITY;
    for (const index of sampled) {
      const distance = Math.abs(index - keep);
      if (!kept.has(index) && distance < evictDistance) {
        evict = index;
        evictDistance = distance;
      }
    }
    if (evict !== null) {
      sampled.delete(evict);
    }
  }

  const ordered: NativeChatRailItem[] = [];
  for (const index of Array.from(sampled).sort((left, right) => left - right)) {
    const item = items[index];
    if (item) {
      ordered.push(item);
    }
  }
  return ordered;
}

export function truncateOutlinePreview(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const last = text.charCodeAt(maxChars - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars;
  return text.slice(0, end).trimEnd();
}
