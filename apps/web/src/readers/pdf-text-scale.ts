/** Variables a text span's size and its layer's box are computed from. */
const pinned = ["--scale-factor", "--total-scale-factor"] as const;

/**
 * Keeps each page's text layer at the scale it was laid out at and follows a
 * zoom with one transform per layer.
 *
 * Every span of a text layer sizes its font from the inherited
 * `--total-scale-factor`. A zoom changes that variable on the viewer, so the
 * browser recomputed the style of every span of every rendered page in the
 * frame the new scale took effect: 200–500 ms for a paper, and the zoom or the
 * block focus stalled on it. Pinning the variables on the layer stops the
 * change at the layer. The patched PDF.js then neither measures nor hides a
 * layer marked `data-fixed-scale` when the scale changes.
 */
export class PDFTextLayerScale {
  constructor(
    private host: HTMLElement,
    /** The viewer's current scale, 1 for 100%. */
    private scale: () => number,
  ) {}

  /** Pins a text layer that rendered or re-rendered at the current scale. */
  pin(layer: HTMLElement) {
    // Rotated layers place themselves with a CSS transform of their own.
    if ((Number(layer.dataset.mainRotation) || 0) % 360) return;
    if (!layer.hasAttribute("data-fixed-scale")) {
      const style = getComputedStyle(layer);
      for (const name of pinned)
        layer.style.setProperty(name, style.getPropertyValue(name));
      // Unrounded, so the scaled box covers the page box as PDF.js's own
      // whole-pixel box would.
      layer.style.setProperty("--scale-round-x", "0.001px");
      layer.style.setProperty("--scale-round-y", "0.001px");
      layer.dataset.fixedScale = String(this.scale());
    }
    this.follow(layer);
  }

  /** Follows a new viewer scale; called when the scale changes. */
  update() {
    for (const layer of this.host.querySelectorAll<HTMLElement>(
      ".textLayer[data-fixed-scale]",
    ))
      this.follow(layer);
  }

  private follow(layer: HTMLElement) {
    const ratio = this.scale() / Number(layer.dataset.fixedScale);
    layer.style.transform =
      Number.isFinite(ratio) && ratio !== 1 ? `scale(${ratio})` : "";
  }
}
