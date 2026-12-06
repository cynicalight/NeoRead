// @vitest-environment jsdom
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi, type Mock } from "vitest";

// Exercise the patched WebGPU singleton and MeshShadingPattern directly from
// the installed pdfjs-dist bundle rather than duplicating their logic in a mock.
const require = createRequire(import.meta.url);
const source = readFileSync(
  require.resolve("pdfjs-dist/build/pdf.mjs"),
  "utf8",
);
const webGPUSource = source.slice(
  source.indexOf("const MESH_WGSL ="),
  source.indexOf(";// ./src/display/pattern_helper.js"),
);
const meshSource = source.slice(
  source.indexOf("class MeshShadingPattern extends BaseShadingPattern {"),
  source.indexOf("\nfunction getShadingPattern("),
);

interface MeshCanvasFactory {
  create: (
    w: number,
    h: number,
  ) => {
    canvas: object;
    context: {
      drawImage: Mock;
      createImageData: (w: number, h: number) => { data: Uint8ClampedArray };
      putImageData: Mock;
    };
  };
}

interface MeshPatternConstructor {
  new (ir: unknown[]): {
    _createMeshCanvas: (
      scale: [number, number],
      bg: number[] | null,
      factory: MeshCanvasFactory,
    ) => { canvas: object };
  };
}

interface PatchedMeshModule {
  initGPU: () => Promise<boolean>;
  isGPUReady: () => boolean;
  resetGPU: () => void;
  MeshShadingPattern: MeshPatternConstructor;
}

function loadPatchedMesh(drawTriangle = vi.fn()): PatchedMeshModule {
  return new Function(
    "BaseShadingPattern",
    "drawTriangle",
    "applyBoundingBox",
    "PathType",
    "F32_BBOX_INIT",
    "Util",
    `${webGPUSource}\n${meshSource}\nreturn { initGPU, isGPUReady, resetGPU, MeshShadingPattern };`,
  )(
    class {},
    drawTriangle,
    vi.fn(),
    { SHADING: 1 },
    new Float32Array(4),
    {},
  ) as PatchedMeshModule;
}

function makePattern(MeshShadingPattern: MeshPatternConstructor) {
  const vertices = 51; // > 48 triggers the WebGPU mesh branch when ready
  return new MeshShadingPattern([
    null,
    null,
    new Float32Array(vertices * 2),
    new Uint8Array(vertices * 4),
    vertices,
    [0, 0, 10, 10],
    null,
    null,
  ]);
}

function makeFactory(): {
  drawImage: Mock;
  putImageData: Mock;
  factory: MeshCanvasFactory;
} {
  const drawImage = vi.fn();
  const putImageData = vi.fn();
  const canvas = {};
  return {
    drawImage,
    putImageData,
    factory: {
      create: () => ({
        canvas,
        context: {
          drawImage,
          createImageData: (cw: number, ch: number) => ({
            data: new Uint8ClampedArray(cw * ch * 4),
          }),
          putImageData,
        },
      }),
    },
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("clears WebGPU state on device.lost, falls back to CPU triangles, and reinitializes on the next document", async () => {
  const firstLost = deferred();
  const secondLost = deferred();
  const devices = [
    {
      lost: firstLost.promise,
      createShaderModule: vi.fn(() => ({})),
      createRenderPipeline: vi.fn(() => ({ getBindGroupLayout: () => ({}) })),
    },
    {
      lost: secondLost.promise,
      createShaderModule: vi.fn(() => ({})),
      createRenderPipeline: vi.fn(() => ({ getBindGroupLayout: () => ({}) })),
    },
  ];
  const requestDevice = vi.fn(async () => devices.shift()!);
  vi.stubGlobal("navigator", {
    gpu: {
      requestAdapter: vi.fn(async () => ({ requestDevice })),
      getPreferredCanvasFormat: () => "bgra8unorm",
    },
  });

  const drawTriangle = vi.fn();
  const { initGPU, isGPUReady, MeshShadingPattern } =
    loadPatchedMesh(drawTriangle);

  expect(await initGPU()).toBe(true);
  expect(isGPUReady()).toBe(true);
  expect(requestDevice).toHaveBeenCalledTimes(1);

  // Simulate sleep/wake or driver TDR losing the active GPUDevice.
  firstLost.resolve();
  await firstLost.promise;
  await Promise.resolve();
  expect(isGPUReady()).toBe(false);

  // Open pages fall back to CPU rasterization instead of blanking out.
  const { factory, drawImage, putImageData } = makeFactory();
  makePattern(MeshShadingPattern)._createMeshCanvas([1, 1], null, factory);
  expect(drawImage).not.toHaveBeenCalled();
  expect(drawTriangle).toHaveBeenCalledTimes(17);
  expect(putImageData).toHaveBeenCalledOnce();

  // Opening the next PDF acquires a fresh GPUDevice.
  expect(await initGPU()).toBe(true);
  expect(isGPUReady()).toBe(true);
  expect(requestDevice).toHaveBeenCalledTimes(2);
});

it("falls back to CPU triangles in the same frame if WebGPU drawing throws mid-render", async () => {
  const neverLost = deferred();
  vi.stubGlobal("GPUBufferUsage", { VERTEX: 1, COPY_DST: 2, UNIFORM: 4 });
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      // Simulate context acquisition failing right before device.lost settles.
      getContext() {
        return null;
      }
    },
  );
  vi.stubGlobal("navigator", {
    gpu: {
      requestAdapter: async () => ({
        requestDevice: async () => ({
          lost: neverLost.promise,
          createShaderModule: () => ({}),
          createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
          createBuffer: () => ({ destroy: vi.fn() }),
          createBindGroup: () => ({}),
          queue: { writeBuffer: vi.fn(), submit: vi.fn() },
        }),
      }),
      getPreferredCanvasFormat: () => "bgra8unorm",
    },
  });

  const drawTriangle = vi.fn();
  const { initGPU, isGPUReady, MeshShadingPattern } =
    loadPatchedMesh(drawTriangle);
  expect(await initGPU()).toBe(true);

  const { factory, drawImage, putImageData } = makeFactory();
  makePattern(MeshShadingPattern)._createMeshCanvas(
    [1, 1],
    [255, 255, 255],
    factory,
  );
  expect(drawImage).not.toHaveBeenCalled();
  expect(putImageData).toHaveBeenCalledOnce();
  expect(drawTriangle).toHaveBeenCalledTimes(17);
  expect(isGPUReady()).toBe(false);
});
