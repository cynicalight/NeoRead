import { createCanvas, type Canvas } from "@napi-rs/canvas";
import * as ort from "onnxruntime-node";
import { decodeRegions, defaultPanelConfidence } from "./layout";
import { readingOrder } from "./v4-order";

const size = 800;
// A unit scale keeps the four corners in the square input's coordinate space.
export async function detectRegions(
  session: ort.InferenceSession,
  page: Canvas,
  panelConfidence = defaultPanelConfidence,
) {
  const input = createCanvas(size, size),
    context = input.getContext("2d");
  context.drawImage(page, 0, 0, size, size);
  const rgba = context.getImageData(0, 0, size, size).data;
  const area = size * size;
  const rgb = new Float32Array(3 * area);
  for (let i = 0; i < area; i++) {
    rgb[i] = rgba[i * 4] / 255;
    rgb[i + area] = rgba[i * 4 + 1] / 255;
    rgb[i + 2 * area] = rgba[i * 4 + 2] / 255;
  }
  const result = await session.run(
    {
      image: new ort.Tensor("float32", rgb, [1, 3, size, size]),
      im_shape: new ort.Tensor(
        "float32",
        new Float32Array([size, size]),
        [1, 2],
      ),
      scale_factor: new ort.Tensor("float32", new Float32Array([1, 1]), [1, 2]),
    },
    // Intel Mac's ONNX Runtime 1.22 keys partial results by position. Include
    // the scalar count so the query indices and order matrices keep their names.
    [
      "fetch_name_0",
      "fetch_name_1",
      "fetch_name_2",
      "fetch_name_3",
      "fetch_name_4",
    ],
  );
  try {
    const boxes = result.fetch_name_0?.data;
    const queries = result.fetch_name_2?.data;
    const relative = result.fetch_name_3?.data;
    const successor = result.fetch_name_4?.data;
    const stride = result.fetch_name_3?.dims[2];
    if (
      !(boxes instanceof Float32Array) ||
      !(queries instanceof BigInt64Array) ||
      !(relative instanceof Float32Array) ||
      !(successor instanceof Float32Array) ||
      !stride ||
      boxes.length !== queries.length * 10 ||
      relative.length !== stride * stride ||
      successor.length !== relative.length
    )
      throw new Error("PP-DocLayoutV4 输出格式不匹配");
    return decodeRegions(
      boxes,
      size,
      size,
      (rows) =>
        readingOrder(
          rows.map((row) => Number(queries[row])),
          relative,
          successor,
          stride,
        ),
      panelConfidence,
    );
  } finally {
    for (const tensor of Object.values(result)) tensor.dispose();
  }
}
