import {
  imageFile,
  imageLimit,
  imageName,
  validateImages,
} from "./reading-images";
import { storedReadingDrafts } from "../grammar/draft-model";
import { createHash } from "node:crypto";
import {
  limitedBody,
  parseRemoteFiles,
  requestWebDAV,
  target,
  type BackupConfig,
} from "../core/backup";
import { parseReadingAnalysis, READING_MAX_BYTES } from "./reading-analysis";
import {
  READING_CHAT_SESSION_LIMIT,
  type ReadingChatTurn,
} from "./reading-chat-context";
import type { ReadingHistory, ReadingRecord } from "./reading-history";

const folder = "analysis-history/v1/";
const maxFile = 1024 * 1024;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const destinationKey = (config: BackupConfig) =>
  hash(JSON.stringify([target(config), config.username, folder]));
export const readingBackupName = (id: string) => hash(id) + ".json";
const validName = (name: string) => /^[a-f0-9]{64}\.json$/.test(name);
const strongTag = (value: string | null) =>
  value && /^"[^"\r\n]*"$/.test(value) && value.length <= 512
    ? value
    : undefined;

export function decodeReadingBackup(raw: string, name: string) {
  if (Buffer.byteLength(raw) > maxFile)
    throw Error("Reading backup file exceeds its size limit.");
  const data = JSON.parse(raw);
  const record = data?.record as ReadingRecord | undefined;
  const turns = data?.turns as ReadingChatTurn[] | undefined;
  if (
    data?.version !== 1 ||
    !record ||
    record.temporary !== undefined ||
    (record.collection !== undefined &&
      (!record.collection ||
        typeof record.collection.id !== "string" ||
        !/^[a-z0-9-]{1,100}$/i.test(record.collection.id) ||
        ["inbox", "temporary"].includes(record.collection.id) ||
        typeof record.collection.name !== "string" ||
        !record.collection.name.trim() ||
        record.collection.name.length > 120 ||
        record.collection.name.includes("\\n") ||
        record.collection.name.includes("\\r") ||
        record.collection.name.includes("\\0"))) ||
    typeof record.id !== "string" ||
    !record.id ||
    record.id.length > 100 ||
    name !== readingBackupName(record.id) ||
    typeof record.at !== "string" ||
    record.at.length > 32 ||
    !Number.isFinite(Date.parse(record.at)) ||
    typeof record.text !== "string" ||
    !record.text.trim() ||
    Buffer.byteLength(record.text) > READING_MAX_BYTES ||
    typeof record.provider !== "string" ||
    record.provider.length > 300 ||
    typeof record.model !== "string" ||
    record.model.length > 300 ||
    !Array.isArray(turns) ||
    turns.length > READING_CHAT_SESSION_LIMIT ||
    turns.some(
      (turn) =>
        !turn ||
        typeof turn.id !== "string" ||
        !turn.id ||
        turn.id.length > 100 ||
        typeof turn.question !== "string" ||
        !turn.question.trim() ||
        turn.question.length > 2000 ||
        typeof turn.answer !== "string" ||
        !turn.answer.trim() ||
        turn.answer.length > 6000,
    ) ||
    new Set(turns.map((turn) => turn.id)).size !== turns.length
  )
    throw Error("Invalid reading history backup.");
  return {
    version: 1,
    record: {
      id: record.id,
      at: new Date(record.at).toISOString(),
      text: record.text,
      analysis: parseReadingAnalysis(JSON.stringify(record.analysis)),
      ...(typeof record.revision === "string" &&
      /^[a-z0-9-]{1,100}$/i.test(record.revision)
        ? { revision: record.revision }
        : {}),
      ...(record.grammarDrafts === undefined
        ? {}
        : { grammarDrafts: storedReadingDrafts(record.grammarDrafts) }),
      provider: record.provider,
      model: record.model,
      ...(record.collection
        ? {
            collection: {
              id: record.collection.id,
              name: record.collection.name,
            },
          }
        : {}),
    },
    turns: turns.map(({ id, question, answer }) => ({ id, question, answer })),
  };
}

