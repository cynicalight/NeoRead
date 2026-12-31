import { open } from "node:fs/promises";
import { maxImportBytes } from "../../../packages/neoread-core/src/import-limit";

export async function readPDF(path: string) {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    if (size > maxImportBytes) throw new Error("PDF 超过 2 GB");
    // Node's readFile stops one byte short of 2 GiB.
    const data = new Uint8Array(size);
    for (let offset = 0; offset < size; ) {
      const chunk = data.subarray(offset, offset + 8 * 1024 * 1024);
      const { bytesRead } = await file.read(chunk);
      if (!bytesRead) throw new Error("Unexpected end of PDF");
      offset += bytesRead;
    }
    return data;
  } finally {
    await file.close();
  }
}
