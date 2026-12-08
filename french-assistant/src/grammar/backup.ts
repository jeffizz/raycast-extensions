import { environment, LocalStorage } from "@raycast/api";
import { createHash } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  limitedBody,
  parseRemoteFiles,
  requestWebDAV,
  target,
  type BackupConfig,
} from "../core/backup";
import { sqlite } from "../core/sqlite";
import { preferences, webdavConfig } from "../runtime";
import { GrammarStore } from "./store";

export const grammarStore = new GrammarStore(
  join(environment.supportPath, "grammar-v2"),
);
export const grammarImages = join(grammarStore.directory, "images");

const folder = "grammar-library-v1/";
const index = "latest.json";
const dbLimit = 12 * 1024 * 1024;
const imageLimit = 3 * 1024 * 1024;
const metadataLimit = 1024 * 1024;
const hash = (value: Buffer | string) =>
  createHash("sha256").update(value).digest("hex");
const imageName = /^[a-f0-9-]{36}\.(png|jpg|webp)$/;
const digest = /^[a-f0-9]{64}$/;
type Manifest = {
  version: 1;
  database: string;
  images: Record<string, string>;
};

async function scoped<T>(work: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), "grammar-webdav-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function localBytes(path: string, max: number) {
  if ((await stat(path)).size > max)
    throw Error("A grammar backup file exceeds its size limit.");
  return readFile(path);
}

async function imageNames(path: string) {
  const result = await sqlite(
    path,
    "PRAGMA trusted_schema=OFF; SELECT image FROM entry WHERE image<>'' UNION SELECT image FROM grammar_image_import WHERE image<>'';",
    true,
    "json",
    { maxBytes: metadataLimit },
  );
  const names = (JSON.parse(result || "[]") as { image: string }[]).map(
    (row) => row.image,
  );
  if (names.some((name) => !imageName.test(name)))
    throw Error("Invalid grammar backup image reference.");
  return names.sort();
}

function decode(raw: string): Manifest {
  const value = JSON.parse(raw);
  if (
    value?.version !== 1 ||
    typeof value.database !== "string" ||
    !digest.test(value.database) ||
    !value.images ||
    typeof value.images !== "object" ||
    Array.isArray(value.images) ||
    Object.entries(value.images).some(
      ([name, checksum]) =>
        !imageName.test(name) ||
        typeof checksum !== "string" ||
        !digest.test(checksum),
    )
  )
    throw Error("Invalid grammar backup index.");
  return value;
}

const trackingKey = (config: BackupConfig) =>
  "grammar-backup-index:" +
  hash(JSON.stringify([target(config), config.username]));
async function remoteIndex(config: BackupConfig) {
  const response = await requestWebDAV(config, folder + index);
  if (response.status === 404) {
    await response.body?.cancel();
    return;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw Error(
      `Could not read grammar backup index (HTTP ${response.status}).`,
    );
  }
  const tag = response.headers.get("etag");
  const raw = (await limitedBody(response, metadataLimit)).toString("utf8");
  return {
    raw,
    manifest: decode(raw),
    etag: tag && /^"[^"\r\n]*"$/.test(tag) ? tag : undefined,
  };
}

async function getBlob(
  config: BackupConfig,
  name: string,
  expected: string,
  max: number,
) {
  const response = await requestWebDAV(config, folder + name);
  if (!response.ok) {
    await response.body?.cancel();
    throw Error(
      `Could not download a grammar backup file (HTTP ${response.status}).`,
    );
  }
  const body = await limitedBody(response, max);
  if (hash(body) !== expected)
    throw Error("Grammar backup checksum did not match.");
  return body;
}

async function putBlob(
  config: BackupConfig,
  name: string,
  checksum: string,
  bytes: Buffer,
  max: number,
) {
  const response = await requestWebDAV(config, folder + name, {
    method: "PUT",
    headers: {
      "If-None-Match": "*",
      "Content-Type": "application/octet-stream",
    },
    body: new Uint8Array(bytes),
  });
  await response.body?.cancel();
  if (response.ok || response.status === 412)
    await getBlob(config, name, checksum, max);
  else
    throw Error(
      `Could not upload a grammar backup file (HTTP ${response.status}).`,
    );
}

export async function listGrammarBackups(
  config: BackupConfig,
  signal?: AbortSignal,
) {
  const response = await requestWebDAV(config, folder, {
    method: "PROPFIND",
    signal,
    headers: { Depth: "1", "Content-Type": "application/xml" },
    body: '<propfind xmlns="DAV:"><prop><getcontentlength/><getlastmodified/></prop></propfind>',
  });
  if (response.status !== 207) {
    await response.body?.cancel();
    if (response.status === 404) return [];
    throw Error(`Could not list grammar backups (HTTP ${response.status}).`);
  }
  return parseRemoteFiles(
    (await limitedBody(response, 4 * metadataLimit)).toString("utf8"),
    target(config) + folder,
  )
    .filter(
      (file) =>
        file.name === index || /^[a-f0-9]{64}\.(sqlite|image)$/.test(file.name),
    )
    .sort(
      (a, b) =>
        Number(b.name === index) - Number(a.name === index) ||
        (Date.parse(b.modified ?? "") || 0) -
          (Date.parse(a.modified ?? "") || 0) ||
        a.name.localeCompare(b.name),
    );
}

