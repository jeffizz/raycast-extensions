import {
  CollectionLibrary,
  librarySchema,
  restoreCollectionSQL,
} from "./collection-library";
import { createHash } from "node:crypto";
import { ReadingImages } from "./reading-images";
import { storedReadingDrafts, type GrammarDraft } from "../grammar/draft-model";
import { chmod, link, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { now, uid } from "../core/model";
import { sql, sqlite } from "../core/sqlite";
import { readingQuoteKey, type ReadingAnalysis } from "./reading-analysis";
import {
  READING_CHAT_SESSION_LIMIT,
  type ReadingChatTurn,
} from "./reading-chat-context";

export const READING_HISTORY_PAGE = 30;
export const ANALYSIS_HISTORY_FILENAME = "analysis-history.sqlite";
export const ALL_ANALYSES = "all";
export const ANALYSIS_INBOX = "inbox";
export const TEMPORARY_ANALYSES = "temporary";
export type AnalysisCollection = { id: string; name: string };
export const ANALYSIS_COLLECTION_PAGE = 30;
const collectionKey = `CASE WHEN json_extract(data,'$.temporary')=1 THEN 'temporary' ELSE coalesce(json_extract(data,'$.collection.id'),'inbox') END`;
const permanent = "coalesce(json_extract(data,'$.temporary'),0)=0";
const BACKUP_PAGE_SIZE = 100;
type HistoryOrder = "recent" | "oldest";
export type ReadingRecord = {
  id: string;
  at: string;
  text: string;
  analysis: ReadingAnalysis;
  revision?: string;
  grammarDrafts?: GrammarDraft[];
  collection?: AnalysisCollection;
  temporary?: true;
  provider: string;
  model: string;
};

export type ReadingBackupTracking = {
  destination: string;
  etag: string;
  digest: string;
  chatToken: string;
};

function collectionName(value: string) {
  const name = value.trim();
  const key = readingQuoteKey(name);
  if (
    !key ||
    name.length > 120 ||
    name.includes("\0") ||
    name.includes("\n") ||
    name.includes("\r") ||
    ["inbox", "temporary analyses"].includes(key)
  )
    throw Error(
      "Use a collection name of 1–120 characters, other than Inbox or Temporary Analyses.",
    );
  return { name, key };
}

export type CollectionContent = "texts" | "expressions" | "vocabulary";

export function readingDraftScope(id: string, text: string) {
  return createHash("sha256")
    .update(JSON.stringify([id, text]))
    .digest("hex");
}
export class ReadingHistory {
  readonly library: CollectionLibrary;
  readonly images: ReadingImages;
  private ready?: Promise<void>;
  private path: string;
  constructor(private readonly root: string) {
    this.path = join(root, ANALYSIS_HISTORY_FILENAME);
    this.library = new CollectionLibrary(this.path, () => this.init());
    this.images = new ReadingImages(root, this.path, () => this.init());
  }

  private async migrateLegacy() {
    const exists = async (path: string) => {
      try {
        await stat(path);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    };
    const legacy = join(this.root, "reading-history.sqlite");
    if ((await exists(this.path)) || !(await exists(legacy))) return;
    const stage = await mkdtemp(join(this.root, ".analysis-history-"));
    try {
      const snapshot = join(stage, ANALYSIS_HISTORY_FILENAME);
      // Snapshot committed SQLite data, including pages in a live WAL.
      await sqlite(legacy, `VACUUM INTO ${sql(snapshot)};`, true, "list");
      await chmod(snapshot, 0o600);
      try {
        // Publish atomically without replacing a database another command initialized.
        await link(snapshot, this.path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }

  private init() {
    return (this.ready ??= (async () => {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      await this.migrateLegacy();
      const schema = await sqlite(
        this.path,
        `PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS readings(id TEXT PRIMARY KEY, at TEXT NOT NULL, excerpt TEXT NOT NULL, translation TEXT NOT NULL, search TEXT NOT NULL, data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS analysis_images(id TEXT PRIMARY KEY,files TEXT NOT NULL,destination TEXT,etag TEXT,digest TEXT);
        CREATE TABLE IF NOT EXISTS analysis_collections(id TEXT PRIMARY KEY, name TEXT NOT NULL, search TEXT NOT NULL, used TEXT NOT NULL);
        ${librarySchema}
 CREATE INDEX IF NOT EXISTS analysis_collections_name ON analysis_collections(search, id);
        CREATE INDEX IF NOT EXISTS analysis_collections_used ON analysis_collections(used DESC, id);
        CREATE INDEX IF NOT EXISTS reading_history_collection ON readings(${collectionKey}, at, id);
        CREATE INDEX IF NOT EXISTS reading_history_date ON readings(at, id);
        CREATE TABLE IF NOT EXISTS reading_chat_turns(seq INTEGER PRIMARY KEY, reading_id TEXT NOT NULL, id TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS reading_chat_by_reading ON reading_chat_turns(reading_id, seq);
        CREATE TABLE IF NOT EXISTS analysis_backup_state(reading_id TEXT PRIMARY KEY, destination TEXT NOT NULL, etag TEXT NOT NULL, digest TEXT NOT NULL, chat_token TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS analysis_backup_cleanup AFTER DELETE ON readings BEGIN
          DELETE FROM analysis_backup_state WHERE reading_id=OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS reading_chat_cleanup AFTER DELETE ON readings BEGIN
          DELETE FROM reading_chat_turns WHERE reading_id=OLD.id;
        END;
        PRAGMA user_version;`,
        false,
        "list",
      );
      if (schema.split("\n").at(-1) === "0") {
        // A new revision queues permanent analyses without discarding their WebDAV ETags.
        await sqlite(
          this.path,
          `BEGIN IMMEDIATE;
          UPDATE readings SET data=json_set(
            json_remove(data,'$.analysis.collocations'),
            '$.analysis.expressions', json_extract(data,'$.analysis.collocations'),
            '$.revision', lower(hex(randomblob(16)))
          )
          WHERE json_type(data,'$.analysis.collocations')='array'
            AND json_type(data,'$.analysis.expressions') IS NULL;
          PRAGMA user_version=1;
          COMMIT;`,
        );
      }
      await chmod(this.path, 0o600);
    })().catch((error) => {
      this.ready = undefined;
      throw error;
    }));
  }

  async collection(id: string): Promise<AnalysisCollection | undefined> {
    if (id === ANALYSIS_INBOX) return { id, name: "Inbox" };
    if (id === TEMPORARY_ANALYSES) return { id, name: "Temporary Analyses" };
    await this.init();
    const raw = await sqlite(
      this.path,
      `SELECT id,name FROM analysis_collections WHERE id=${sql(id)};`,
      true,
    );
    return JSON.parse(raw || "[]")[0];
  }

  async collections(query: string, page: number, signal?: AbortSignal) {
    const offset = page * ANALYSIS_COLLECTION_PAGE;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(page))
      throw Error("Invalid collection page.");
    await this.init();
    const key = readingQuoteKey(query.slice(0, 120));
    const rows = JSON.parse(
      (await sqlite(
        this.path,
        `
      SELECT id,name FROM analysis_collections WHERE instr(search,${sql(key)})>0
      ORDER BY rowid DESC
      LIMIT ${ANALYSIS_COLLECTION_PAGE + 1} OFFSET ${offset};
    `,
        true,
        "json",
        { signal, maxBytes: 64_000 },
      )) || "[]",
    ) as AnalysisCollection[];
    return {
      query,
      page,
      rows: rows.slice(0, ANALYSIS_COLLECTION_PAGE),
      hasNext: rows.length > ANALYSIS_COLLECTION_PAGE,
    };
  }

  async recentCollections(signal?: AbortSignal) {
    await this.init();
    const raw = await sqlite(
      this.path,
      "SELECT id,name FROM analysis_collections WHERE used<>'' ORDER BY used DESC,id LIMIT 5;",
      true,
      "json",
      { signal, maxBytes: 8192 },
    );
    return JSON.parse(raw || "[]") as AnalysisCollection[];
  }

  async createCollection(
    value: string,
    parent = "",
  ): Promise<AnalysisCollection> {
    const { name, key } = collectionName(value);
    await this.init();
    const id = uid();
    const result = await sqlite(
      this.path,
      `
      BEGIN IMMEDIATE; INSERT INTO analysis_collections SELECT ${sql(id)},${sql(name)},${sql(key)},${sql(now())}
      WHERE (${sql(parent)}='' OR EXISTS(SELECT 1 FROM analysis_nodes WHERE id=${sql(parent)} AND folder_name IS NOT NULL)) AND NOT EXISTS(SELECT 1 FROM analysis_collections c LEFT JOIN analysis_nodes n ON n.id=c.id WHERE search=${sql(key)} AND coalesce(n.parent,'')=${sql(parent)});
      SELECT changes();
      INSERT INTO analysis_nodes SELECT ${sql(id)},${sql(parent)},NULL,0 WHERE changes()=1;COMMIT;
    `,
      false,
      "list",
    );
    if (result.trim() !== "1") throw Error("This collection already exists.");
    return { id, name };
  }

  async renameCollection(
    id: string,
    value: string,
  ): Promise<AnalysisCollection> {
    const { name, key } = collectionName(value);
    await this.init();
    const result = await sqlite(
      this.path,
      `BEGIN IMMEDIATE;
      UPDATE analysis_collections SET name=${sql(name)}, search=${sql(key)}
      WHERE id=${sql(id)} AND NOT EXISTS (
        SELECT 1 FROM analysis_collections WHERE search=${sql(key)} AND id<>${sql(id)} AND coalesce((SELECT parent FROM analysis_nodes WHERE id=analysis_collections.id),'')=coalesce((SELECT parent FROM analysis_nodes WHERE id=${sql(id)}),'')
      );
      CREATE TEMP TABLE renamed AS SELECT changes() AS ok;
      UPDATE readings SET data=json_set(data,'$.collection.name',${sql(name)})
      WHERE (${collectionKey})=${sql(id)} AND (SELECT ok FROM renamed)=1;
      SELECT ok FROM renamed;
      COMMIT;`,
      false,
      "list",
    );
    if (result.trim() !== "1")
      throw Error("Collection unavailable or that name is already in use.");
    return { id, name };
  }

  async collectionContent(
    id: string,
    kind: CollectionContent,
    page: number,
    signal?: AbortSignal,
  ) {
    if (!id || id === ALL_ANALYSES || id === TEMPORARY_ANALYSES)
      throw Error("Choose a permanent collection.");
    const offset = page * READING_HISTORY_PAGE;
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw Error("Invalid collection page.");
    await this.init();
    const texts = kind === "texts";
    const title = texts
      ? "r.data ->> '$.text'"
      : kind === "expressions"
        ? "item.value ->> '$.pattern'"
        : "item.value ->> '$.headword'";
    const gloss = texts
      ? "r.data ->> '$.analysis.translation'"
      : kind === "expressions"
        ? "item.value ->> '$.meaning'"
        : "item.value ->> '$.zh'";
    const count = texts
      ? "count(*)"
      : `coalesce(sum(json_array_length(r.data, '$.analysis.${kind}')), 0)`;
    const raw = await sqlite(
      this.path,
      `
      WITH page_rows AS (
      SELECT r.id, ${texts ? "0" : "item.key"} AS position, ${title} AS title,
        ${gloss} AS gloss, r.excerpt AS source, ${texts ? "NULL" : "item.value"} AS candidate
      FROM readings r ${texts ? "" : `JOIN json_each(r.data, '$.analysis.${kind}') item`}
      WHERE (${collectionKey})=${sql(id)}
      ORDER BY r.at, r.id, position LIMIT ${READING_HISTORY_PAGE} OFFSET ${offset}
      )
      SELECT (SELECT ${count} FROM readings r WHERE (${collectionKey})=${sql(id)}) AS total,
        (SELECT json_group_array(json_object('id', id, 'position', position, 'title', title,
          'gloss', gloss, 'source', source, 'candidate', json(candidate))) FROM page_rows) AS rows;
    `,
      true,
      "json",
      { signal, maxBytes: 512_000 },
    );
    const [{ total, rows }] = JSON.parse(raw) as {
      total: number;
      rows: string;
    }[];
    const items = JSON.parse(rows) as {
      id: string;
      position: number;
      title: string;
      gloss: string;
      source: string;
      candidate:
        | ReadingAnalysis["vocabulary"][number]
        | ReadingAnalysis["expressions"][number]
        | null;
    }[];
    return {
      page,
      offset,
      total,
      rows: items,
      hasNext: offset + items.length < total,
    };
  }

  async useCollection(id: string) {
    if (id === ANALYSIS_INBOX || id === TEMPORARY_ANALYSES) return;
    await this.init();
    await sqlite(
      this.path,
      `UPDATE analysis_collections SET used=${sql(now())} WHERE id=${sql(id)};`,
    );
  }

  async move(id: string, destination: string) {
    const collection = await this.collection(destination);
    if (!collection || destination === TEMPORARY_ANALYSES)
      throw Error("Choose a permanent destination collection.");
    await this.init();
    const data = "json_remove(data,'$.temporary','$.collection')";
    const updated =
      destination === ANALYSIS_INBOX
        ? data
        : `json_set(${data},'$.collection',json(${sql(JSON.stringify(collection))}))`;
    const result = await sqlite(
      this.path,
      `
      UPDATE readings SET data=${updated} WHERE id=${sql(id)};
      SELECT changes();
    `,
      false,
      "list",
    );
    if (result.trim() !== "1")
      throw Error("This analysis is no longer in history.");
  }

  async pruneTemporary(today = new Date()) {
    await this.init();
    const cutoff = new Date(today.getTime() - 30 * 86_400_000).toISOString();
    await sqlite(
      this.path,
      `
      PRAGMA secure_delete=ON;
      DELETE FROM readings WHERE (${collectionKey})='temporary' AND at<=${sql(cutoff)};
    `,
    );
  }

  async save(value: Omit<ReadingRecord, "id" | "at">) {
    const row = { ...value, id: uid(), at: now() };
    await this.restore(row, []);
    return row;
  }

  private searchKey(row: Pick<ReadingRecord, "text" | "analysis">) {
    return readingQuoteKey(
      [
        row.text,
        row.analysis.translation,
        ...row.analysis.vocabulary.map((item) => item.headword),
        ...row.analysis.expressions.flatMap((item) => [
          item.pattern,
          item.headword,
        ]),
      ].join(" "),
    );
  }

  async migrateDrafts(lookup: (key: string) => Promise<string | undefined>) {
    await this.init();
    let cursor = "";
    for (;;) {
      const raw = await sqlite(
        this.path,
        `SELECT id,data ->> '$.text' AS text FROM readings WHERE ${permanent} AND id>${sql(cursor)} AND json_type(data,'$.grammarDrafts') IS NULL ORDER BY id LIMIT 10`,
        true,
        "json",
        { maxBytes: 256000 },
      );
      const rows = JSON.parse(raw || "[]") as { id: string; text: string }[];
      if (!rows.length) return;
      for (const { id, text } of rows) {
        cursor = id;
        const legacy = await lookup(
          "reading-grammar-drafts-v1:" + readingDraftScope(id, text),
        );
        if (!legacy) continue;
        let items: GrammarDraft[];
        try {
          items = storedReadingDrafts(JSON.parse(legacy));
        } catch {
          continue;
        }
        await this.saveGrammarDrafts(id, text, items, true);
      }
    }
  }
  async saveGrammarDrafts(
    id: string,
    text: string,
    drafts: GrammarDraft[],
    missingOnly = false,
  ) {
    await this.init();
    const value = JSON.stringify(storedReadingDrafts(drafts));
    if (Buffer.byteLength(value) > 320000)
      throw Error("Grammar drafts are too large.");
    const changed = await sqlite(
      this.path,
      `UPDATE readings SET data=json_set(data,'$.grammarDrafts',json(${sql(value)}),'$.revision',${sql(uid())})
      WHERE id=${sql(id)} AND data ->> '$.text'=${sql(text)} ${missingOnly ? "AND json_type(data,'$.grammarDrafts') IS NULL" : ""};
      SELECT changes();`,
      false,
      "list",
    );
    if (!missingOnly && changed.trim() !== "1")
      throw Error("This analysis is no longer available.");
  }

  async replaceAnalysis(
    id: string,
    value: Pick<ReadingRecord, "text" | "analysis" | "provider" | "model">,
  ) {
    await this.init();
    const revision = uid();
    const output = await sqlite(
      this.path,
      `
      PRAGMA secure_delete=ON;
      UPDATE readings SET
        translation=${sql(value.analysis.translation.slice(0, 180))},
        search=${sql(this.searchKey(value))},
        data=json_set(data, '$.analysis', json(${sql(JSON.stringify(value.analysis))}),
          '$.provider', ${sql(value.provider)}, '$.model', ${sql(value.model)}, '$.revision', ${sql(revision)})
      WHERE id=${sql(id)} AND (data ->> '$.text')=${sql(value.text)}
      RETURNING data;
    `,
      false,
      "list",
      { maxBytes: 1024 * 1024 },
    );
    const [, raw] = output.split("\n", 2);
    if (!raw) throw Error("This reading is no longer in history.");
    return JSON.parse(raw) as ReadingRecord;
  }

  async deleteAnalysis(id: string) {
    await this.init();
    const result = await sqlite(
      this.path,
      `
      PRAGMA secure_delete=ON;
      DELETE FROM readings WHERE id=${sql(id)};
      SELECT changes();
    `,
      false,
      "list",
    );
    if (result.trim().split("\n").at(-1) !== "1")
      throw Error("This reading is no longer in history.");
  }

  async restore(row: ReadingRecord, turns: ReadingChatTurn[]) {
    await this.init();
    const search = this.searchKey(row);
    const id = sql(row.id);
    const collection = row.collection;
    const importCollection =
      collection && !row.temporary
        ? restoreCollectionSQL(
            collection.id,
            collection.name,
            "(SELECT ok FROM imported)=1",
          ) +
          `
        UPDATE readings SET data=json_set(data,'$.collection.name',(SELECT name FROM analysis_collections WHERE id=${sql(collection.id)}))
        WHERE id=${id} AND (SELECT ok FROM imported)=1;`
        : "";
    const result = await sqlite(
      this.path,
      `PRAGMA secure_delete=ON; BEGIN IMMEDIATE;
      CREATE TEMP TABLE imported(ok INTEGER);
      INSERT OR IGNORE INTO readings VALUES(${sql(row.id)},${sql(row.at)},${sql(row.text.slice(0, 240))},${sql(row.analysis.translation.slice(0, 180))},${sql(search)},${sql(JSON.stringify(row))});
      INSERT INTO imported VALUES(changes());
      ${importCollection}
      ${turns
        .map(
          (
            turn,
          ) => `INSERT INTO reading_chat_turns(reading_id,id,question,answer)
        SELECT ${id},${sql(turn.id)},${sql(turn.question)},${sql(turn.answer)} WHERE (SELECT ok FROM imported)=1;`,
        )
        .join("\n")}
      SELECT ok FROM imported;
      COMMIT;`,
      false,
      "list",
    );
    return result.split("\n").at(-1) === "1";
  }

  async *pendingBackupIds(destination: string): AsyncGenerator<string> {
    await this.init();
    // Successful uploads leave the pending set, so offsets would skip records.
    let cursor: { at: string; id: string } | undefined;
    while (true) {
      const raw = await sqlite(
        this.path,
        `SELECT r.id, r.at FROM readings r
      LEFT JOIN analysis_backup_state b ON b.reading_id=r.id AND b.destination=${sql(destination)}
      WHERE ${permanent} AND (b.reading_id IS NULL OR b.chat_token <>
        coalesce((r.data ->> '$.revision') || ':','') ||
        coalesce((r.data ->> '$.collection.id') || ':' || (r.data ->> '$.collection.name') || ':','') || coalesce(
          (SELECT t.id FROM reading_chat_turns t WHERE t.reading_id=r.id ORDER BY t.seq DESC LIMIT 1), ''
        ))
      ${cursor ? `AND (r.at, r.id) < (${sql(cursor.at)}, ${sql(cursor.id)})` : ""}
      ORDER BY r.at DESC, r.id DESC LIMIT ${BACKUP_PAGE_SIZE};`,
        true,
        "json",
        { maxBytes: 128_000 },
      );
      const rows = JSON.parse(raw || "[]") as { at: string; id: string }[];
      for (const row of rows) yield row.id;
      if (rows.length < BACKUP_PAGE_SIZE) return;
      cursor = rows[rows.length - 1];
    }
  }

  async backupTracking(
    id: string,
    destination: string,
  ): Promise<ReadingBackupTracking | undefined> {
    await this.init();
    const raw = await sqlite(
      this.path,
      `SELECT destination, etag, digest, chat_token AS chatToken FROM analysis_backup_state
      WHERE reading_id=${sql(id)} AND destination=${sql(destination)};`,
      true,
      "json",
      { maxBytes: 4096 },
    );
    return (JSON.parse(raw || "[]") as ReadingBackupTracking[])[0];
  }

  async markBackup(id: string, state: ReadingBackupTracking) {
    await this.init();
    await sqlite(
      this.path,
      `INSERT OR REPLACE INTO analysis_backup_state
      SELECT ${sql(id)},${sql(state.destination)},${sql(state.etag)},${sql(state.digest)},${sql(state.chatToken)}
      WHERE EXISTS (SELECT 1 FROM readings WHERE id=${sql(id)});`,
    );
  }

  async chatTurns(
    id: string,
    signal?: AbortSignal,
  ): Promise<ReadingChatTurn[]> {
    if (!id) return [];
    await this.init();
    const raw = await sqlite(
      this.path,
      `
      SELECT id, question, answer FROM reading_chat_turns
      WHERE reading_id=${sql(id)} ORDER BY seq DESC LIMIT ${READING_CHAT_SESSION_LIMIT};`,
      true,
      "json",
      { signal, maxBytes: 1_000_000 },
    );
    return (JSON.parse(raw || "[]") as ReadingChatTurn[]).reverse();
  }

  async addChatTurn(readingId: string, turn: ReadingChatTurn) {
    if (!readingId) return;
    if (
      !turn.question.trim() ||
      !turn.answer.trim() ||
      turn.question.length > 2000 ||
      turn.answer.length > 6000
    )
      throw Error("Invalid reading chat turn.");
    await this.init();
    const id = sql(readingId);
    await sqlite(
      this.path,
      `PRAGMA secure_delete=ON; BEGIN IMMEDIATE;
      INSERT INTO reading_chat_turns(reading_id,id,question,answer)
      SELECT ${id},${sql(turn.id)},${sql(turn.question)},${sql(turn.answer)}
      WHERE EXISTS (SELECT 1 FROM readings WHERE id=${id});
      DELETE FROM reading_chat_turns WHERE seq IN (
        SELECT seq FROM reading_chat_turns WHERE reading_id=${id}
        ORDER BY seq DESC LIMIT -1 OFFSET ${READING_CHAT_SESSION_LIMIT}
      );
      COMMIT;`,
    );
  }

  async sentenceMatches(id: string, originals: string[], signal?: AbortSignal) {
    await this.init();
    const raw = await sqlite(
      this.path,
      `SELECT DISTINCT json_extract(data,'$.text') original FROM readings WHERE (${collectionKey})=${sql(id)} AND json_extract(data,'$.text') IN (SELECT value FROM json_each(${sql(JSON.stringify(originals))}));`,
      true,
      "json",
      { signal, maxBytes: 1000000 },
    );
    return new Set(
      (JSON.parse(raw || "[]") as { original: string }[]).map(
        (r) => r.original,
      ),
    );
  }
  async findOriginal(
    text: string,
    signal?: AbortSignal,
    collectionId = ANALYSIS_INBOX,
  ) {
    await this.init();
    const rows = JSON.parse(
      (await sqlite(
        this.path,
        `
      SELECT id, data ->> '$.text' AS original FROM readings
      WHERE ${collectionId === ALL_ANALYSES ? permanent : `(${collectionKey})=${sql(collectionId)}`} AND
        (data ->> '$.text' = ${sql(text.trim())} OR instr(search,${sql(readingQuoteKey(text))})=1)
      ORDER BY (data ->> '$.text' = ${sql(text.trim())}) DESC,
        length(CAST(data ->> '$.text' AS BLOB)), at DESC, id DESC
      LIMIT 12;`,
        true,
        "json",
        { signal, maxBytes: 512000 },
      )) || "[]",
    ) as { id: string; original: string }[];
    const key = readingQuoteKey(text);
    return rows.find((row) => readingQuoteKey(row.original) === key)?.id;
  }

  async page(
    query: string,
    order: HistoryOrder,
    page: number,
    signal?: AbortSignal,
    collectionId = ANALYSIS_INBOX,
  ) {
    if (collectionId === TEMPORARY_ANALYSES) await this.pruneTemporary();
    await this.init();
    const offset = page * READING_HISTORY_PAGE;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(page))
      throw Error("Invalid analysis history page.");
    const key = readingQuoteKey(query.slice(0, 6000));
    const tokens = key.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
    const exact = `instr(search,${sql(key)})>0`;
    const fuzzy =
      tokens.length > 1 && tokens.length <= 12
        ? [...new Set(tokens)]
            .map((token) => `instr(search,${sql(token)})>0`)
            .join(" AND ")
        : "";
    const direction = order === "oldest" ? "ASC" : "DESC";
    const rows = JSON.parse(
      (await sqlite(
        this.path,
        `
      SELECT id, at, excerpt, translation FROM readings
      WHERE ${collectionId === ALL_ANALYSES ? permanent : `(${collectionKey})=${sql(collectionId)}`} AND (${exact}${fuzzy ? ` OR (${fuzzy})` : ""})
      ORDER BY at ${direction}, id ${direction}
      LIMIT ${READING_HISTORY_PAGE + 1} OFFSET ${offset};`,
        true,
        "json",
        { signal, maxBytes: 192000 },
      )) || "[]",
    ) as { id: string; at: string; excerpt: string; translation: string }[];
    return {
      query,
      collectionId,
      order,
      page,
      rows: rows.slice(0, READING_HISTORY_PAGE),
      hasNext: rows.length > READING_HISTORY_PAGE,
    };
  }

  async read(id: string, signal?: AbortSignal) {
    await this.init();
    const raw = await sqlite(
      this.path,
      `SELECT data FROM readings WHERE id=${sql(id)};`,
      true,
      "list",
      { signal, maxBytes: 1024 * 1024 },
    );
    if (!raw) throw Error("This reading is no longer in history.");
    return JSON.parse(raw) as ReadingRecord;
  }
}
