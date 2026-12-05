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
  const files = parseRemoteFiles(
    (await limitedBody(response, 4 * maxFile)).toString("utf8"),
    target(config) + folder,
  );
  return [
    ...new Map(
      files
        .filter(({ name }) => validName(name))
        .map((file) => [file.name, file]),
    ).values(),
  ].sort(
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
  const ids = only ?? (await db.pendingBackupIds(destination));
  for (const id of ids) {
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
          result.failed = ids.length - result.unchanged;
          return result;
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
  return result;
}

export async function restoreReadings(
  db: ReadingHistory,
  config: BackupConfig,
) {
  const destination = destinationKey(config);
  const result = { restored: 0, skipped: 0, failed: 0 };
  for (const { name } of await listRemoteReadings(config)) {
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
  return result;
}
