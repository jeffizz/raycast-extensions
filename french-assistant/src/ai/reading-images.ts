import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql, sqlite } from "../core/sqlite";
import { readingQuoteKey } from "./reading-analysis";
import type { AnalysisCollection } from "./reading-history";

export const imageLimit = 16 * 1024 * 1024;
export const imageFile = /^[a-f0-9]{64}\.(png|jpg|webp)$/;
export function imageFormat(data: Buffer) {
  const ext = data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    ? "png"
    : data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
      ? "jpg"
      : data.length >= 20 &&
          data.toString("ascii", 0, 4) === "RIFF" &&
          data.readUInt32LE(4) === data.length - 8 &&
          data.toString("ascii", 8, 15) === "WEBPVP8"
        ? "webp"
        : undefined;
  if (!ext || data.length > imageLimit)
    throw Error("Invalid collection image.");
  return ext;
}
export function imageName(data: Buffer) {
  const ext = imageFormat(data);
  return createHash("sha256").update(data).digest("hex") + "." + ext;
}
export function validateImages(files: unknown): asserts files is string[] {
  if (
    !Array.isArray(files) ||
    files.length > 5 ||
    files.some((f) => typeof f !== "string" || !imageFile.test(f)) ||
    new Set(files).size !== files.length
  )
    throw Error("Choose up to five distinct PNG, JPEG or WebP images.");
}
export function previewOrder(files: readonly string[], selected: string) {
  const index = files.indexOf(selected);
  if (index < 0) throw Error("Select an image in this collection.");
  return [...files.slice(index), ...files.slice(0, index)];
}

export function moveImage(
  files: readonly string[],
  selected: string,
  delta: -1 | 1,
) {
  const index = files.indexOf(selected);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= files.length) return;
  const next = [...files];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export type ImageSet = {
  files: string[];
  destination?: string;
  etag?: string;
  digest?: string;
};
export class ReadingImages {
  constructor(
    private root: string,
    private path: string,
    private init: () => Promise<void>,
  ) {}
  file(name: string) {
    validateImages([name]);
    return join(this.root, "analysis-images", name);
  }
  async store(bytes: Buffer, expected = imageName(bytes)) {
    if (imageName(bytes) !== expected)
      throw Error("Collection image checksum mismatch.");
    await mkdir(join(this.root, "analysis-images"), {
      recursive: true,
      mode: 0o700,
    });
    await writeFile(this.file(expected), bytes, { mode: 0o600 });
    return expected;
  }
  async bytes(name: string) {
    const data = await readFile(this.file(name));
    if (imageName(data) !== name)
      throw Error("Collection image checksum mismatch.");
    return data;
  }
  async get(id: string): Promise<ImageSet | undefined> {
    await this.init();
    const row = JSON.parse(
      (await sqlite(
        this.path,
        `SELECT * FROM analysis_images WHERE id=${sql(id)}`,
        true,
      )) || "[]",
    )[0];
    if (!row) return;
    const files = JSON.parse(row.files);
    validateImages(files);
    return { ...row, files };
  }
  async ids() {
    await this.init();
    return JSON.parse(
      (await sqlite(this.path, "SELECT id FROM analysis_images", true)) || "[]",
    ) as { id: string }[];
  }
  async set(id: string, files: string[], previous?: string[]) {
    validateImages(files);
    await this.init();
    const value = sql(JSON.stringify(files));
    const query = previous
      ? `UPDATE analysis_images SET files=${value} WHERE id=${sql(id)} AND files=${sql(JSON.stringify(previous))}`
      : `INSERT OR IGNORE INTO analysis_images(id,files) SELECT ${sql(id)},${value} WHERE ${sql(id)}='inbox' OR EXISTS(SELECT 1 FROM analysis_collections WHERE id=${sql(id)})`;
    if (
      (
        await sqlite(this.path, query + ";SELECT changes();", false, "list")
      ).trim() !== "1"
    )
      throw Error("Collection changed. Reopen its images.");
  }
  async restore(
    { id, name }: AnalysisCollection,
    files: string[],
    destination: string,
    etag: string,
    digest: string,
  ) {
    validateImages(files);
    await this.init();
    const result = await sqlite(
      this.path,
      `BEGIN IMMEDIATE;
 INSERT OR IGNORE INTO analysis_collections SELECT ${sql(id)},${sql(name)},${sql(readingQuoteKey(name))},'' WHERE ${sql(id)}!='inbox';
 INSERT OR IGNORE INTO analysis_images VALUES(${sql(id)},${sql(JSON.stringify(files))},${sql(destination)},${sql(etag)},${sql(digest)});
 SELECT changes();COMMIT;`,
      false,
      "list",
    );
    return result.trim() === "1";
  }
  async mark(id: string, destination: string, etag: string, digest: string) {
    await sqlite(
      this.path,
      `UPDATE analysis_images SET destination=${sql(destination)},etag=${sql(etag)},digest=${sql(digest)} WHERE id=${sql(id)}`,
    );
  }
}
