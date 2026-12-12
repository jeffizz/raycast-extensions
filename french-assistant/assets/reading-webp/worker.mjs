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
  const kind = webp.toString("latin1", 12, 16);
  if (!["VP8L", "VP8 ", "VP8X"].includes(kind))
    throw Error("Unknown WebP payload.");
  // Transparent lossy output already has VP8X. Preserve its alpha flag
  // and insert ICCP before the image chunks without duplicating the header.
  const start = kind === "VP8X" ? 30 : 12;
  const header = Buffer.alloc(38 + icc.length + (icc.length % 2));
  header.write("RIFF");
  header.writeUInt32LE(header.length + webp.length - start - 8, 4);
  header.write("WEBPVP8X", 8);
  header.writeUInt32LE(10, 16);
  const flags =
    kind === "VP8X" ? webp[20] : kind === "VP8L" ? webp[24] & 0x10 : 0;
  header[20] = 0x20 | flags;
  header.writeUIntLE(width - 1, 24, 3);
  header.writeUIntLE(height - 1, 27, 3);
  header.write("ICCP", 30);
  header.writeUInt32LE(icc.length, 34);
  icc.copy(header, 38);
  return Buffer.concat([header, webp.subarray(start)]);
}

const { source, output, quality } = workerData;
const png = await readFile(source);
const { data, width, height } = decodePNG(png, { checkCRC: true });
const encoder = await createEncoder({
  wasmBinary: await readFile(new URL("./encoder.wasm", import.meta.url)),
  locateFile: () => "encoder.wasm",
});
const icc = profile(png);
function encode(lossless) {
  const encoded = encoder.encode(data, width, height, {
    ...defaultOptions,
    lossless: lossless ? 1 : 0,
    quality: lossless ? defaultOptions.quality : quality,
    exact: 1,
    method: 3,
  });
  if (!encoded) throw Error("WebP encoding failed.");
  return withProfile(Buffer.from(encoded), icc, width, height);
}

let result = encode(true);
if (quality === 90 || quality === 95) {
  const lossy = encode(false);
  if (lossy.length < result.length) result = lossy;
}
if (result.length < png.length)
  await writeFile(output, result, { mode: 0o600 });
