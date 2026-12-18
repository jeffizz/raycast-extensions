import { spawn } from "node:child_process";
import { reorderedGroupName } from "./group-order";
import { emptyDailyUsage, limitDailyQueue, localDay } from "./daily-limits";
import { recordAnswer, type Question } from "./learning";
import type { Grade } from "ts-fsrs";
import type { PracticeTime } from "./practice-time";
import {
  mkdir,
  chmod,
  writeFile,
  readFile,
  mkdtemp,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  emptyLibrary,
  Library,
  type Mode,
  validateLibrary,
  now,
  uid,
  Word,
} from "./model";
import { sensesToCopy } from "./headword-review";

export const sql = (s: string) =>
  `CAST(X'${Buffer.from(s, "utf8").toString("hex")}' AS TEXT)`;
export function sqlite(
  path: string,
  query: string,
  readonly = false,
  outputMode: "json" | "list" = "json",
  options: { signal?: AbortSignal; maxBytes?: number } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const { signal, maxBytes = 256 * 1024 * 1024 } = options;
    signal?.throwIfAborted();
    const p = spawn(
      "/usr/bin/sqlite3",
      [
        ...(readonly ? ["-readonly"] : []),
        "-batch",
        "-bail",
        `-${outputMode}`,
        path,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const output: Buffer[] = [],
      errors: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      p.kill();
      reject(Error("SQLite operation timed out."));
    }, 60000);
    const abort = () => {
      p.kill();
      reject(signal?.reason);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    signal?.addEventListener("abort", abort, { once: true });
    p.stdout.on("data", (b) => {
      size += b.length;
      if (size > maxBytes) {
        p.kill();
        reject(Error("Database result is too large."));
      }
      output.push(Buffer.from(b));
    });
    p.stderr.on("data", (b) => errors.push(Buffer.from(b)));
    p.on("error", (e) => {
      cleanup();
      reject(e);
    });
    p.stdin.on("error", () => {});
    p.on("close", (code) => {
      cleanup();
      if (code === 0) resolve(Buffer.concat(output).toString("utf8").trim());
      else
        reject(
          Error(
            `SQLite: ${Buffer.concat(errors).toString("utf8").trim() || "operation failed"}`,
          ),
        );
    });
    p.stdin.end(`.timeout 10000\nPRAGMA foreign_keys=ON;\n${query}\n`);
  });
}
export async function readSQLiteBackup(data: Buffer): Promise<Library> {
  if (data.subarray(0, 16).toString() !== "SQLite format 3\0")
    throw Error("Not a SQLite backup.");
  const root = await mkdtemp(join(tmpdir(), "fv-restore-"));
  try {
    const path = join(root, "vocabulary.sqlite");
    await writeFile(path, data, { mode: 0o600 });
    const integrity = JSON.parse(
      await sqlite(
        path,
        "PRAGMA trusted_schema=OFF; PRAGMA quick_check;",
        true,
      ),
    );
    if (integrity.length !== 1 || integrity[0].quick_check !== "ok")
      throw Error("SQLite backup integrity check failed.");
    const tables = JSON.parse(
      await sqlite(
        path,
        "SELECT name,type FROM sqlite_master WHERE name NOT LIKE 'sqlite_%';",
        true,
      ),
    );
    if (
      tables.some((t: { type: string }) => !["table", "index"].includes(t.type))
    )
      throw Error("Unexpected views or triggers in SQLite backup.");
    const ver = JSON.parse(await sqlite(path, "PRAGMA user_version;", true))[0]
      ?.user_version;
    if (ver !== 1) throw Error("Unsupported SQLite backup version.");
    const reader = new Store(root);
    reader.ready = Promise.resolve();
    const lib = await reader.load();
    validateLibrary(lib);
    return lib;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const schema = `PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS words(id TEXT PRIMARY KEY,word TEXT NOT NULL,archived INTEGER NOT NULL,practice INTEGER NOT NULL,familiarity TEXT NOT NULL,updated_at TEXT NOT NULL,data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS words_lookup ON words(word);
CREATE TABLE IF NOT EXISTS expression_views(
  word_id TEXT PRIMARY KEY REFERENCES words(id) ON DELETE CASCADE,
  viewed_at TEXT NOT NULL,
  view_count INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS practice_time(
  mode TEXT NOT NULL,
  day TEXT NOT NULL,
  elapsed_ms INTEGER NOT NULL CHECK(elapsed_ms > 0),
  PRIMARY KEY(mode, day)
);
CREATE TABLE IF NOT EXISTS groups_data(id TEXT PRIMARY KEY,data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cards(id TEXT PRIMARY KEY,word_id TEXT NOT NULL REFERENCES words(id),data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY,word_id TEXT NOT NULL REFERENCES words(id),at TEXT NOT NULL,data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS reviews_word ON reviews(word_id,at);
PRAGMA user_version=1;`;
export const COLLOCATION_PAGE_SIZE = 40;
export type CollocationSort = "recent" | "frequent" | "alphabetical";
type CollocationRow = {
  id: string;
  word: string;
  pattern: string;
  zh: string;
  en: string;
  french: string;
  translation: string;
};
function addCollectionMemberships(
  words: Word[],
  collectionIds: readonly string[],
) {
  const ids = [...new Set(collectionIds)];
  return ids.length
    ? `
      CREATE TEMP TABLE collection_guard(ok INTEGER CONSTRAINT collection_exists CHECK(ok=1));
      INSERT INTO collection_guard SELECT count(*)=${ids.length}
      FROM meta m, json_each(m.value,'$.settings.collections') c
      WHERE m.key='header' AND (c.value ->> '$.id') IN (${ids.map(sql).join(",")});
      ${words
        .flatMap((word) =>
          ids.map(
            (id) => `
        UPDATE meta SET value=json_insert(value, (
          SELECT c.fullkey || '.wordIds[#]' FROM json_each(meta.value,'$.settings.collections') c
          WHERE (c.value ->> '$.id')=${sql(id)}
        ), ${sql(word.id)}) WHERE key='header' AND NOT EXISTS (
          SELECT 1 FROM json_each(meta.value,'$.settings.collections') c, json_each(c.value,'$.wordIds') member
          WHERE (c.value ->> '$.id')=${sql(id)} AND member.value=${sql(word.id)}
        );
      `,
          ),
        )
        .join("")}
    `
    : "";
}

export class Store {
  path: string;
  /** Internal initialization latch; set for isolated read-only backup validation. */
  ready?: Promise<void>;
  constructor(public root: string) {
    this.path = join(root, "vocabulary.sqlite");
  }
  async init() {
    if (!this.ready)
      this.ready = (async () => {
        await mkdir(this.root, { recursive: true, mode: 0o700 });
        const ver = Number(
          await sqlite(this.path, "PRAGMA user_version;").then(
            (s) => JSON.parse(s || "[]")[0]?.user_version ?? 0,
          ),
        );
        if (ver > 1)
          throw Error(
            "This database was created by a newer plugin. Update before opening it.",
          );
        await sqlite(this.path, schema);
        await chmod(this.path, 0o600);
        await sqlite(
          this.path,
          `INSERT OR IGNORE INTO meta VALUES('header',${sql(JSON.stringify({ ...emptyLibrary(), words: undefined, groups: undefined, cards: undefined, reviews: undefined }))});`,
        );
      })();
    return this.ready;
  }
  async loadBackupSettings(): Promise<
    { backup: NonNullable<Library["settings"]>["backup"] } | undefined
  > {
    await this.init();
    const [row] = JSON.parse(
      await sqlite(
        this.path,
        "SELECT value -> '$.settings.backup' AS backup FROM meta WHERE key='header';",
        true,
        "json",
        { maxBytes: 4096 },
      ),
    );
    return row?.backup ? { backup: JSON.parse(row.backup) } : undefined;
  }
  async load(
    includeHistory = true,
    reviewsSince?: string | false,
  ): Promise<Library> {
    await this.init();
    const raw = await sqlite(
      this.path,
      `PRAGMA trusted_schema=OFF; BEGIN;
      SELECT 'header' AS kind,value AS data FROM meta WHERE key='header'
      UNION ALL SELECT 'words',data FROM (SELECT data FROM words ORDER BY rowid)
      UNION ALL SELECT 'groups',data FROM groups_data
      ${includeHistory ? "UNION ALL SELECT 'cards',data FROM cards" : ""}
      ${includeHistory && reviewsSince !== false ? `UNION ALL SELECT 'reviews',data FROM reviews ${reviewsSince ? `WHERE at >= ${sql(reviewsSince)}` : ""}` : ""}; COMMIT;`,
      true,
    );
    // Plain text rows avoid costly nested JSON aggregation inside the sqlite CLI.
    const rows: { kind: string; data: string }[] = JSON.parse(raw || "[]");
    const header = rows.find((r) => r.kind === "header");
    if (!header) throw Error("Missing library header.");
    const lib: Library = {
      ...JSON.parse(header.data),
      words: [],
      groups: [],
      cards: [],
      reviews: [],
    };
    for (const row of rows)
      if (row.kind !== "header")
        lib[row.kind as "words"].push(JSON.parse(row.data));
    return lib;
  }
  async practiceDailyUsage(lib: Library, modes: Mode[], date = new Date()) {
    await this.init();
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    const startAt = sql(start.toISOString());
    const endAt = sql(end.toISOString());
    const mode = "json_extract(data,'$.mode')";
    const sense = `CASE WHEN ${mode}='gender' THEN COALESCE(json_extract(data,'$.senseId'),'undefined') ELSE '' END`;
    // Classify today's distinct cards in SQLite without loading older review rows.
    const rows: { mode: Mode; id: string; fresh: number }[] = JSON.parse(
      (await sqlite(
        this.path,
        `WITH today AS (
          SELECT DISTINCT word_id, ${mode} AS mode, ${sense} AS sense FROM reviews
          WHERE at >= ${startAt} AND at < ${endAt} AND ${mode} IN (${modes.map(sql).join(",")})
        )
        SELECT mode, word_id || ':' || mode || CASE WHEN mode='gender' THEN ':' || sense ELSE '' END AS id,
          NOT EXISTS (
            SELECT 1 FROM reviews WHERE reviews.word_id=today.word_id AND at < ${startAt}
            AND ${mode}=today.mode AND ${sense}=today.sense
          ) AS fresh
        FROM today;`,
        true,
      )) || "[]",
    );
    const usage = new Map(
      modes.map((mode) => [mode, emptyDailyUsage(lib, mode)]),
    );
    for (const row of rows) {
      const counts = usage.get(row.mode)!;
      (row.fresh ? counts.newToday : counts.reviews).add(row.id);
    }
    return usage;
  }
  async save(
    next: Library,
    expected: number,
    expectedId: string,
    replace = false,
    baseline?: Library,
  ) {
    await this.init();
    if (replace)
      for (const word of next.words) {
        Reflect.deleteProperty(word, "collocations");
        Reflect.deleteProperty(word, "collocationEntries");
      }
    validateLibrary(next);
    next.revision = replace ? next.revision + 1 : expected + 1;
    const header = {
      version: 1,
      libraryId: next.libraryId,
      revision: next.revision,
      settings: next.settings,
    };
    const statements = [
      "BEGIN IMMEDIATE;",
      "CREATE TEMP TABLE revision_guard(ok INTEGER CHECK(ok=1));",
      `INSERT INTO revision_guard VALUES((SELECT CASE WHEN json_extract(value,'$.revision')=${expected} AND json_extract(value,'$.libraryId')=${sql(expectedId)} THEN 1 ELSE 0 END FROM meta WHERE key='header'));`,
    ];
    // Only update changed JSON rows. Snapshot-replace is used solely by explicit restore.
    if (replace)
      statements.push(
        "DELETE FROM reviews;DELETE FROM cards;DELETE FROM groups_data;DELETE FROM words;",
      );
    const originalWords = new Map(
      baseline?.words.map((w) => [w.id, JSON.stringify(w)]),
    );
    const originalGroups = new Map(
      baseline?.groups.map((g) => [g.id, JSON.stringify(g)]),
    );
    const originalCards = new Map(
      baseline?.cards.map((c) => [c.id, JSON.stringify(c)]),
    );
    const originalReviews = new Set(baseline?.reviews.map((r) => r.id));
    for (const w of next.words) {
      const serialized = JSON.stringify(w);
      if (!replace && originalWords.get(w.id) === serialized) continue;
      const data = sql(serialized);
      statements.push(
        `INSERT INTO words VALUES(${sql(w.id)},${sql(w.word)},${+w.archived},${+w.practice},${sql(w.familiarity)},${sql(w.updatedAt)},${data}) ON CONFLICT(id) DO UPDATE SET word=excluded.word,archived=excluded.archived,practice=excluded.practice,familiarity=excluded.familiarity,updated_at=excluded.updated_at,data=excluded.data WHERE words.data<>excluded.data;`,
      );
    }
    for (const g of next.groups)
      if (replace || originalGroups.get(g.id) !== JSON.stringify(g))
        statements.push(
          `INSERT INTO groups_data VALUES(${sql(g.id)},${sql(JSON.stringify(g))}) ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE groups_data.data<>excluded.data;`,
        );
    for (const c of next.cards)
      if (replace || originalCards.get(c.id) !== JSON.stringify(c))
        statements.push(
          `INSERT INTO cards VALUES(${sql(c.id)},${sql(c.wordId)},${sql(JSON.stringify(c))}) ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE cards.data<>excluded.data;`,
        );
    for (const r of next.reviews)
      if (replace || !originalReviews.has(r.id))
        statements.push(
          `INSERT OR IGNORE INTO reviews VALUES(${sql(r.id)},${sql(r.wordId)},${sql(r.at)},${sql(JSON.stringify(r))});`,
        );
    // Groups can be deleted; vocabulary is archived, not destructively removed.
    statements.push(
      next.groups.length
        ? `DELETE FROM groups_data WHERE id NOT IN (${next.groups.map((g) => sql(g.id)).join(",")});`
        : "DELETE FROM groups_data;",
    );
    statements.push(
      `UPDATE meta SET value=${sql(JSON.stringify(header))} WHERE key='header';COMMIT;`,
    );
    try {
      await sqlite(this.path, statements.join("\n"));
    } catch (e) {
      if (String(e).includes("CHECK constraint"))
        throw Error(
          "Library changed in another command. Refresh and try again; nothing was overwritten.",
        );
      throw e;
    }
  }
  async mutate<T>(change: (lib: Library) => T | Promise<T>): Promise<T> {
    const lib = await this.load();
    const rev = lib.revision,
      id = lib.libraryId;
    const baseline = structuredClone(lib);
    const result = await change(lib);
    await this.save(lib, rev, id, false, baseline);
    return result;
  }
  async reorderGroup(
    libraryId: string,
    groupId: string,
    before: string[],
    after: string[],
  ) {
    if (
      new Set(after).size !== after.length ||
      before.length !== after.length ||
      before.some((id) => !after.includes(id))
    )
      throw Error("Group order must preserve all members.");
    await this.init();
    const raw = await sqlite(
      this.path,
      `SELECT data FROM groups_data WHERE id=${sql(groupId)};`,
      true,
      "list",
    );
    if (!raw) throw Error("Group changed. Refresh and retry.");
    const group = JSON.parse(raw) as Library["groups"][number];
    const rows: { id: string; word: string }[] = JSON.parse(
      (await sqlite(
        this.path,
        `SELECT id,word FROM words WHERE id IN (SELECT value FROM json_each(${sql(JSON.stringify(before))}));`,
        true,
      )) || "[]",
    );
    const name = reorderedGroupName(
      group.name,
      before,
      after,
      new Map(rows.map((w) => [w.id, w.word])),
    );
    try {
      await sqlite(
        this.path,
        `BEGIN IMMEDIATE;
        UPDATE groups_data SET data=json_set(data,'$.wordIds',json(${sql(JSON.stringify(after))}),'$.name',${sql(name)},'$.updatedAt',${sql(now())})
        WHERE id=${sql(groupId)} AND data=${sql(raw)} AND json_extract(data,'$.wordIds')=json(${sql(JSON.stringify(before))})
        AND EXISTS(SELECT 1 FROM meta WHERE key='header' AND json_extract(value,'$.libraryId')=${sql(libraryId)});
        CREATE TEMP TABLE group_guard(ok INTEGER CHECK(ok=1)); INSERT INTO group_guard VALUES(changes());
        UPDATE meta SET value=json_set(value,'$.revision',json_extract(value,'$.revision')+1) WHERE key='header';
        COMMIT;`,
      );
    } catch (error) {
      if (String(error).includes("CHECK constraint"))
        throw Error("Group changed. Refresh and retry.");
      throw error;
    }
  }
  async mutateContent<T>(
    expectedLibraryId: string,
    change: (lib: Library) => T,
  ): Promise<T> {
    const lib = await this.load(false);
    if (lib.libraryId !== expectedLibraryId)
      throw Error("Library changed. Reopen AI preview.");
    const baseline = structuredClone(lib);
    const result = change(lib);
    await this.save(
      lib,
      baseline.revision,
      baseline.libraryId,
      false,
      baseline,
    );
    return result;
  }
  async updateSettings(
    expectedLibraryId: string,
    change: (lib: Library) => void,
  ) {
    const header =
      await this.getMeta<
        Pick<Library, "version" | "libraryId" | "revision" | "settings">
      >("header");
    if (!header || header.libraryId !== expectedLibraryId)
      throw Error("Library changed. Reopen settings.");
    // Settings validation requires no vocabulary, cards, or review history.
    const candidate: Library = {
      ...header,
      words: [],
      groups: [],
      cards: [],
      reviews: [],
    };
    change(candidate);
    validateLibrary(candidate);
    await sqlite(
      this.path,
      `BEGIN IMMEDIATE;
      CREATE TEMP TABLE settings_guard(ok INTEGER CHECK(ok=1));
      UPDATE meta SET value=json_set(value,'$.settings',json(${sql(JSON.stringify(candidate.settings ?? {}))}),'$.revision',json_extract(value,'$.revision')+1)
      WHERE key='header' AND json_extract(value,'$.libraryId')=${sql(header.libraryId)} AND json_extract(value,'$.revision')=${header.revision};
      INSERT INTO settings_guard VALUES(changes());
      COMMIT;`,
    );
  }
  async loadHeadwords() {
    await this.init();
    const rows = JSON.parse(
      (await sqlite(
        this.path,
        `
      SELECT NULL AS id, json_extract(value,'$.libraryId') AS word,
        json_extract(value,'$.revision') AS archived FROM meta WHERE key='header'
      UNION ALL SELECT id, word, archived FROM words;`,
        true,
      )) || "[]",
    ) as { id: string | null; word: string; archived: number }[];
    const [header, ...words] = rows;
    if (!header || header.id !== null) throw Error("Library is unavailable.");
    return {
      libraryId: header.word,
      revision: header.archived,
      words: words.map(({ id, word, archived }) => ({
        id: id!,
        word,
        archived: Boolean(archived),
      })),
    };
  }

  async loadDuplicateEntries(ids: readonly string[]) {
    await this.init();
    const rows = JSON.parse(
      (await sqlite(
        this.path,
        `
      SELECT value AS header, NULL AS data, 0 AS reviewed FROM meta WHERE key='header'
      UNION ALL
      SELECT NULL, w.data, EXISTS(SELECT 1 FROM reviews WHERE word_id=w.id)
      FROM json_each(${sql(JSON.stringify(ids))}) AS requested JOIN words w ON w.id=requested.value;`,
        true,
      )) || "[]",
    ) as { header: string | null; data: string | null; reviewed: number }[];
    const [header, ...entries] = rows;
    if (!header?.header) throw Error("Library is unavailable.");
    const { libraryId, revision } = JSON.parse(header.header) as Pick<
      Library,
      "libraryId" | "revision"
    >;
    return {
      libraryId,
      revision,
      entries: entries.map((row) => ({
        word: JSON.parse(row.data!) as Word,
        reviewed: Boolean(row.reviewed),
      })),
    };
  }

  async copySensesAndArchive(
    libraryId: string,
    revision: number,
    sourceId: string,
    targetId: string,
  ) {
    if (sourceId === targetId) throw Error("Choose a different destination.");
    const snapshot = await this.loadDuplicateEntries([sourceId, targetId]);
    const source = snapshot.entries.find(
      ({ word }) => word.id === sourceId,
    )?.word;
    const target = snapshot.entries.find(
      ({ word }) => word.id === targetId,
    )?.word;
    if (
      snapshot.libraryId !== libraryId ||
      snapshot.revision !== revision ||
      !source ||
      !target ||
      source.archived ||
      target.archived
    )
      throw Error("Entries changed. Reload and compare again.");
    const added = sensesToCopy(source, target);
    if (!added.length)
      throw Error(
        "No distinct senses to copy. Use Archive This Entry if intended.",
      );
    target.senses.push(...added.map((sense) => ({ ...sense, id: uid() })));
    const candidate = emptyLibrary();
    candidate.words = [target];
    validateLibrary(candidate);
    const at = sql(now());
    try {
      await sqlite(
        this.path,
        `BEGIN IMMEDIATE;
        CREATE TEMP TABLE copy_guard(ok INTEGER CHECK(ok=1));
        INSERT INTO copy_guard VALUES(EXISTS(SELECT 1 FROM meta WHERE key='header' AND json_extract(value,'$.libraryId')=${sql(libraryId)} AND json_extract(value,'$.revision')=${sql(String(revision))}+0));
        UPDATE words SET updated_at=${at}, data=json_set(data,'$.senses',json(${sql(JSON.stringify(target.senses))}),'$.updatedAt',${at}) WHERE id=${sql(targetId)} AND archived=0;
        INSERT INTO copy_guard VALUES(changes());
        UPDATE words SET archived=1, updated_at=${at}, data=json_set(data,'$.archived',json('true'),'$.updatedAt',${at}) WHERE id=${sql(sourceId)} AND archived=0;
        INSERT INTO copy_guard VALUES(changes());
        UPDATE meta SET value=json_set(value,'$.revision',json_extract(value,'$.revision')+1) WHERE key='header';
        COMMIT;`,
      );
    } catch (error) {
      if (String(error).includes("CHECK constraint"))
        throw Error("Entries changed. Reload and compare again.");
      throw error;
    }
  }

  async loadChoiceCandidatePage(
    libraryId: string,
    targetId: string,
    pos: string,
    english: boolean,
    page: number,
  ): Promise<(Pick<Word, "id" | "word" | "senses"> & { rank: number })[]> {
    await this.init();
    const gloss = english ? "$.en" : "$.zh";
    const limit = 24;
    const offset = Math.min(2, Math.max(0, Math.trunc(page))) * limit;
    const rows = JSON.parse(
      (await sqlite(
        this.path,
        `
      WITH linked AS (
        SELECT DISTINCT peer.value AS id FROM groups_data g, json_each(g.data,'$.wordIds') peer
        WHERE EXISTS (SELECT 1 FROM json_each(g.data,'$.wordIds') m WHERE m.value=${sql(targetId)})
      ), target AS (
        SELECT word, data FROM words WHERE id=${sql(targetId)}
      ), family AS (
        SELECT DISTINCT json_extract(f.value,'$.targetWordId') AS id
        FROM target, json_each(target.data,'$.familyLinks') f
      ), peers AS (
        SELECT DISTINCT peer.value AS id
        FROM meta h, json_each(h.value,'$.settings.collections') c, json_each(c.value,'$.wordIds') peer
        WHERE h.key='header'
          AND EXISTS (SELECT 1 FROM json_each(c.value,'$.wordIds') m WHERE m.value=${sql(targetId)})
      )
      SELECT w.id, w.word, w.data ->> '$.entryType' AS entryType, json_extract(w.data,'$.senses') AS senses,
        CASE WHEN linked.id IS NOT NULL THEN 0 WHEN family.id IS NOT NULL THEN 1
          WHEN abs(length(w.word)-length(target.word))*5 < max(length(w.word),length(target.word))*2
            AND (substr(w.word,1,2)=substr(target.word,1,2) COLLATE NOCASE
              OR substr(w.word,-2)=substr(target.word,-2) COLLATE NOCASE) THEN 2
          WHEN peers.id IS NOT NULL THEN 3 ELSE 4 END AS rank
      FROM words w CROSS JOIN target
      LEFT JOIN linked ON linked.id=w.id LEFT JOIN family ON family.id=w.id LEFT JOIN peers ON peers.id=w.id
      WHERE w.archived=0 AND w.practice=1 AND w.id<>${sql(targetId)}
        AND coalesce(w.data ->> '$.entryType','word')=coalesce(target.data ->> '$.entryType','word')
        AND length(json_extract(w.data,'$.senses'))<=12000
        AND EXISTS (SELECT 1 FROM meta WHERE key='header' AND json_extract(value,'$.libraryId')=${sql(libraryId)})
        AND (target.data ->> '$.entryType' IS 'expression' OR (SELECT json_extract(s.value,'$.pos') FROM json_each(w.data,'$.senses') s
          WHERE trim(json_extract(s.value,'${gloss}'))<>'' ORDER BY s.key LIMIT 1)=${sql(pos)})
      ORDER BY rank, w.id LIMIT ${limit} OFFSET ${offset};`,
        true,
      )) || "[]",
    ) as { id: string; word: string; senses: string; rank: number }[];
    return rows.map(({ senses, ...row }) => ({
      ...row,
      senses: JSON.parse(senses),
    }));
  }

  async loadChoiceReferences(
    libraryId: string,
    by: "id" | "word",
    values: readonly string[],
  ) {
    if (values.length > 5) throw Error("Too many choice references.");
    if (!values.length) return [];
    await this.init();
    const rows = JSON.parse(
      (await sqlite(
        this.path,
        `
      SELECT w.id, w.word, w.data ->> '$.entryType' AS entryType, CASE WHEN length(json_extract(w.data,'$.senses'))<=12000
        THEN json_extract(w.data,'$.senses') ELSE '' END AS senses,
        w.archived, w.practice
      FROM words w WHERE w.${by} IN (${values.map(sql).join(",")})
        AND EXISTS (SELECT 1 FROM meta WHERE key='header' AND json_extract(value,'$.libraryId')=${sql(libraryId)})
      LIMIT 6;`,
        true,
      )) || "[]",
    ) as {
      id: string;
      word: string;
      senses: string;
      archived: number;
      practice: number;
    }[];
    if (rows.length > 5 || rows.some(({ senses }) => !senses)) return [];
    return rows.map(({ senses, ...row }) => ({
      ...row,
      senses: JSON.parse(senses) as Word["senses"],
    }));
  }

  async recordExpressionView(wordId: string) {
    await this.init();
    await sqlite(
      this.path,
      `INSERT INTO expression_views(word_id,viewed_at,view_count)
    SELECT id,${sql(now())},1 FROM words WHERE id=${sql(wordId)} AND archived=0 AND data ->> '$.entryType'='expression'
      ON CONFLICT(word_id) DO UPDATE SET
        viewed_at=max(expression_views.viewed_at, excluded.viewed_at),
        view_count=expression_views.view_count+1;`,
    );
  }

  async loadExpressionPage(
    query: string,
    page: number,
    sort: CollocationSort = "recent",
    signal?: AbortSignal,
  ) {
    await this.init();
    const search = query.trim().slice(0, 512);
    const offset = page * COLLOCATION_PAGE_SIZE;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(page))
      throw Error("Invalid expression page.");

    // SQLite's built-in case folding is ASCII-only. Match French variants
    // with GLOB classes, escaping all metacharacters from user input.
    const variants = ["aàâä", "cç", "eéèêë", "iîï", "oôö", "uùûü", "yÿ", "'’‘"];
    const needle = sql(
      `*${Array.from(search.normalize("NFC").toLowerCase(), (char) => {
        if ("*?[".includes(char)) return `[${char}]`;
        const group = variants.find((set) => set.includes(char)) ?? char;
        const chars = new Set(group + group.toUpperCase());
        return chars.size > 1 ? `[${[...chars].join("")}]` : char;
      }).join("")}*`,
    );
    const condition = search
      ? `(w.word GLOB ${needle} OR (w.data ->> '$.relatedHeadword') GLOB ${needle}
       OR EXISTS(SELECT 1 FROM json_each(w.data,'$.senses') s WHERE (s.value ->> '$.zh') GLOB ${needle} OR (s.value ->> '$.en') GLOB ${needle}))`
      : "1";
    const active = `w.archived=0 AND w.data ->> '$.entryType'='expression'`;
    const order =
      sort === "alphabetical"
        ? ""
        : (sort === "frequent" ? "v.view_count DESC," : "") +
          "v.viewed_at DESC,";
    const raw = await sqlite(
      this.path,
      `SELECT (SELECT count(*) FROM words w WHERE ${active}) AS total,
 (SELECT count(*) FROM words w WHERE ${active} AND ${condition}) AS matches,
 (SELECT json_group_array(json(row)) FROM (SELECT json_object(
 'id',w.id,'pattern',w.word,'word',coalesce(w.data ->> '$.relatedHeadword',''),
 'zh',w.data ->> '$.senses[0].zh','en',w.data ->> '$.senses[0].en',
 'french',coalesce(w.data ->> '$.examples[0].french',''),'translation',coalesce(w.data ->> '$.examples[0].translation','')
 ) AS row FROM words w LEFT JOIN expression_views v ON v.word_id=w.id WHERE ${active} AND ${condition}
 ORDER BY ${order} w.word COLLATE NOCASE,w.id LIMIT ${COLLOCATION_PAGE_SIZE} OFFSET ${offset})) AS rows`,
      true,
      "json",
      { signal, maxBytes: 2 * 1024 * 1024 },
    );
    const [result] = JSON.parse(raw);
    return {
      query,
      page,
      sort,
      total: result.total as number,
      matches: result.matches as number,
      rows: JSON.parse(result.rows) as CollocationRow[],
    };
  }
  async libraryStamp() {
    await this.init();
    const [stamp] = JSON.parse(
      await sqlite(
        this.path,
        "SELECT value ->> '$.libraryId' AS libraryId,value ->> '$.revision' AS revision FROM meta WHERE key='header'",
        true,
      ),
    );
    if (!stamp?.libraryId || !Number.isSafeInteger(stamp.revision))
      throw Error("Library unavailable.");
    return stamp as { libraryId: string; revision: number };
  }
  async vocabularyCollectionOptions(libraryId: string, signal?: AbortSignal) {
    await this.init();
    const raw = await sqlite(
      this.path,
      `
      SELECT c.value ->> '$.id' AS id, c.value ->> '$.name' AS name
      FROM meta m, json_each(m.value, '$.settings.collections') c
      WHERE m.key='header' AND (m.value ->> '$.libraryId')=${sql(libraryId)}
      ORDER BY c.key;`,
      true,
      "json",
      { signal, maxBytes: 512_000 },
    );
    return JSON.parse(raw || "[]") as { id: string; name: string }[];
  }

  async insertWordContent(
    input: Word | Word[],
    libraryId: string,
    revision: number,
    collectionIds: readonly string[] = [],
  ) {
    await this.init();
    const candidate = emptyLibrary();
    const words = Array.isArray(input) ? input : [input];
    if (!words.length || words.length > 8)
      throw Error("Invalid entry selection.");
    candidate.words = words;
    validateLibrary(candidate);
    try {
      await sqlite(
        this.path,
        `BEGIN IMMEDIATE;
        CREATE TEMP TABLE insert_guard(ok INTEGER CHECK(ok=1));
        INSERT INTO insert_guard VALUES(EXISTS(
          SELECT 1 FROM meta WHERE key='header'
          AND json_extract(value,'$.libraryId')=${sql(libraryId)}
          AND json_extract(value,'$.revision')=${sql(String(revision))}+0
        ));
        ${words.map((word) => `INSERT INTO words VALUES(${sql(word.id)},${sql(word.word)},${+word.archived},${+word.practice},${sql(word.familiarity)},${sql(word.updatedAt)},${sql(JSON.stringify(word))});`).join("\n")}
        ${addCollectionMemberships(words, collectionIds)}
        UPDATE meta SET value=json_set(value,'$.revision',json_extract(value,'$.revision')+1) WHERE key='header';
        COMMIT;`,
      );
    } catch (error) {
      if (String(error).includes("collection_exists"))
        throw Error(
          "A selected vocabulary collection no longer exists. Reopen the review.",
        );
      if (String(error).includes("CHECK constraint"))
        throw Error(
          "Library changed. Refresh the reading results and try again.",
        );
      throw error;
    }
  }

  async loadWordContent(id: string, maxBytes?: number): Promise<Library> {
    await this.init();
    const rows = JSON.parse(
      (await sqlite(
        this.path,
        `SELECT value AS header, (SELECT data FROM words WHERE id=${sql(id)}) AS word FROM meta WHERE key='header';`,
        true,
        "json",
        { maxBytes },
      )) || "[]",
    ) as { header: string; word?: string | null }[];
    const row = rows[0];
    if (!row?.word) throw Error("Word no longer exists.");
    return {
      ...JSON.parse(row.header),
      words: [JSON.parse(row.word)],
      groups: [],
      cards: [],
      reviews: [],
    };
  }
  async updateWord(
    id: string,
    edit: (w: Word) => void | Promise<void>,
    libraryId?: string,
    expectedRevision?: number,
    maxBytes?: number,
    collectionIds: readonly string[] = [],
  ) {
    await this.init();
    const rows = JSON.parse(
      (await sqlite(
        this.path,
        `SELECT data FROM words WHERE id=${sql(id)};`,
        true,
        "json",
        { maxBytes },
      )) || "[]",
    );
    if (!rows.length) throw Error("Word no longer exists.");
    const before = rows[0].data as string;
    const word: Word = JSON.parse(before);
    await edit(word);
    word.updatedAt = now();
    const candidate = emptyLibrary();
    candidate.words = [word];
    validateLibrary(candidate);
    const data = sql(JSON.stringify(word));
    try {
      await sqlite(
        this.path,
        `BEGIN IMMEDIATE;
      UPDATE words SET word=${sql(word.word)},archived=${+word.archived},practice=${+word.practice},familiarity=${sql(word.familiarity)},updated_at=${sql(word.updatedAt)},data=CASE WHEN json_extract(data,'$.lastViewedAt') IS NULL THEN ${data} ELSE json_set(${data},'$.lastViewedAt',json_extract(data,'$.lastViewedAt')) END WHERE id=${sql(id)} AND json_remove(data,'$.lastViewedAt')=json_remove(${sql(before)},'$.lastViewedAt')
      ${libraryId === undefined ? "" : `AND EXISTS(SELECT 1 FROM meta WHERE key='header' AND json_extract(value,'$.libraryId')=${sql(libraryId)})`}
      ${expectedRevision === undefined ? "" : `AND EXISTS(SELECT 1 FROM meta WHERE key='header' AND json_extract(value,'$.revision')=${sql(String(expectedRevision))} + 0)`};
      CREATE TEMP TABLE edit_guard(ok INTEGER CHECK(ok=1));INSERT INTO edit_guard VALUES(changes());
      ${addCollectionMemberships([word], collectionIds)}
      UPDATE meta SET value=json_set(value,'$.revision',json_extract(value,'$.revision')+1) WHERE key='header';COMMIT;`,
      );
    } catch (e) {
      if (String(e).includes("collection_exists"))
        throw Error(
          "A selected vocabulary collection no longer exists. Reopen the review.",
        );
      if (String(e).includes("CHECK constraint"))
        throw Error("Word changed in another command. Refresh and retry.");
      throw e;
    }
  }
  async savePracticeAnswer(
    libraryId: string,
    question: Question,
    options: {
      rating: Grade;
      answer: string;
      correct: boolean;
      extraPractice?: boolean;
      expectedReps?: number;
      updateMeaningFamiliarity?: boolean;
    },
  ): Promise<Word> {
    await this.init();
    const wordId = sql(question.word.id);
    const cardId = sql(question.id);
    const snapshot = JSON.parse(
      (await sqlite(
        this.path,
        `SELECT value AS header,
          (SELECT data FROM words WHERE id=${wordId}) AS word,
          (SELECT data FROM cards WHERE id=${cardId}) AS card
        FROM meta WHERE key='header';`,
        true,
      )) || "[]",
    )[0];
    const lib: Library = {
      ...JSON.parse(snapshot.header),
      words: snapshot.word ? [JSON.parse(snapshot.word)] : [],
      groups: [],
      cards: snapshot.card ? [JSON.parse(snapshot.card)] : [],
      reviews: [],
    };
    if (lib.libraryId !== libraryId)
      throw Error("Library changed. Reopen practice.");
    const mode = question.mode;
    if (
      mode === "meaning" &&
      options.expectedReps !== undefined &&
      Number(lib.cards[0]?.card.reps ?? 0) !== options.expectedReps
    )
      throw Error(
        "This card was rated in another session. Resume practice to refresh the queue.",
      );
    if (!options.extraPractice && mode !== "copy") {
      const usage = (await this.practiceDailyUsage(lib, [mode])).get(mode)!;
      if (!limitDailyQueue(lib, mode, [question], undefined, usage).length)
        throw Error(
          "Daily limit reached. Progress is preserved. Continue tomorrow, increase Daily Limits, or start All Included Words (Extra Practice).",
        );
    }
    const word = recordAnswer(
      lib,
      question,
      options.rating,
      options.answer,
      options.correct,
      options.updateMeaningFamiliarity,
    );
    const [review] = lib.reviews;
    const [card] = mode === "copy" ? [] : lib.cards;
    try {
      await sqlite(
        this.path,
        `BEGIN IMMEDIATE;
        CREATE TEMP TABLE answer_guard(ok INTEGER CHECK(ok=1));
        UPDATE meta SET value=json_set(value,'$.revision',json_extract(value,'$.revision')+1)
        WHERE key='header' AND json_extract(value,'$.libraryId')=${sql(libraryId)} AND json_extract(value,'$.revision')=${lib.revision};
        INSERT INTO answer_guard VALUES(changes());
        UPDATE words SET updated_at=${sql(word.updatedAt)},familiarity=${sql(word.familiarity)},data=${sql(JSON.stringify(word))}
        WHERE id=${wordId};
        ${card ? `INSERT INTO cards VALUES(${cardId},${wordId},${sql(JSON.stringify(card))}) ON CONFLICT(id) DO UPDATE SET data=excluded.data;` : ""}
        INSERT INTO reviews VALUES(${sql(review.id)},${wordId},${sql(review.at)},${sql(JSON.stringify(review))});
        COMMIT;`,
      );
    } catch (error) {
      if (String(error).includes("CHECK constraint"))
        throw Error(
          "Library changed in another command. Refresh and try again; nothing was overwritten.",
        );
      throw error;
    }
    return word;
  }
  async getPracticeCard(
    id: string,
  ): Promise<Library["cards"][number] | undefined> {
    await this.init();
    const raw = await sqlite(
      this.path,
      `SELECT data FROM cards WHERE id=${sql(id)};`,
      true,
      "list",
    );
    return raw ? JSON.parse(raw) : undefined;
  }
  async addPracticeTime(mode: Mode, days: ReadonlyMap<string, number>) {
    if (!days.size) return;
    await this.init();
    const values = [...days].map(
      ([day, ms]) => `(${sql(mode)},${sql(day)},${sql(String(ms))})`,
    );
    await sqlite(
      this.path,
      `INSERT INTO practice_time(mode,day,elapsed_ms) VALUES ${values.join(",")}
      ON CONFLICT(mode,day) DO UPDATE SET elapsed_ms=practice_time.elapsed_ms+excluded.elapsed_ms;`,
    );
  }

  async practiceTimeTotals(
    date = new Date(),
  ): Promise<Partial<Record<Mode, PracticeTime>>> {
    await this.init();
    const raw = await sqlite(
      this.path,
      `SELECT mode, SUM(CASE WHEN day=${sql(localDay(date))} THEN elapsed_ms ELSE 0 END) AS todayMs,
         SUM(elapsed_ms) AS totalMs FROM practice_time GROUP BY mode;`,
      true,
    );
    const rows: (PracticeTime & { mode: Mode })[] = JSON.parse(raw || "[]");
    return Object.fromEntries(
      rows.map(({ mode, todayMs, totalMs }) => [mode, { todayMs, totalMs }]),
    );
  }

  async pendingPracticeChoices(
    libraryId: string,
  ): Promise<{ questions: number; words: number }> {
    await this.init();
    const raw = await sqlite(
      this.path,
      `WITH pending AS (
        SELECT json_extract(task.value, '$.wordId') AS word_id,
          CASE WHEN json_type(task.value, '$.others')='array' THEN 1
            ELSE json_extract(task.value, '$.remaining') END AS remaining
        FROM meta, json_each(meta.value, '$.tasks') AS task
        WHERE meta.key='meaning-reinforcement' AND json_extract(meta.value,'$.libraryId')=${sql(libraryId)}
      )
      SELECT COALESCE(SUM(remaining), 0) AS questions, COUNT(DISTINCT word_id) AS words
      FROM pending WHERE remaining > 0;`,
      true,
    );
    return JSON.parse(raw)[0];
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    await this.init();
    // Metadata is already JSON. Avoid re-encoding a large JSON string in CLI JSON mode.
    const raw = await sqlite(
      this.path,
      `SELECT value FROM meta WHERE key=${sql(key)};`,
      true,
      "list",
    );
    return raw ? JSON.parse(raw) : undefined;
  }
  async setMeta(key: string, value: unknown) {
    await this.init();
    await sqlite(
      this.path,
      `INSERT INTO meta VALUES(${sql(key)},${sql(JSON.stringify(value))}) ON CONFLICT(key) DO UPDATE SET value=excluded.value;`,
    );
  }
  async setMetas(values: Record<string, unknown>) {
    await this.init();
    await sqlite(
      this.path,
      `BEGIN IMMEDIATE;\n${Object.entries(values)
        .map(
          ([key, value]) =>
            `INSERT INTO meta VALUES(${sql(key)},${sql(JSON.stringify(value))}) ON CONFLICT(key) DO UPDATE SET value=excluded.value;`,
        )
        .join("\n")}\nCOMMIT;`,
    );
  }
  async touchWord(id: string) {
    await this.init();
    const at = now();
    // A view is activity, not an edit: don't invalidate an open word editor.
    await sqlite(
      this.path,
      `BEGIN IMMEDIATE; UPDATE words SET data=json_set(data,'$.lastViewedAt',${sql(at)}) WHERE id=${sql(id)}; UPDATE meta SET value=json_set(value,'$.revision',json_extract(value,'$.revision')+1) WHERE key='header' AND changes()>0; COMMIT;`,
    );
  }
  async exportSQLite(path: string) {
    await this.init();
    await sqlite(this.path, `VACUUM INTO ${sql(path)};`);
    await chmod(path, 0o600);
    // Backup status belongs to this computer, not to the portable library.
    await sqlite(
      path,
      "DELETE FROM meta WHERE key <> 'header'; DROP TABLE IF EXISTS expression_views; DROP TABLE IF EXISTS collocation_word_views; DROP TABLE IF EXISTS practice_time; PRAGMA journal_mode=DELETE; VACUUM;",
    );
    return path;
  }
  async resetLibrary(expected?: { revision: number; libraryId: string }) {
    await this.backupLocal("before-reset");
    await this.init();
    await sqlite(
      this.path,
      `BEGIN IMMEDIATE;
      ${expected ? `CREATE TEMP TABLE reset_guard(ok INTEGER CHECK(ok=1)); INSERT INTO reset_guard VALUES((SELECT CASE WHEN json_extract(value,'$.revision')=${expected.revision} AND json_extract(value,'$.libraryId')=${sql(expected.libraryId)} THEN 1 ELSE 0 END FROM meta WHERE key='header'));` : ""}
      DELETE FROM reviews; DELETE FROM cards; DELETE FROM groups_data; DELETE FROM words;
      UPDATE meta SET value=json_set(value,'$.revision',json_extract(value,'$.revision')+1,'$.settings',json('{}')) WHERE key='header';
      COMMIT;`,
    );
  }
  async removeLegacyCollocations(
    libraryId: string,
    revision: number,
    expected: number,
  ) {
    await this.init();
    const snapshot = join(
      this.root,
      "backups",
      `before-expressions-${uid()}.sqlite`,
    );
    await mkdir(join(this.root, "backups"), { recursive: true, mode: 0o700 });
    await sqlite(this.path, `VACUUM INTO ${sql(snapshot)};`);
    await chmod(snapshot, 0o600);
    if (
      JSON.parse(await sqlite(snapshot, "PRAGMA quick_check;", true))[0]
        ?.quick_check !== "ok"
    )
      throw Error("Safety snapshot failed verification.");
    // A snapshot is usable only for the exact library revision reviewed by the caller.
    const guard = `(SELECT count(*) FROM meta WHERE key='header' AND value ->> '$.libraryId'=${sql(libraryId)} AND value ->> '$.revision'=${Number(revision)})=1
      AND (SELECT coalesce(sum(json_array_length(data,'$.collocationEntries')),0) FROM words)=${Number(expected)}
      AND NOT EXISTS(SELECT 1 FROM words WHERE length(trim(coalesce(data ->> '$.collocations','')))>0 OR json_type(data,'$.collocationEntries') NOT IN ('array','null'))`;
    if (
      JSON.parse(await sqlite(snapshot, `SELECT (${guard}) AS ok`, true))[0]
        ?.ok !== 1
    )
      throw Error("Unexpected legacy records or revision.");
    const at = sql(now());
    await sqlite(
      this.path,
      `BEGIN IMMEDIATE;
      CREATE TEMP TABLE cleanup_guard(ok INTEGER NOT NULL CHECK(ok=1));
      INSERT INTO cleanup_guard VALUES(${guard});
      UPDATE words SET data=json_set(json_remove(data,'$.collocationEntries','$.collocations'),'$.updatedAt',${at}),updated_at=${at}
        WHERE json_type(data,'$.collocationEntries') IS NOT NULL OR json_type(data,'$.collocations') IS NOT NULL;
      UPDATE meta SET value=json_set(value,'$.revision',json_extract(value,'$.revision')+1) WHERE key='header';
      DROP TABLE IF EXISTS collocation_word_views;
      COMMIT;`,
    );
    return snapshot;
  }
  async backupLocal(label = "manual") {
    const lib = await this.load();
    const dir = join(this.root, "backups");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(
      dir,
      `${new Date().toISOString().replace(/[:.]/g, "-")}-${label}.json`,
    );
    await writeFile(path, JSON.stringify(lib), { mode: 0o600 });
    return path;
  }
  async restoreFile(path: string) {
    const lib = JSON.parse(await readFile(path, "utf8"));
    validateLibrary(lib);
    await this.backupLocal("before-restore");
    const current = await this.load();
    await this.save(lib, current.revision, current.libraryId, true);
    return lib;
  }
}
