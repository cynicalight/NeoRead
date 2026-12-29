import type { PDFBlock } from "@neoread/core";

export const PDF_VIRTUALIZE_THRESHOLD = 80;
export const PDF_VIRTUAL_OVERSCAN_PX = 1400;
export const PDF_VIRTUAL_MAX_SELECTION_SPAN = 120;

export type VirtualSegment =
  | { type: "spacer"; height: number; key: string }
  | { type: "run"; start: number; end: number };

/**
 * Estimates the rendered outer height (including vertical margin) of a visible
 * PDF block before it has been mounted and measured.
 */
export function estimatePDFRowHeight(block: PDFBlock, reflow: boolean): number {
  if (block.image) {
    const scaled =
      block.bounds.height > 0 ? Math.round(block.bounds.height * 720) : 220;
    return Math.max(120, Math.min(520, scaled)) + 24;
  }
  const textLen = block.text.length;
  const lines = Math.max(1, Math.ceil(textLen / 42));
  const lineHeight = 26;
  const base = lines * lineHeight + 28;
  return reflow ? Math.max(76, Math.round(base * 1.9)) : Math.max(52, base);
}

/**
 * Maintains prefix sums of estimated/measured row heights so scroll windowing
 * and block-offset lookups run in O(log N) / O(1) without touching offscreen DOM.
 */
export class PDFVirtualMetrics {
  private blocks: PDFBlock[] = [];
  private reflow = false;
  private measured = new Map<string, number>();
  private indexById = new Map<string, number>();
  private offsets: Float64Array = new Float64Array(1);