async function ensureFolder(config: BackupConfig) {
  for (const path of ["analysis-history/", folder]) {
    const response = await requestWebDAV(config, path, { method: "MKCOL" });
    await response.body?.cancel();
    if (!response.ok && response.status !== 405)
      throw Error(
        `Cannot create reading backup folder (HTTP ${response.status}).`,
      );
  }
}

async function remote(
  config: BackupConfig,
  name: string,
  signal?: AbortSignal,
) {
  if (!validName(name)) throw Error("Invalid reading backup filename.");
  const response = await requestWebDAV(config, folder + name, { signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error(`Cannot download reading backup (HTTP ${response.status}).`);
  }
  return {
    raw: (await limitedBody(response, maxFile)).toString("utf8"),
    etag: strongTag(response.headers.get("etag")),
  };
}

export async function readRemoteReading(
  config: BackupConfig,
  name: string,
  signal?: AbortSignal,
) {
  return decodeReadingBackup((await remote(config, name, signal)).raw, name);
}

export const ANALYSIS_BACKUP_PAGE_SIZE = 20;

export async function remoteAnalysisTitles(
  config: BackupConfig,
  files: readonly { name: string }[],
  offset: number,
  signal?: AbortSignal,
) {
  const page = files.slice(offset, offset + ANALYSIS_BACKUP_PAGE_SIZE);
  const rows: { name: string; title?: string }[] = [];
  for (let i = 0; i < page.length; i += 4) {
    signal?.throwIfAborted();
    rows.push(
      ...(await Promise.all(
        page.slice(i, i + 4).map(async ({ name }) => {
          try {
            const { record } = await readRemoteReading(config, name, signal);
            const text = record.text.trim().replace(/\s+/g, " ");
            return {
              name,
              title: text.length > 200 ? text.slice(0, 200) + "…" : text,
            };
          } catch {
            signal?.throwIfAborted();
            return { name };
          }
        }),
      )),
    );
  }
  return rows;
}

export async function listRemoteReadings(
  config: BackupConfig,
  signal?: AbortSignal,
) {
  return (await listFiles(config, signal)).filter(({ name }) =>
    validName(name),
  );
}
export function backupSize(bytes?: number) {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0)
    return "Size unknown";
  return bytes >= 1024 * 1024
    ? (bytes / (1024 * 1024)).toFixed(1) + " MB"
    : (bytes / 1024).toFixed(1) + " KB";
}
export async function listRemoteImages(
  config: BackupConfig,
  signal?: AbortSignal,
) {
  return (await listFiles(config, signal)).filter(({ name }) =>
    imageFile.test(name),
  );
}

