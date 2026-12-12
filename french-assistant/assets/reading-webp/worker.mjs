import { readFile, writeFile } from "node:fs/promises";
import { workerData } from "node:worker_threads";
import { inflateSync } from "node:zlib";
import { createEncoder, decodePNG, defaultOptions } from "./codec.mjs";

// Preserve the embedded display profile, common in macOS screenshots.
function profile(png) {
  for (let i = 8; i + 12 <= png.length;) {
    const length = png.readUInt32BE(i);
    const type = png.toString("latin1", i + 4, i + 8);
    if (type === "IDAT") break;
    if (type === "iCCP") {
      const chunk = png.subarray(i + 8, i + 8 + length);
      const end = chunk.indexOf(0);
      if (end < 1 || chunk[end + 1] !== 0)
        throw Error("Invalid color profile.");
      return inflateSync(chunk.subarray(end + 2), {
        maxOutputLength: 1024 * 1024,
      });
    }
    i += length + 12;
  }
}

function withProfile(webp, icc, width, height) {
  if (!icc) return webp;
  if (webp.toString("latin1", 12, 16) !== "VP8L")
    throw Error("Expected lossless WebP.");
  // VP8X followed by ICCP, then the original VP8L chunk. RIFF chunks are word-aligned.
  const header = Buffer.alloc(38 + icc.length + (icc.length % 2));
  header.write("RIFF");
  header.writeUInt32LE(header.length + webp.length - 20, 4);
  header.write("WEBPVP8X", 8);
  header.writeUInt32LE(10, 16);
  header[20] = 0x20 | (webp[24] & 0x10);
  header.writeUIntLE(width - 1, 24, 3);
  header.writeUIntLE(height - 1, 27, 3);
  header.write("ICCP", 30);
  header.writeUInt32LE(icc.length, 34);
  icc.copy(header, 38);
  return Buffer.concat([header, webp.subarray(12)]);
}

const { source, output } = workerData;
const png = await readFile(source);
const { data, width, height } = decodePNG(png, { checkCRC: true });
const encoder = await createEncoder({
  wasmBinary: await readFile(new URL("./encoder.wasm", import.meta.url)),
  locateFile: () => "encoder.wasm",
});
const encoded = encoder.encode(data, width, height, {
  ...defaultOptions,
  lossless: 1,
  exact: 1,
  method: 3,
});
if (!encoded) throw Error("WebP encoding failed.");
const result = withProfile(Buffer.from(encoded), profile(png), width, height);
if (result.length < png.length)
  await writeFile(output, result, { mode: 0o600 });