  sync(blocks: PDFBlock[], reflow: boolean) {
    const reflowChanged = this.reflow !== reflow;
    if (reflowChanged) {
      this.measured.clear();
      this.reflow = reflow;
    }
    this.blocks = blocks;
    this.indexById.clear();
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b) this.indexById.set(b.id, i);
    }
    this.rebuildOffsets();
  }

  invalidateMeasurements() {
    if (!this.measured.size) return;
    this.measured.clear();
    this.rebuildOffsets();
  }

  private heightAt(index: number): number {
    const block = this.blocks[index];
    if (!block) return 0;
    return (
      this.measured.get(block.id) ?? estimatePDFRowHeight(block, this.reflow)
    );
  }

  private rebuildOffsets() {
    const n = this.blocks.length;
    const next = new Float64Array(n + 1);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      next[i] = acc;
      acc += this.heightAt(i);
    }
    next[n] = acc;
    this.offsets = next;
  }

  /**
   * Updates measured outer height for one or more blocks and returns the
   * net height delta strictly above `anchorIndex` (for scrollTop compensation).
   */
  applyMeasurements(
    updates: ReadonlyArray<{ id: string; height: number }>,
    anchorIndex: number,
  ): { changed: boolean; aboveDelta: number } {
    let minChanged = Infinity;
    let aboveDelta = 0;
    for (const { id, height } of updates) {
      if (!Number.isFinite(height) || height <= 0) continue;
      const idx = this.indexById.get(id);
      if (idx === undefined) continue;
      const rounded = Math.round(height);
      const prev = this.heightAt(idx);
      if (Math.abs(rounded - prev) < 1) continue;
      this.measured.set(id, rounded);
      if (idx < minChanged) minChanged = idx;
      if (idx < anchorIndex) aboveDelta += rounded - prev;
    }
    if (minChanged === Infinity) return { changed: false, aboveDelta: 0 };
    const n = this.blocks.length;
    let acc = this.offsets[minChanged] ?? 0;
    for (let i = minChanged; i < n; i++) {
      this.offsets[i] = acc;
      acc += this.heightAt(i);
    }
    this.offsets[n] = acc;
    return { changed: true, aboveDelta };
  }

  get count(): number {
    return this.blocks.length;
  }

  get totalHeight(): number {
    return this.offsets[this.blocks.length] ?? 0;
  }

  indexOf(blockId: string): number {
    return this.indexById.get(blockId) ?? -1;
  }

  offsetOf(index: number): number {
    if (index <= 0) return 0;
    if (index >= this.blocks.length) return this.totalHeight;
    return this.offsets[index] ?? 0;
  }

  heightOf(index: number): number {
    if (index < 0 || index >= this.blocks.length) return 0;
    return (this.offsets[index + 1] ?? 0) - (this.offsets[index] ?? 0);
  }

  /** First index whose bottom edge is strictly below `y`. */
  findIndexAtOffset(y: number): number {
    const n = this.blocks.length;
    if (n === 0) return 0;
    if (y <= 0) return 0;
    if (y >= (this.offsets[n] ?? 0)) return n - 1;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.offsets[mid + 1] ?? 0) <= y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Returns [start, end) covering `[scrollTop - overscan, scrollTop + viewportHeight + overscan]`. */
  visibleRange(
    scrollTop: number,
    viewportHeight: number,
    overscan = PDF_VIRTUAL_OVERSCAN_PX,
  ): { start: number; end: number } {
    const n = this.blocks.length;
    if (n === 0) return { start: 0, end: 0 };
    const top = Math.max(0, scrollTop - overscan);
    const bottom = scrollTop + Math.max(viewportHeight, 400) + overscan;
    const start = this.findIndexAtOffset(top);
    let end = this.findIndexAtOffset(bottom) + 1;
    if (end > n) end = n;
    return { start, end };
  }

  /**
   * Builds contiguous mounted runs interleaved with exact-height spacers so
   * pinned offscreen blocks (selection spans, active footnotes, jump targets)
   * stay at their true Y coordinates.
   */
  buildSegments(
    windowStart: number,
    windowEnd: number,
    keepRanges: ReadonlyArray<{ start: number; end: number }>,
  ): VirtualSegment[] {
    const n = this.blocks.length;
    if (n === 0) return [];
    const intervals: { start: number; end: number }[] = [];
    if (windowEnd > windowStart) {
      intervals.push({
        start: Math.max(0, windowStart),
        end: Math.min(n, windowEnd),
      });
    }
    for (const r of keepRanges) {
      const s = Math.max(0, r.start);
      const e = Math.min(n, r.end);
      if (e > s) intervals.push({ start: s, end: e });
    }
    if (!intervals.length) {
      return [{ type: "spacer", height: this.totalHeight, key: `sp-0-${n}` }];
    }
    intervals.sort((a, b) => a.start - b.start || a.end - b.end);
    const first = intervals[0];
    if (!first) {
      return [{ type: "spacer", height: this.totalHeight, key: `sp-0-${n}` }];
    }
    const merged: { start: number; end: number }[] = [{ ...first }];
    for (let i = 1; i < intervals.length; i++) {
      const prev = merged[merged.length - 1];
      const cur = intervals[i];
      if (!prev || !cur) continue;
      if (cur.start <= prev.end) {
        if (cur.end > prev.end) prev.end = cur.end;
      } else {
        merged.push({ ...cur });
      }
    }
    const segments: VirtualSegment[] = [];
    let cursor = 0;
    for (const run of merged) {
      if (run.start > cursor) {
        const height =
          (this.offsets[run.start] ?? 0) - (this.offsets[cursor] ?? 0);
        if (height > 0) {
          segments.push({
            type: "spacer",
            height,
            key: `sp-${cursor}-${run.start}`,
          });
        }
      }
      segments.push({ type: "run", start: run.start, end: run.end });
      cursor = run.end;
    }
    if (cursor < n) {
      const height = (this.offsets[n] ?? 0) - (this.offsets[cursor] ?? 0);
      if (height > 0) {
        segments.push({
          type: "spacer",
          height,
          key: `sp-${cursor}-${n}`,
        });
      }
    }
    return segments;
  }
}
