import { execFile } from "node:child_process";
import { Worker } from "node:worker_threads";
import { mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { imageLimit, imageFormat } from "./reading-images";

export const imageQualities = [100, 95, 90] as const;
export type ImageQuality = (typeof imageQualities)[number];
export function imageQuality(value: unknown): ImageQuality {
  if (value === 80) return 90;
  return value === 95 || value === 90 ? value : 100;
}
export function qualityLabel(quality: ImageQuality) {
  return quality === 100 ? "Lossless (100%)" : `Quality ${quality}`;
}

const run = promisify(execFile);
// Keep decoded pixels and WASM memory out of the long-lived command.
async function encodePNG(
  assets: string,
  source: string,
  output: string,
  signal: AbortSignal,
  quality: ImageQuality,
) {
  signal.throwIfAborted();
  const worker = new Worker(join(assets, "reading-webp", "worker.mjs"), {
    workerData: { source, output, quality },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 64 },
  });
  const stop = () => {
    void worker.terminate();
  };
  const timer = setTimeout(stop, 30000);
  signal.addEventListener("abort", stop, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      worker.once("error", reject);
      worker.once("exit", (code) =>
        code === 0 ? resolve() : reject(Error("Image compression stopped.")),
      );
    });
    signal.throwIfAborted();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    await worker.terminate();
  }
}
export const pixelLimit = 25000000;

export async function checkCollectionDimensions(
  path: string,
  signal: AbortSignal,
) {
  const { stdout } = await run(
    "/usr/bin/sips",
    ["-g", "pixelWidth", "-g", "pixelHeight", path],
    { signal, timeout: 10000, maxBuffer: 8192 },
  );
  const width = Number(stdout.match(/pixelWidth: (\d+)/)?.[1]);
  const height = Number(stdout.match(/pixelHeight: (\d+)/)?.[1]);
  if (!(
    width > 0 &&
    height > 0 &&
    width * height <= pixelLimit &&
    width <= 8192 &&
    height <= 8192
  ))
    throw Error(
      "Choose an image up to 25 megapixels and 8,192 pixels per side.",
    );
}

export async function importCollectionImage(
  path: string,
  signal: AbortSignal,
  assets: string,
  quality: ImageQuality = 100,
  compress = true,
) {
  signal.throwIfAborted();
  const handle = await open(path, "r");
  let bytes: Buffer;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > imageLimit)
      throw Error("Choose a PNG, JPEG or WebP image up to 16 MiB.");
    bytes = Buffer.alloc(info.size);
    if (
      (await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length
    )
      throw Error("Image changed during import.");
  } finally {
    await handle.close();
  }
  const format = imageFormat(bytes);
  const dir = await mkdtemp(join(tmpdir(), "collection-import-"));
  try {
    const source = join(dir, "input." + format);
    await writeFile(source, bytes, { mode: 0o600, signal });
    await checkCollectionDimensions(source, signal);
    // Avoid a lossy transcode, flattening animations or reducing 16-bit PNGs to 8 bits.
    if (
      !compress ||
      format !== "png" ||
      bytes[24] > 8 ||
      bytes.includes("acTL")
    )
      return bytes;
    const output = join(dir, "output.webp");
    try {
      await encodePNG(assets, source, output, signal, quality);
      if ((await stat(output)).size >= bytes.length) return bytes;
      const compressed = await readFile(output, { signal });
      if (imageFormat(compressed) !== "webp") return bytes;
      await checkCollectionDimensions(output, signal);
      return compressed;
    } catch {
      signal.throwIfAborted();
      return bytes;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