async function listFiles(
  config: BackupConfig,
  signal?: AbortSignal,
  forDeletion = false,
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
    throw Error(`Cannot list reading backups (HTTP ${response.status}).`);
  }
  const xml = (await limitedBody(response, 4 * maxFile)).toString("utf8");
  const files = parseRemoteFiles(xml, target(config) + folder);
  if (forDeletion) {
    // A partial listing can hide references. Allow only the folder itself to be omitted.
    // Missing optional properties (such as a folder's length) do not hide resources.
    const listing = xml.replace(
      /<(?:[\w-]+:)?propstat\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?propstat>/gi,
      "",
    );
    const responses = xml.match(/<(?:[\w-]+:)?response\b[^>]*>/gi) ?? [];
    const hrefs =
      xml.match(/<(?:[\w-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/gi) ??
      [];
    const root = new URL(target(config) + folder);
    const self = hrefs.filter((h) => {
      const url = new URL(h.replace(/<[^>]+>/g, "").trim(), root);
      return (
        url.origin === root.origin &&
        url.pathname.replace(/\/$/, "") === root.pathname.slice(0, -1)
      );
    });
    if (
      !/<\/(?:[\w-]+:)?multistatus>\s*$/i.test(xml) ||
      /<(?:[\w-]+:)?status\b[^>]*>[^<]*\s[45]\d\d\b/i.test(listing) ||
      responses.length !== hrefs.length ||
      files.length + self.length !== responses.length
    )
      throw Error("Incomplete WebDAV listing. Image cleanup stopped.");
  }
  return [...new Map(files.map((file) => [file.name, file])).values()].sort(
    (a, b) =>
      (Date.parse(b.modified ?? "") || 0) -
        (Date.parse(a.modified ?? "") || 0) || a.name.localeCompare(b.name),
  );
}

const backupToken = (record: ReadingRecord, turns: ReadingChatTurn[]) =>
  (record.revision ? record.revision + ":" : "") +
  (record.collection
    ? record.collection.id + ":" + record.collection.name + ":"
    : "") +
  (turns.at(-1)?.id ?? "");

export async function deleteReadingBackup(
  db: ReadingHistory,
  config: BackupConfig,
  record: ReadingRecord,
) {
  if (record.temporary || !record.id) return;
  const tracking = await db.backupTracking(record.id, destinationKey(config));
  const name = readingBackupName(record.id);
  const path = folder + name;
  const response = await requestWebDAV(config, path, { method: "GET" });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404) return;
    throw Error(`Could not check the WebDAV backup (HTTP ${response.status}).`);
  }
  const etag = strongTag(response.headers.get("etag"));
  const raw = (await limitedBody(response, maxFile)).toString("utf8");
  const snapshot = decodeReadingBackup(raw, name);
  if (!etag) throw Error("WebDAV did not supply a strong ETag.");
  if (
    snapshot.record.text !== record.text ||
    (tracking && tracking.etag !== etag)
  )
    throw Error(
      "The WebDAV backup differs from the expected copy. Neither copy was deleted.",
    );

  const deleted = await requestWebDAV(config, path, {
    method: "DELETE",
    headers: { "If-Match": etag },
  });
  await deleted.body?.cancel();
  if (deleted.status === 412)
    throw Error(
      "The WebDAV backup changed during deletion. Neither copy was deleted.",
    );
  if (![200, 204, 404].includes(deleted.status))
    throw Error(`WebDAV did not confirm deletion (HTTP ${deleted.status}).`);
}

export async function backupReadings(
  db: ReadingHistory,
  config: BackupConfig,
  only?: readonly string[],
) {
  const destination = destinationKey(config);
  const result = { uploaded: 0, unchanged: 0, failed: 0 };
  let ready = false;
  const ids = only ?? db.pendingBackupIds(destination);
  let folderFailed = false;
  for await (const id of ids) {
    if (folderFailed) {
      result.failed++;
      continue;
    }
    try {
      const tracking = await db.backupTracking(id, destination);
      const name = readingBackupName(id);
      const record = await db.read(id);
      if (record.temporary) continue;
      const turns = await db.chatTurns(id);
      const chatToken = backupToken(record, turns);
      const body = JSON.stringify(
        decodeReadingBackup(
          JSON.stringify({
            version: 1,
            record,
            turns,
          }),
          name,
        ),
      );
      const digest = hash(body);
      if (tracking?.digest === digest) {
        if (tracking.chatToken !== chatToken)
          await db.markBackup(id, {
            destination,
            etag: tracking.etag,
            digest,
            chatToken,
          });
        result.unchanged++;
        continue;
      }
      if (!ready) {
        try {
          await ensureFolder(config);
          ready = true;
        } catch {
          folderFailed = true;
          result.failed++;
          continue;
        }
      }
      const response = await requestWebDAV(config, folder + name, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...(tracking
            ? { "If-Match": tracking.etag }
            : { "If-None-Match": "*" }),
        },
        body,
      });
      let etag = strongTag(response.headers.get("etag"));
      await response.body?.cancel();
      if (response.status === 412 || (response.ok && !etag)) {
        const check = await remote(config, name);
        if (check.raw !== body)
          throw Error("Remote reading changed; neither copy was overwritten.");
        etag = check.etag;
      } else if (!response.ok) {
        throw Error(`Reading backup upload failed (HTTP ${response.status}).`);
      }
      if (!etag) throw Error("WebDAV did not supply a strong ETag.");
      await db.markBackup(id, { destination, etag, digest, chatToken });
      result.uploaded++;
    } catch {
      result.failed++;
    }
  }
  if (folderFailed) return result;
  if (!only)
    for (const { id } of await db.images.ids()) {
      try {
        const collection = await db.collection(id);
        const state = await db.images.get(id);
        if (!collection || !state) continue;
        const body = JSON.stringify({
          version: 1,
          collection,
          files: state.files,
        });
        const digest = hash(body);
        const previous =
          state.destination === destination ? state.etag : undefined;
        if (previous && digest === state.digest) {
          result.unchanged++;
          continue;
        }
        if (!ready) {
          await ensureFolder(config);
          ready = true;
        }
        for (const file of state.files) {
          const data = await db.images.bytes(file);
          const put = await requestWebDAV(config, folder + file, {
            method: "PUT",
            headers: {
              "If-None-Match": "*",
              "Content-Type": file.endsWith(".webp")
                ? "image/webp"
                : file.endsWith(".png")
                  ? "image/png"
                  : "image/jpeg",
            },
            body: new Uint8Array(data),
          });
          await put.body?.cancel();
          if (!put.ok && put.status !== 412)
            throw Error("Cannot upload image.");
          await remoteImage(config, file);
        }
        const name = imageIndex(id);
        const put = await requestWebDAV(config, folder + name, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            ...(previous ? { "If-Match": previous } : { "If-None-Match": "*" }),
          },
          body,
        });
        await put.body?.cancel();
        if (!put.ok && put.status !== 412)
          throw Error("Cannot upload image index.");
        const check = await readIndex(config, name);
        if (check.raw !== body)
          throw Error("Remote collection images changed.");
        await db.images.mark(id, destination, check.etag, digest);
        result.uploaded++;
      } catch {
        result.failed++;
      }
    }
  return result;
}

