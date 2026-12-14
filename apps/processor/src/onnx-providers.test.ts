import { afterEach, expect, it, vi } from "vitest";
import type * as ort from "onnxruntime-node";
import {
  createInferenceSession,
  preferredExecutionProviders,
  resetONNXProviderFallbackForTest,
} from "./onnx-providers";

afterEach(() => {
  resetONNXProviderFallbackForTest();
});

it("enables WebGPU on macOS and Windows only when bundled and not overridden", () => {
  const withWebGPU = [
    { name: "cpu", bundled: true },
    { name: "webgpu", bundled: true },
  ];
  const cpuOnlyBackends = [{ name: "cpu", bundled: true }];

  expect(preferredExecutionProviders({}, "darwin", withWebGPU, false)).toEqual([
    "webgpu",
    "cpu",
  ]);
  expect(preferredExecutionProviders({}, "win32", withWebGPU, false)).toEqual([
    "webgpu",
    "cpu",
  ]);
  expect(preferredExecutionProviders({}, "linux", withWebGPU, false)).toEqual([
    "cpu",
  ]);
  expect(
    preferredExecutionProviders({}, "darwin", cpuOnlyBackends, false),
  ).toEqual(["cpu"]);
  expect(
    preferredExecutionProviders(
      { NEOREAD_ORT_EP: "cpu" },
      "win32",
      withWebGPU,
      false,
    ),
  ).toEqual(["cpu"]);
});

it("falls back in-process to CPU when WebGPU session creation throws and stays on CPU", async () => {
  const fakeSession = {} as ort.InferenceSession;
  const seen: (readonly unknown[])[] = [];
  const create = vi.fn(
    async (_path: string, opts: ort.InferenceSession.SessionOptions) => {
      seen.push(opts.executionProviders ?? []);
      if (opts.executionProviders?.includes("webgpu")) {
        throw new Error("Failed to acquire WebGPU adapter");
      }
      return fakeSession;
    },
  );

  const reported = vi.fn();
  const first = await createInferenceSession(
    "layout.onnx",
    { intraOpNumThreads: 2 },
    create,
    ["webgpu", "cpu"],
    reported,
  );
  expect(first).toBe(fakeSession);
  expect(seen).toEqual([["webgpu", "cpu"], ["cpu"]]);
  // The server learns of it and turns GPU acceleration off.
  expect(reported).toHaveBeenCalledTimes(1);

  // Subsequent sessions in the same worker skip WebGPU directly.
  expect(
    preferredExecutionProviders(
      {},
      "darwin",
      [{ name: "webgpu", bundled: true }],
    ),
  ).toEqual(["cpu"]);
});

it("rethrows session creation errors when already running on CPU", async () => {
  const create = vi.fn(async () => {
    throw new Error("Corrupt ONNX graph");
  });
  await expect(
    createInferenceSession("broken.onnx", {}, create, ["cpu"]),
  ).rejects.toThrow("Corrupt ONNX graph");
  expect(create).toHaveBeenCalledTimes(1);
});
