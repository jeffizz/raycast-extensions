import { environment, LocalStorage } from "@raycast/api";
import { createHash, randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backupPolicy,
  limitedBody,
  parseRemoteFiles,
  requestWebDAV,
  target,
  type BackupConfig,
} from "../core/backup";
import { sqlite } from "../core/sqlite";
import {
  preferences,
  store as vocabularyStore,
  webdavConfig,
} from "../runtime";
import {
  applyGrammarIncrement,
  makeGrammarIncrement,
} from "./backup-increment";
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
type Snapshot = { database: string; images: Record<string, string> };
type Delta = { sha: string; from: string; to: string };
type Chain = Snapshot & {
  version: 2;
  at: number;
  fullAt: number;
  full: Snapshot[];
  deltas: Delta[];
  retired: string[];
};
type Manifest = (Snapshot & { version: 1 }) | Chain;
const fileName = /^[a-f0-9]{64}\.(sqlite|image|delta)$/;
const keep = 5;
const maxDeltas = 128;

function references(m: Chain) {
  return new Set([
    ...m.full.map((s) => s.database + ".sqlite"),
    ...[m, ...m.full].flatMap((s) =>
      Object.values(s.images).map((h) => h + ".image"),
    ),
    ...m.deltas.map((d) => d.sha + ".delta"),
  ]);
}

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

function isDigest(value: unknown): value is string {
  return typeof value === "string" && digest.test(value);
}

function isSnapshot(value: Snapshot | null): value is Snapshot {
  return (
    !!value &&
    isDigest(value.database) &&
    !!value.images &&
    typeof value.images === "object" &&
    !Array.isArray(value.images) &&
    Object.entries(value.images).every(
      ([name, checksum]) => imageName.test(name) && isDigest(checksum),
    )
  );
}

function decode(raw: string): Manifest {
  const m = JSON.parse(raw) as Manifest;
  if (!isSnapshot(m)) throw Error("Invalid grammar backup index.");
  if (m.version === 1) return m;
  if (
    m.version !== 2 ||
    !Number.isSafeInteger(m.at) ||
    !Number.isSafeInteger(m.fullAt) ||
    m.fullAt <= 0 ||
    m.at < m.fullAt ||
    !Array.isArray(m.full) ||
    !m.full.length ||
    m.full.length > keep ||
    !m.full.every(isSnapshot) ||
    !Array.isArray(m.deltas) ||
    m.deltas.length > maxDeltas ||
    !Array.isArray(m.retired) ||
    m.retired.length > 4096 ||
    !m.retired.every((name) => typeof name === "string" && fileName.test(name))
  )
    throw Error("Invalid grammar backup chain.");
  let head = m.full[0].database;
  for (const d of m.deltas) {
    if (!d || d.from !== head || !isDigest(d.to) || !isDigest(d.sha))
      throw Error("Invalid grammar increment sequence.");
    head = d.to;
  }
  if (head !== m.database) throw Error("Invalid grammar backup head.");
  return m;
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
  const listing = (await limitedBody(response, 4 * metadataLimit)).toString(
    "utf8",
  );
  const remote = await remoteIndex(config);
  const manifest = remote?.manifest;
  const full =
    manifest?.version === 2
      ? manifest.full.map((s) => s.database + ".sqlite")
      : [];
  return parseRemoteFiles(listing, target(config) + folder)
    .filter((file) => file.name === index || fileName.test(file.name))
    .map((file) => ({
      ...file,
      kind:
        file.name === index
          ? "index"
          : file.name.endsWith(".image")
            ? "image"
            : file.name.endsWith(".delta")
              ? "increment"
              : full[0] === file.name
                ? "baseline"
                : full.includes(file.name)
                  ? "retained"
                  : manifest?.version === 1 &&
                      file.name === manifest.database + ".sqlite"
                    ? "baseline"
                    : "unindexed",
    }))
    .sort(
      (a, b) =>
        Number(b.name === index) - Number(a.name === index) ||
        (Date.parse(b.modified ?? "") || 0) -
          (Date.parse(a.modified ?? "") || 0) ||
        a.name.localeCompare(b.name),
    );
}

function headPath(config: BackupConfig) {
  return join(
    grammarStore.directory,
    hash(trackingKey(config)) + ".backup-head",
  );
}

