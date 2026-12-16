import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { PDFBlock, ReaderEvents, SpeechAnchor } from "@neoread/core";
import { isSpeechParagraph, ParagraphButton } from "../speech/ParagraphButton";

export class PDFSpeechButtons {
  private root?: Root;
  private pages = new Map<number, PDFBlock[]>();
  private layers = new Map<number, HTMLElement>();
  private marker = document.createElement("div");
  private current?: PDFBlock;

  constructor(
    private host: HTMLElement,
    private read: ReaderEvents["readParagraph"],
  ) {
    this.marker.className = "pdf-speech-highlight";
    this.marker.setAttribute("aria-hidden", "true");
  }

  highlight(blocks: PDFBlock[], anchor?: SpeechAnchor) {
    this.current =
      anchor?.side === "source"
        ? blocks.find(
            (block) =>
              block.id === anchor.blockId && block.page === anchor.page,
          )
        : undefined;
    this.marker.remove();
    if (this.current) this.paintHighlight();
  }

  private paintHighlight(rendered?: HTMLElement) {
    if (!this.current) return;
    const { page, bounds } = this.current;
    const node =
      rendered ??
      this.host.querySelector<HTMLElement>(`.page[data-page-number="${page}"]`);
    if (
      !node ||
      Number(node.dataset.pageNumber) !== page ||
      node.contains(this.marker)
    )
      return;
    Object.assign(this.marker.style, {
      left: `${bounds.x * 100}%`,
      top: `${bounds.y * 100}%`,
      width: `${bounds.width * 100}%`,
      height: `${bounds.height * 100}%`,
    });
    node.append(this.marker);
  }

  update(blocks: PDFBlock[], enabled: boolean) {
    if (this.current)
      this.highlight(blocks, {
        side: "source",
        page: this.current.page,
        blockId: this.current.id,
      });
    this.pages.clear();
    if (!enabled || !this.read || !blocks.length) {
      this.clear();
      return;
    }
    for (const block of blocks) {
      if (!isSpeechParagraph(block)) continue;
      const page = this.pages.get(block.page) ?? [];
      page.push(block);
      this.pages.set(block.page, page);
    }
    this.paint();
  }

  paint(rendered?: HTMLElement) {
    this.paintHighlight(rendered);
    const read = this.read;
    if (!read || !this.pages.size) return this.clear();
    for (const [page, layer] of this.layers) {
      if (!this.pages.has(page) || !this.host.contains(layer)) {
        layer.remove();
        this.layers.delete(page);
      }
    }
    const pages = rendered
      ? [rendered]
      : this.host.querySelectorAll<HTMLElement>(".page[data-painted]");
    for (const page of pages) {
      const number = Number(page.dataset.pageNumber);
      if (!this.pages.has(number) || this.layers.has(number)) continue;
      const layer = document.createElement("div");
      layer.className = "pdf-speech-layer";
      page.append(layer);
      this.layers.set(number, layer);
    }
    if (!this.layers.size) return this.clear();
    this.root ??= createRoot(document.createElement("div"));
    this.root.render(
      Array.from(this.layers, ([number, layer]) =>
        createPortal(
          this.pages.get(number)!.map(({ id, page, bounds }) => (
            <ParagraphButton
              key={id}
              id={id}
              side="source"
              page={page}
              read={read}
              style={{
                left: `max(0px, calc(${bounds.x * 100}% - 21px))`,
                top: `${bounds.y * 100}%`,
              }}
            />
          )),
          layer,
          String(number),
        ),
      ),
    );
  }

  clear() {
    const root = this.root;
    if (root) queueMicrotask(() => root.unmount());
    this.root = undefined;
    for (const layer of this.layers.values()) layer.remove();
    this.layers.clear();
  }
}
