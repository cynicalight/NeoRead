// Build-time only: fetches the pinned PDFium library for this machine into
// pdfium/<platform>-<arch>/. The archive is cached and verified on every run.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import specification from "./pdfium.json" with { type: "json" };

const key = `${process.platform}-${process.arch}`;
const platform = specification.platforms[key];
if (!platform) throw new Error(`No pinned PDFium build for ${key}`);
const directory = join(dirname(fileURLToPath(import.meta.url)), "pdfium");
const archive = join(
  directory,
  `${specification.release.replace("/", "-")}-${platform.asset}`,
);

function verified(bytes) {
  if (
    bytes.length !== platform.bytes ||
    createHash("sha256").update(bytes).digest("hex") !== platform.sha256
  )
    throw new Error(`PDFium 校验失败：${archive}`);
  return bytes;
}

await mkdir(directory, { recursive: true });
let bytes;
try {
  bytes = verified(await readFile(archive));
} catch (error) {
  // A bad cache is an error, not a reason to silently overwrite it.
  if (error.code !== "ENOENT") throw error;
  // Offline builds point at an already downloaded archive.
  const source = process.env.NEOREAD_BUILD_PDFIUM;
  if (source) bytes = verified(await readFile(source));
  else {
    console.log(
      `Preparing PDFium ${specification.release} (${platform.bytes} bytes)`,
    );
    const response = await fetch(
      `https://github.com/${specification.repository}/releases/download/${encodeURIComponent(specification.release)}/${platform.asset}`,
      { signal: AbortSignal.timeout(300_000) },
    );
    if (!response.ok)
      throw new Error(`PDFium 下载失败：HTTP ${response.status}`);
    bytes = verified(Buffer.from(await response.arrayBuffer()));
  }
  const part = `${archive}.${randomUUID()}.part`;
  try {
    await writeFile(part, bytes, { flag: "wx" });
    await rename(part, archive);
  } finally {
    await rm(part, { force: true });
  }
}

// Unpack only the library and its licence texts from the verified archive.
const target = join(directory, key);
await rm(target, { recursive: true, force: true });
const tar = gunzipSync(bytes);
let library = false;
for (let offset = 0; offset + 512 <= tar.length;) {
  const header = tar.subarray(offset, offset + 512);
  const field = (start, end) =>
    header.toString("utf8", start, end).replace(/\0[^]*$/, "");
  const name = field(0, 100);
  if (!name) break;
  const prefix = field(345, 500);
  const size = parseInt(field(124, 136), 8);
  const body = tar.subarray(offset + 512, offset + 512 + size);
  offset += 512 + Math.ceil(size / 512) * 512;
  // Regular files only; the archive has no links worth following.
  if (header[156] !== 0x30 && header[156] !== 0) continue;
  const path = (prefix ? `${prefix}/${name}` : name).replace(/^\.\//, "");
  let destination;
  if (path === platform.member) {
    destination = basename(path);
    library = true;
  } else if (path === "LICENSE" || /^licenses\/[\w.-]+$/.test(path))
    destination = path;
  else continue;
  await mkdir(dirname(join(target, destination)), { recursive: true });
  await writeFile(join(target, destination), body);
}
if (!library) throw new Error(`PDFium 压缩包缺少 ${platform.member}`);
