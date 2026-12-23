import { stage, failure } from "./diagnostics";

// Load native modules inside the catch boundary: static imports can fail before
// any application code runs, especially when Windows runtime DLLs are missing.
let component = "canvas";
try {
  stage("canvas_load");
  const { DOMMatrix, ImageData, Path2D } = await import("@napi-rs/canvas");
  Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
  stage("onnx_load");
  component = "onnxruntime_binding.node";
  await import("onnxruntime-node");
  stage("pdfium_load");
  // Importing the PDFium wrapper loads Koffi before it opens the PDFium DLL.
  component = "koffi.node";
  const { loadPDFium } = await import("./pdfium");
  component = "pdfium";
  loadPDFium();
  component = "";
  stage("worker_load");
  await import("./layout-worker");
  stage("complete");
} catch (error) {
  failure(error, component);
  process.exitCode = 1;
}
