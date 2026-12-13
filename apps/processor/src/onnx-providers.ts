import * as ort from "onnxruntime-node";

export interface BundledBackend {
  name: string;
  bundled: boolean;
}

let cpuOnly = false;

export function resetONNXProviderFallbackForTest() {
  cpuOnly = false;
}

/**
 * Selects WebGPU + CPU on macOS/Windows when the installed onnxruntime-node
 * binary bundles the WebGPU provider (Metal on macOS, D3D12 on Windows). The
 * server passes NEOREAD_ORT_EP=cpu on Linux, on Windows machines without a
 * discrete GPU, and when GPU acceleration is off; an in-process session
 * failure also falls back to CPU.
 */
export function preferredExecutionProviders(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  supported: readonly BundledBackend[] = ort.listSupportedBackends?.() ?? [],
  forceCPU = cpuOnly,
): ("webgpu" | "cpu")[] {
  if (forceCPU || env.NEOREAD_ORT_EP === "cpu") return ["cpu"];
  if (
    (platform === "darwin" || platform === "win32") &&
    supported.some((backend) => backend.name === "webgpu" && backend.bundled)
  ) {
    return ["webgpu", "cpu"];
  }
  return ["cpu"];
}

/**
 * Creates an ONNX session with WebGPU when available, falling back in-process
 * to CPU if adapter/provider initialization throws a JavaScript error, and
 * reports the fallback so the server can turn GPU acceleration off. Native
 * crashes are caught one level up by the Go supervisor, which respawns the
 * worker with NEOREAD_ORT_EP=cpu.
 */
export async function createInferenceSession(
  modelPath: string,
  options: Omit<ort.InferenceSession.SessionOptions, "executionProviders">,
  create: (
    path: string,
    opts: ort.InferenceSession.SessionOptions,
  ) => Promise<ort.InferenceSession> = (path, opts) =>
    ort.InferenceSession.create(path, opts),
  providers: ("webgpu" | "cpu")[] = preferredExecutionProviders(),
  reportFallback: () => void = () =>
    process.stdout.write(JSON.stringify({ event: "gpu_fallback" }) + "\n"),
): Promise<ort.InferenceSession> {
  try {
    return await create(modelPath, {
      ...options,
      executionProviders: providers,
    });
  } catch (error) {
    if (!providers.includes("webgpu")) throw error;
    cpuOnly = true;
    const session = await create(modelPath, {
      ...options,
      executionProviders: ["cpu"],
    });
    reportFallback();
    return session;
  }
}
