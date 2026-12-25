import { copyFile, mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { model, verifyModel } from "./model";

// Build-time only: the runtime worker never imports this module.
export async function prepareModel(
  directory: string,
  {
    source,
    convert,
    expected = model,
  }: {
    source?: string;
    convert: (input: string, output: string) => void;
    expected?: typeof model;
  },
) {
  await mkdir(directory, { recursive: true });
  const target = join(directory, `${expected.name}-${expected.revision}.onnx`);
  try {
    await verifyModel(target, expected);
    return target;
  } catch (error) {
    // A bad cache is an error, not a reason to silently overwrite it.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = await mkdtemp(join(directory, ".layout-model-"));
  const output = join(temporary, "converted.onnx");
  try {
    if (source) {
      await copyFile(source, output);
    } else {
      const input = join(temporary, "upstream.onnx");
      await downloadSource(input, expected);
      console.log(`Converting ${expected.name} (${expected.bytes} bytes)`);
      convert(input, output);
    }
    await verifyModel(output, expected);
    await rename(output, target);
    return target;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function downloadSource(path: string, expected: typeof model) {
  const source = expected.source;
  console.log(`Downloading ${source.repository} (${source.bytes} bytes)`);
  const response = await fetch(
    `https://huggingface.co/${source.repository}/resolve/${expected.revision}/${source.file}`,
    { signal: AbortSignal.timeout(300_000) },
  );
  if (!response.ok || !response.body)
    throw new Error(`模型下载失败：HTTP ${response.status}`);
  const file = await open(path, "wx", 0o600);
  const reader = response.body.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      bytes += chunk.length;
      if (bytes > source.bytes) throw new Error("模型文件过大");
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await file.write(
          chunk,
          offset,
          chunk.length - offset,
        );
        if (!bytesWritten) throw new Error("模型保存失败");
        offset += bytesWritten;
      }
    }
    await file.sync();
  } finally {
    await reader.cancel().catch(() => {});
    await file.close();
  }
  await verifyModel(path, source);
}