const imageIndex = (id: string) => "images-" + hash(id) + ".json";
export async function remoteImage(
  config: BackupConfig,
  file: string,
  signal?: AbortSignal,
) {
  if (!imageFile.test(file)) throw Error("Invalid image filename.");
  const response = await requestWebDAV(config, folder + file, { signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("Missing collection image.");
  }
  const bytes = await limitedBody(response, imageLimit);
  if (imageName(bytes) !== file)
    throw Error("Collection image checksum mismatch.");
  return bytes;
}
async function readIndex(config: BackupConfig, name: string) {
  const response = await requestWebDAV(config, folder + name, {});
  const etag = strongTag(response.headers.get("etag"));
  if (!response.ok || !etag) {
    await response.body?.cancel();
    throw Error("Cannot verify collection images.");
  }
  return { etag, raw: (await limitedBody(response, 4096)).toString("utf8") };
}

function decodeImageIndex(raw: string, name: string) {
  const data = JSON.parse(raw);
  const collection = data.collection;
  if (
    data.version !== 1 ||
    typeof collection?.id !== "string" ||
    !/^[a-z0-9-]{1,100}$/i.test(collection.id) ||
    ["all", "temporary"].includes(collection.id) ||
    imageIndex(collection.id) !== name ||
    typeof collection.name !== "string" ||
    !collection.name.trim() ||
    collection.name.length > 120 ||
    /[\r\n\0]/.test(collection.name)
  )
    throw Error("Invalid collection image index.");
  validateImages(data.files);
  return { collection, files: data.files as string[] };
}

export async function restoreReadings(
  db: ReadingHistory,
  config: BackupConfig,
) {
  const destination = destinationKey(config);
  const result = { restored: 0, skipped: 0, failed: 0 };
  const files = await listFiles(config);
  for (const { name } of files.filter((file) => validName(file.name))) {
    try {
      const { raw, etag } = await remote(config, name);
      const snapshot = decodeReadingBackup(raw, name);
      if (await db.restore(snapshot.record, snapshot.turns)) {
        if (etag)
          await db.markBackup(snapshot.record.id, {
            destination,
            etag,
            digest: hash(JSON.stringify(snapshot)),
            chatToken: backupToken(snapshot.record, snapshot.turns),
          });
        result.restored++;
      } else result.skipped++;
    } catch {
      result.failed++;
    }
  }
  for (const { name } of files) {
    if (!/^images-[a-f0-9]{64}\.json$/.test(name)) continue;
    try {
      const { raw, etag } = await readIndex(config, name);
      const data = decodeImageIndex(raw, name);
      const collection = data.collection;
      if (await db.images.get(collection.id)) {
        result.skipped++;
        continue;
      }
      for (const file of data.files)
        await db.images.store(await remoteImage(config, file), file);
      if (
        await db.images.restore(
          collection,
          data.files,
          destination,
          etag,
          hash(raw),
        )
      )
        result.restored++;
      else result.skipped++;
    } catch {
      result.failed++;
    }
  }
  return result;
}

async function unusedImages(
  config: BackupConfig,
  candidates?: ReadonlySet<string>,
) {
  const files = await listFiles(config, undefined, true);
  const unused = new Map(
    files
      .filter(
        ({ name }) =>
          imageFile.test(name) && (!candidates || candidates.has(name)),
      )
      .map((file) => [file.name, file]),
  );
  for (const { name } of files) {
    if (!name.startsWith("images-")) continue;
    if (!/^images-[a-f0-9]{64}\.json$/.test(name))
      throw Error("Unknown collection image index. Cleanup stopped.");
    const { raw } = await readIndex(config, name);
    for (const file of decodeImageIndex(raw, name).files) unused.delete(file);
  }
  return [...unused.values()];
}

export async function cleanRemoteImages(
  config: BackupConfig,
  confirm: (count: number, size?: number) => Promise<boolean>,
  only?: string,
) {
  const files = await unusedImages(config, only ? new Set([only]) : undefined);
  if (!files.length) return 0;
  const size = files.every((f) => f.size !== undefined && f.size >= 0)
    ? files.reduce((sum, f) => sum + (f.size ?? 0), 0)
    : undefined;
  if (!(await confirm(files.length, size))) return;
  let deleted = 0;
  for (let i = 0; i < files.length; i += 20) {
    const tags = new Map<string, string>();
    for (const { name } of files.slice(i, i + 20)) {
      const head = await requestWebDAV(config, folder + name, {
        method: "HEAD",
      });
      await head.body?.cancel();
      if (head.status === 404) continue;
      const tag = strongTag(head.headers.get("etag"));
      if (head.status !== 200 || !tag)
        throw Error("Cannot verify the WebDAV image before deletion.");
      tags.set(name, tag);
    }
    // Recheck all collections after confirmation and before each batch.
    for (const { name } of await unusedImages(config, new Set(tags.keys()))) {
      const response = await requestWebDAV(config, folder + name, {
        method: "DELETE",
        headers: { "If-Match": tags.get(name)! },
      });
      await response.body?.cancel();
      if (response.status === 404) continue;
      if (![200, 204].includes(response.status))
        throw Error(
          `WebDAV did not confirm image deletion (HTTP ${response.status}).`,
        );
      deleted++;
    }
  }
  return deleted;
}

export async function removeCollectionImage(
  db: ReadingHistory,
  config: BackupConfig | undefined,
  id: string,
  file: string,
  expected: string[],
) {
  const state = await db.images.get(id);
  if (
    !state ||
    !expected.includes(file) ||
    JSON.stringify(state.files) !== JSON.stringify(expected)
  )
    throw Error("Collection changed. Reopen its images.");
  const next = expected.filter((f) => f !== file);
  if (config && state.destination === destinationKey(config) && state.etag) {
    const name = imageIndex(id);
    const current = await readIndex(config, name);
    const index = decodeImageIndex(current.raw, name);
    if (current.etag !== state.etag || hash(current.raw) !== state.digest)
      throw Error("Remote collection images changed. Removal stopped.");
    if (index.files.includes(file)) {
      // Remove only this reference, including when automatic uploads are disabled.
      const body = JSON.stringify({
        version: 1,
        collection: index.collection,
        files: index.files.filter((f) => f !== file),
      });
      const put = await requestWebDAV(config, folder + name, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "If-Match": current.etag,
        },
        body,
      });
      await put.body?.cancel();
      if (!put.ok) throw Error("Cannot update the WebDAV image index.");
      const check = await readIndex(config, name);
      if (check.raw !== body) throw Error("Remote collection images changed.");
      await db.images.mark(id, destinationKey(config), check.etag, hash(body));
    }
    await cleanRemoteImages(config, async () => true, file);
  }
  await db.images.set(id, next, expected);
}