async function backup(config: BackupConfig) {
  return scoped(async (dir) => {
    const path = join(dir, "grammar.sqlite");
    await grammarStore.exportBackup(path);
    const count = JSON.parse(
      await sqlite(
        path,
        "SELECT EXISTS(SELECT 1 FROM category) OR EXISTS(SELECT 1 FROM entry) AS occupied;",
        true,
      ),
    )[0].occupied;
    const blob = await localBytes(path, dbLimit);
    const database = hash(blob);
    const current = await remoteIndex(config);
    const key = trackingKey(config);
    if (
      !count &&
      (!current ||
        (await LocalStorage.getItem<string>(key)) !== hash(current.raw))
    )
      return false;
    if (current && current.manifest.database === database) {
      await LocalStorage.setItem(key, hash(current.raw));
      return false;
    }
    if (
      current &&
      (!current.etag ||
        (await LocalStorage.getItem<string>(key)) !== hash(current.raw))
    )
      throw Error(
        "Remote grammar backup changed or belongs to another machine. It was not replaced.",
      );
    const directory = await requestWebDAV(config, folder, { method: "MKCOL" });
    await directory.body?.cancel();
    if (!directory.ok && directory.status !== 405)
      throw Error(
        `Could not create the grammar backup folder (HTTP ${directory.status}).`,
      );
    const images: Record<string, string> = {};
    for (const name of await imageNames(path)) {
      const bytes = await localBytes(join(grammarImages, name), imageLimit);
      const checksum = hash(bytes);
      images[name] = checksum;
      if (current?.manifest.images[name] !== checksum)
        await putBlob(config, checksum + ".image", checksum, bytes, imageLimit);
    }
    await putBlob(config, database + ".sqlite", database, blob, dbLimit);
    const body = JSON.stringify({ version: 1, database, images });
    if (Buffer.byteLength(body) > metadataLimit)
      throw Error("Grammar backup index is too large.");
    const response = await requestWebDAV(config, folder + index, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        ...(current?.etag
          ? { "If-Match": current.etag }
          : { "If-None-Match": "*" }),
      },
      body,
    });
    await response.body?.cancel();
    const check = await remoteIndex(config);
    if (check?.raw !== body)
      throw Error(
        "The grammar backup index was not published or changed on another machine.",
      );
    await LocalStorage.setItem(key, hash(body));
    return true;
  });
}

let queue = Promise.resolve();
function exclusive<T>(job: () => Promise<T>) {
  const result = queue.then(job);
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

export function deleteGrammarBackupIndex(config: BackupConfig) {
  return exclusive(async () => {
    const current = await remoteIndex(config);
    if (!current) throw Error("No remote grammar backup index exists.");
    if (!current.etag)
      throw Error(
        "WebDAV did not supply a strong ETag. The backup was not deleted.",
      );
    const response = await requestWebDAV(config, folder + index, {
      method: "DELETE",
      headers: { "If-Match": current.etag },
    });
    await response.body?.cancel();
    if (response.status === 412)
      throw Error("The backup changed. Refresh and try again.");
    if (!response.ok)
      throw Error(
        `Could not delete the grammar backup index (HTTP ${response.status}).`,
      );
    await LocalStorage.removeItem(trackingKey(config));
  });
}

export function backupGrammarNow() {
  return exclusive(() => backup(webdavConfig()));
}

let scheduled = false;
export function scheduleGrammarBackup() {
  const p = preferences();
  if (!p.autoBackup || !p.webdavUrl || scheduled) return;
  scheduled = true;
  void exclusive(async () => {
    scheduled = false;
    const current = preferences();
    if (current.autoBackup && current.webdavUrl) await backup(webdavConfig());
  }).catch(() => {
    // A later grammar edit or explicit backup can retry without blocking local saves.
  });
}

export function restoreGrammarBackup(config: BackupConfig) {
  return exclusive(() =>
    scoped(async (dir) => {
      await grammarStore.requireEmptyForRestore();
      const remote = await remoteIndex(config);
      if (!remote) throw Error("No grammar backup is available to restore.");
      const { database, images } = remote.manifest;
      const path = join(dir, "grammar.sqlite");
      await writeFile(
        path,
        await getBlob(config, database + ".sqlite", database, dbLimit),
        { mode: 0o600 },
      );
      const integrity = JSON.parse(
        await sqlite(
          path,
          "PRAGMA trusted_schema=OFF; PRAGMA quick_check;",
          true,
          "json",
          { maxBytes: 4096 },
        ),
      );
      if (integrity.length !== 1 || integrity[0].quick_check !== "ok")
        throw Error("Grammar backup integrity check failed.");
      const names = await imageNames(path);
      if (JSON.stringify(names) !== JSON.stringify(Object.keys(images).sort()))
        throw Error("Grammar backup images do not match the database.");
      for (const name of names)
        await writeFile(
          join(dir, name),
          await getBlob(
            config,
            images[name] + ".image",
            images[name],
            imageLimit,
          ),
          { mode: 0o600 },
        );
      const created: string[] = [];
      const staging = await mkdtemp(join(grammarStore.directory, ".restore-"));
      try {
        await mkdir(grammarImages, { recursive: true, mode: 0o700 });
        for (const name of names) {
          const destination = join(grammarImages, name);
          const staged = join(staging, name);
          await writeFile(
            staged,
            await localBytes(join(dir, name), imageLimit),
            { mode: 0o600 },
          );
          try {
            await link(staged, destination);
            created.push(destination);
          } catch (error) {
            if (
              (error as NodeJS.ErrnoException).code !== "EEXIST" ||
              hash(await localBytes(destination, imageLimit)) !== images[name]
            )
              throw error;
          }
        }
        await grammarStore.restoreBackup(path);
      } catch (error) {
        for (const file of created)
          await rm(file, { force: true }).catch(() => {});
        throw error;
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => {});
      }
      await LocalStorage.setItem(trackingKey(config), hash(remote.raw));
      return names.length;
    }),
  );
}
