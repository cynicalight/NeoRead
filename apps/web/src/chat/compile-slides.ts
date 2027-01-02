import { Presentation } from "pptx-wasm";
import wasm from "pptx-wasm/wasm?url";

// The bindings support OffscreenCanvasRenderingContext2D, but the viewer only
// declares the DOM canvas overload. Explicit dimensions avoid clientWidth.
declare module "pptx-wasm" {
  interface Presentation {
    render(
      index: number,
      canvas: OffscreenCanvas,
      options: { width: number; height: number; dpr: number },
    ): Promise<{ complete: boolean }>;
  }
}

async function render(blob: Blob, index: number) {
  if (
    !(blob instanceof Blob) ||
    blob.type !==
      "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
    !blob.size ||
    blob.size > 16 << 20 ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= 200
  )
    throw new Error("Invalid slide request");
  // Never pass a URL supplied by the document or caller to the viewer.
  const response = await fetch(wasm, {
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
  });
  if (!response.ok) throw new Error("Slide renderer unavailable");
  const deck = await Presentation.open(blob, {
    wasm: response,
    useEmbeddedFonts: false,
  });
  try {
    if (deck.slideCount > 200 || index >= deck.slideCount)
      throw new Error("Invalid slide index");
    const { width, height } = deck.slideSize;
    const scale = 1600 / Math.max(width, height);
    if (
      !Number.isFinite(scale) ||
      scale <= 0 ||
      Math.min(width, height) * scale < 1
    )
      throw new Error("Invalid slide size");
    const options = {
      width: Math.round(width * scale),
      height: Math.round(height * scale),
      dpr: 1,
    };
    const canvas = new OffscreenCanvas(options.width, options.height);
    const { complete } = await deck.render(index, canvas, options);
    if (!complete) {
      if (deck.pendingAssetCount())
        await new Promise<void>((resolve) => {
          const off = deck.onAssetsReady(() => {
            off();
            resolve();
          });
        });
      await deck.render(index, canvas, options);
    }
    return { image: await canvas.convertToBlob(), count: deck.slideCount };
  } finally {
    deck.destroy();
  }
}

self.onmessage = ({ data }: MessageEvent<{ blob: Blob; index: number }>) => {
  self.onmessage = null;
  void render(data.blob, data.index).then(
    (result) => self.postMessage(result),
    () => self.postMessage(null),
  );
};