async function cacheHead(config: BackupConfig, bytes: Buffer) {
  const target = headPath(config);
  const temp = target + "." + randomUUID();
  try {
    await writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

async function downloadDatabase(config: BackupConfig, manifest: Manifest) {
  const base =
    manifest.version === 1 ? manifest.database : manifest.full[0].database;
  let bytes = await getBlob(config, base + ".sqlite", base, dbLimit);
  if (manifest.version === 2) {
    for (const d of manifest.deltas) {
      const delta = await getBlob(config, d.sha + ".delta", d.sha, dbLimit);
      bytes = applyGrammarIncrement(bytes, delta, d.to);
    }
  }
  return bytes;
}

async function prune(config: BackupConfig, raw: string, m: Chain) {
  const active = references(m);
  const failed: string[] = [];
  for (const name of m.retired) {
    if (active.has(name)) continue;
    try {
      const current = await remoteIndex(config);
      if (current?.raw !== raw || !current.etag) return m.retired;
      const response = await requestWebDAV(config, folder + name, {
        method: "DELETE",
      });
      await response.body?.cancel();
      if (!response.ok && response.status !== 404) failed.push(name);
    } catch {
      failed.push(name);
    }
  }
  return failed;
}

async function recoverLegacyHistory(
  config: BackupConfig,
  dir: string,
  current: Snapshot,
  previous?: Snapshot,
) {
  const older: Snapshot[] =
    previous && previous.database !== current.database
      ? [{ database: previous.database, images: previous.images }]
      : [];
  const candidates = await listGrammarBackups(config).catch(() => []);
  const knownImages = { ...previous?.images, ...current.images };
  const verified = new Set<string>();
  const path = join(dir, "legacy.sqlite");
  for (const file of candidates
    .filter((file) => file.kind === "unindexed")
    .slice(0, keep - 1)) {
    if (older.length >= keep - 1) break;
    const database = file.name.slice(0, 64);
    if (database === current.database) continue;
    try {
      await writeFile(
        path,
        await getBlob(config, file.name, database, dbLimit),
        { mode: 0o600 },
      );
      await verifyDatabase(path);
      const names = await imageNames(path);
      if (names.some((name) => !knownImages[name])) continue;
      const images: Record<string, string> = {};
      for (const name of names) {
        const sum = knownImages[name];
        if (!verified.has(sum)) {
          await getBlob(config, sum + ".image", sum, imageLimit);
          verified.add(sum);
        }
        images[name] = sum;
      }
      older.push({ database, images });
    } catch {
      // Leave any unverified historical snapshot unindexed and untouched.
    }
  }
  return older;
}

async function backup(config: BackupConfig, manual = false) {
  const policy = backupPolicy({
    settings: await vocabularyStore.loadBackupSettings(),
  });
  const current = await remoteIndex(config);
  const previous = current?.manifest;
  const chain = previous?.version === 2 ? previous : undefined;
  const at = Date.now();
  const fullDue = !chain || at - chain.fullAt >= policy.fullHours * 3_600_000;
  if (
    !manual &&
    chain &&
    !fullDue &&
    at - chain.at < policy.incrementalMinutes * 60_000
  )
    return false;
  return scoped(async (dir) => {
    const path = join(dir, "grammar.sqlite");
    await grammarStore.exportBackup(path);
    const [{ occupied }] = JSON.parse(
      await sqlite(
        path,
        "SELECT EXISTS(SELECT 1 FROM category) OR EXISTS(SELECT 1 FROM entry) AS occupied;",
        true,
      ),
    );
    const key = trackingKey(config);
    const tracked = await LocalStorage.getItem<string>(key);
    if (!occupied && (!current || tracked !== hash(current.raw))) return false;
    const bytes = await localBytes(path, dbLimit);
    const database = hash(bytes);
    if (
      current &&
      (!current.etag ||
        (tracked !== hash(current.raw) && previous?.database !== database))
    )
      throw Error(
        "Remote grammar backup changed or belongs to another machine. It was not replaced.",
      );
    if (current && chain?.database === database && !fullDue) {
      if (chain.retired.length && tracked === hash(current.raw))
        await prune(config, current.raw, chain);
      return false;
    }
    const directory = await requestWebDAV(config, folder, { method: "MKCOL" });
    await directory.body?.cancel();
    if (!directory.ok && directory.status !== 405)
      throw Error(
        `Could not create the grammar backup folder (HTTP ${directory.status}).`,
      );
    const images: Record<string, string> = {};
    const knownImages = new Set(
      [previous, ...(chain?.full ?? [])].flatMap((s) =>
        Object.values(s?.images ?? {}),
      ),
    );
    for (const name of await imageNames(path)) {
      const image = await localBytes(join(grammarImages, name), imageLimit);
      const checksum = hash(image);
      images[name] = checksum;
      if (!knownImages.has(checksum)) {
        await putBlob(config, checksum + ".image", checksum, image, imageLimit);
        knownImages.add(checksum);
      }
    }
    let patch: Buffer | undefined;
    if (chain && !fullDue && chain.deltas.length < maxDeltas) {
      const cached = await localBytes(headPath(config), dbLimit).catch(
        () => undefined,
      );
      const before =
        cached && hash(cached) === chain.database
          ? cached
          : await downloadDatabase(config, chain);
      const candidate = makeGrammarIncrement(before, bytes);
      if (candidate.length < bytes.length) patch = candidate;
    }
    const retired =
      current && chain ? await prune(config, current.raw, chain) : [];
    let manifest: Chain;
    if (patch && chain) {
      const sha = hash(patch);
      await putBlob(config, sha + ".delta", sha, patch, dbLimit);
      manifest = {
        ...chain,
        at,
        database,
        images,
        deltas: [...chain.deltas, { sha, from: chain.database, to: database }],
        retired,
      };
    } else {
      await putBlob(config, database + ".sqlite", database, bytes, dbLimit);
      const older =
        chain?.full ??
        (await recoverLegacyHistory(
          config,
          dir,
          { database, images },
          previous,
        ));
      manifest = {
        version: 2,
        at,
        fullAt: at,
        database,
        images,
        deltas: [],
        retired,
        full: [
          { database, images },
          ...older.filter((s) => s.database !== database),
        ].slice(0, keep),
      };
    }
    const active = references(manifest);
    const prior = chain ? references(chain) : new Set<string>();
    manifest.retired = [...new Set([...retired, ...prior])].filter(
      (name) => !active.has(name),
    );
    const body = JSON.stringify(manifest);
    if (Buffer.byteLength(body) > metadataLimit)
      throw Error("Grammar backup index is too large.");
    decode(body);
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
    if ((await remoteIndex(config))?.raw !== body)
      throw Error(
        "The grammar backup index was not published or changed on another machine.",
      );
    await LocalStorage.setItem(key, hash(body));
    await cacheHead(config, bytes).catch(() => {});
    await prune(config, body, manifest);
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

export function cleanLegacyGrammarSnapshots(config: BackupConfig) {
  return exclusive(() =>
    scoped(async (dir) => {
      const current = await remoteIndex(config);
      if (!current?.etag || current.manifest.version !== 2)
        throw Error(
          "Publish a verified incremental-format grammar backup before cleaning old snapshots.",
        );
      const { fullAt } = current.manifest;
      const active = references(current.manifest);
      const candidates = (await listGrammarBackups(config)).filter(
        (file) =>
          file.kind === "unindexed" &&
          file.name.endsWith(".sqlite") &&
          !active.has(file.name) &&
          Date.parse(file.modified ?? "") < fullAt,
      );
      const path = join(dir, "grammar.sqlite");
      const currentBytes = await downloadDatabase(config, current.manifest);
      await writeFile(path, currentBytes, { mode: 0o600 });
      await verifyDatabase(path);
      if (
        JSON.stringify(await imageNames(path)) !==
        JSON.stringify(Object.keys(current.manifest.images).sort())
      )
        throw Error("Grammar backup images do not match the database.");
      for (const sum of new Set(Object.values(current.manifest.images)))
        await getBlob(config, sum + ".image", sum, imageLimit);
      let removed = 0;
      let skipped = 0;
      for (const file of candidates) {
        try {
          const sum = file.name.slice(0, 64);
          const response = await requestWebDAV(config, folder + file.name);
          const etag = response.headers.get("etag");
          if (!response.ok || !etag || !/^"[^"\\r\\n]*"$/.test(etag)) {
            await response.body?.cancel();
            skipped++;
            continue;
          }
          const bytes = await limitedBody(response, dbLimit);
          if (hash(bytes) !== sum) {
            skipped++;
            continue;
          }
          await writeFile(path, bytes, { mode: 0o600 });
          await verifyDatabase(path);
          if ((await remoteIndex(config))?.raw !== current.raw)
            throw Error("The current backup changed during cleanup.");
          const deleted = await requestWebDAV(config, folder + file.name, {
            method: "DELETE",
            headers: { "If-Match": etag },
          });
          await deleted.body?.cancel();
          if (deleted.ok) removed++;
          else skipped++;
        } catch {
          skipped++;
        }
      }
      return { removed, skipped };
    }),
  );
}

async function verifyDatabase(path: string) {
  const result = JSON.parse(
    await sqlite(
      path,
      "PRAGMA trusted_schema=OFF; PRAGMA quick_check;",
      true,
      "json",
      { maxBytes: 4096 },
    ),
  );
  if (result.length !== 1 || result[0].quick_check !== "ok")
    throw Error("Grammar backup integrity check failed.");
  await imageNames(path);
}

export function backupGrammarNow() {
  return exclusive(() => backup(webdavConfig(), true));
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

export function restoreGrammarBackup(config: BackupConfig, snapshot?: string) {
  return exclusive(() =>
    scoped(async (dir) => {
      await grammarStore.requireEmptyForRestore();
      const remote = await remoteIndex(config);
      if (!remote) throw Error("No grammar backup is available to restore.");
      const selected =
        snapshot && remote.manifest.version === 2
          ? remote.manifest.full.find(
              (s) => s.database + ".sqlite" === snapshot,
            )
          : undefined;
      if (snapshot && !selected)
        throw Error("This snapshot is not in the retained backup index.");
      const manifest: Manifest = selected
        ? { version: 1, ...selected }
        : remote.manifest;
      const { images } = manifest;
      const path = join(dir, "grammar.sqlite");
      const bytes = await downloadDatabase(config, manifest);
      await writeFile(path, bytes, { mode: 0o600 });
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
      if (!snapshot) {
        await LocalStorage.setItem(trackingKey(config), hash(remote.raw));
        await cacheHead(config, bytes).catch(() => {});
      }
      return names.length;
    }),
  );
}
