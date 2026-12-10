import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { sql, sqlite } from "../core/sqlite";

import { outline, parseDocument, type GrammarDocument } from "./document";

export type Category = {
  id: string;
  name: string;
  parent: string | null;
  entryCount?: number;
};
export type Entry = {
  id: string;
  title: string;
  aliases: string;
  categories: string[];
};
export type NoteContent = {
  document: GrammarDocument;
  image: string;
  source: string;
  tags: string[];
};
export type GrammarNote = Entry & NoteContent & { updatedAt?: string };
type NoteWrite = NoteContent & {
  sourceHash?: string;
  sourceImageFile?: string;
};
export type Hit = {
  id: string;
  title: string;
  tags: string[];
  snippet: string | null;
  hasImage?: number;
};
export type SourceMatch = Pick<Hit, "id" | "title" | "tags">;
export const PAGE = 24;

export function searchKey(text: string) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[’‘]/g, "'")
    .replace(/[\s.…]+/gu, " ")
    .trim()
    .toLowerCase();
}

function field(value: string, max: number, required = false) {
  const text = value.trim();
  if (text.length > max || (required && !text) || text.includes("\0"))
    throw Error(`Enter ${required ? "1–" : "up to "}${max} characters.`);
  return text;
}

const siblings = {
  category: { parent: "parent", fallback: "n.name,n.id" },
  entry: { parent: "", fallback: "n.title,n.id" },
} as const;
export type GrammarOrderKind = keyof typeof siblings;

function joinOrder(kind: GrammarOrderKind) {
  return `LEFT JOIN grammar_order o ON o.kind='${kind}' AND o.id=n.id`;
}

function siblingOrder(kind: GrammarOrderKind) {
  return `o.position IS NULL,o.position,${siblings[kind].fallback}`;
}

const tagSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function serializeTags(values: string[]) {
  const tags = values.map((value) => value.trim()).filter(Boolean);
  if (tags.length > 3) throw Error("Use up to three note tags.");
  for (const tag of tags) {
    if (
      tag.length > 250 ||
      /[\r\n\0]/.test(tag) ||
      [...tagSegmenter.segment(tag)].length > 10
    )
      throw Error(
        "Each note tag must be a single line of up to 10 characters.",
      );
  }
  return JSON.stringify([...new Set(tags)]);
}

function readTags<T extends { tags: string | null }>(row: T) {
  return { ...row, tags: JSON.parse(row.tags ?? "[]") as string[] };
}

const schema = `
CREATE TABLE IF NOT EXISTS category(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, parent TEXT REFERENCES category(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS category_name ON category(ifnull(parent,''),name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS entry(
 id TEXT PRIMARY KEY, title TEXT NOT NULL, aliases TEXT NOT NULL,
 key TEXT NOT NULL,
 document TEXT NOT NULL CHECK(json_valid(document)),
 image TEXT NOT NULL, source TEXT NOT NULL, search_text TEXT NOT NULL, search_key TEXT NOT NULL,
 tags TEXT NOT NULL CHECK(json_valid(tags) AND json_type(tags)='array' AND json_array_length(tags)<=3)
);
CREATE TABLE IF NOT EXISTS entry_updated(
 entry TEXT PRIMARY KEY REFERENCES entry(id) ON DELETE CASCADE, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS grammar_order(
 kind TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL,
 PRIMARY KEY(kind,id)
);
CREATE TRIGGER IF NOT EXISTS category_order_on_move AFTER UPDATE OF parent ON category
 WHEN OLD.parent IS NOT NEW.parent BEGIN
  DELETE FROM grammar_order WHERE kind='category' AND id=NEW.id;
 END;
CREATE TABLE IF NOT EXISTS entry_category(
 entry TEXT NOT NULL REFERENCES entry(id) ON DELETE CASCADE,
 category TEXT NOT NULL REFERENCES category(id), position INTEGER,
 PRIMARY KEY(entry,category)
);
CREATE INDEX IF NOT EXISTS entry_category_scope ON entry_category(category,position);
CREATE TRIGGER IF NOT EXISTS entry_category_limit BEFORE INSERT ON entry_category
 WHEN NOT EXISTS(SELECT 1 FROM entry_category WHERE entry=NEW.entry AND category=NEW.category)
 AND (SELECT count(*) FROM entry_category WHERE entry=NEW.entry)>=5 BEGIN
  SELECT raise(ABORT,'Choose up to five categories.');
 END;
CREATE TABLE IF NOT EXISTS grammar_image_import(
 entry TEXT NOT NULL REFERENCES entry(id) ON DELETE CASCADE,
 hash TEXT NOT NULL, image TEXT NOT NULL,
 PRIMARY KEY(entry,hash)
);
CREATE INDEX IF NOT EXISTS grammar_image_hash ON grammar_image_import(hash);
CREATE TABLE IF NOT EXISTS related(
 a TEXT NOT NULL REFERENCES entry(id), b TEXT NOT NULL REFERENCES entry(id),
 PRIMARY KEY(a,b), CHECK(a<b)
);
CREATE TABLE IF NOT EXISTS reading_link(
 key TEXT PRIMARY KEY, entry TEXT NOT NULL REFERENCES entry(id)
);
`;

const migrate = `
CREATE TEMP TABLE migration_guard(ok INTEGER CHECK(ok=1));
INSERT INTO migration_guard SELECT NOT EXISTS (
 SELECT 1 FROM entry e WHERE (SELECT count(*) FROM section s WHERE s.entry=e.id)<>1
);
CREATE TABLE IF NOT EXISTS grammar_section_tags(section TEXT PRIMARY KEY, tags TEXT);
CREATE TABLE IF NOT EXISTS grammar_image_import(section TEXT, hash TEXT, image TEXT);
ALTER TABLE entry ADD COLUMN document TEXT NOT NULL DEFAULT '{"version":1,"blocks":[]}' CHECK(json_valid(document));
ALTER TABLE entry ADD COLUMN image TEXT NOT NULL DEFAULT '';
ALTER TABLE entry ADD COLUMN source TEXT NOT NULL DEFAULT '';
ALTER TABLE entry ADD COLUMN search_text TEXT NOT NULL DEFAULT '';
ALTER TABLE entry ADD COLUMN search_key TEXT NOT NULL DEFAULT '';
ALTER TABLE entry ADD COLUMN tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags) AND json_type(tags)='array' AND json_array_length(tags)<=3);
UPDATE entry AS e SET document=s.document,image=s.image,source=s.source,
 search_text=s.search_text,search_key=s.search_key,tags=coalesce(t.tags,'[]')
 FROM section s LEFT JOIN grammar_section_tags t ON t.section=s.id WHERE s.entry=e.id;
ALTER TABLE grammar_image_import RENAME TO legacy_image_import;
CREATE TABLE grammar_image_import(entry TEXT NOT NULL REFERENCES entry(id) ON DELETE CASCADE,
 hash TEXT NOT NULL,image TEXT NOT NULL,PRIMARY KEY(entry,hash));
INSERT INTO grammar_image_import SELECT s.entry,i.hash,i.image FROM legacy_image_import i JOIN section s ON s.id=i.section;
DROP TABLE legacy_image_import;
ALTER TABLE reading_link RENAME TO legacy_reading_link;
CREATE TABLE reading_link(key TEXT PRIMARY KEY,entry TEXT NOT NULL REFERENCES entry(id));
INSERT INTO reading_link SELECT key,entry FROM legacy_reading_link;
DROP TABLE legacy_reading_link;
DROP TABLE IF EXISTS grammar_image_note;
DROP TABLE grammar_section_tags;
DROP TABLE section;
DELETE FROM grammar_order WHERE kind='section';
`;

const migrateCategories = `
INSERT INTO entry_category(entry,category,position)
 SELECT e.id,e.category,o.position FROM entry e
 LEFT JOIN grammar_order o ON o.kind='entry' AND o.id=e.id WHERE e.category IS NOT NULL;
DELETE FROM grammar_order WHERE kind='entry' AND id IN (SELECT entry FROM entry_category);
DROP TRIGGER IF EXISTS entry_order_on_move;
ALTER TABLE entry DROP COLUMN category;
`;

export const MAX_NOTE_CATEGORIES = 5;
const memberships = (alias: string) =>
  `(SELECT json_group_array(category) FROM (SELECT category FROM entry_category WHERE entry=${alias}.id ORDER BY category))`;
const inScope = (alias: string, scope: string | null | undefined) =>
  scope === undefined
    ? "1"
    : `${scope === null ? "NOT " : ""}EXISTS(SELECT 1 FROM entry_category WHERE entry=${alias}.id${scope === null ? "" : " AND category=" + sql(scope)})`;

function updateMemberships(id: string, categories: string[]) {
  const values = [...new Set(categories)].map(sql);
  if (values.length > MAX_NOTE_CATEGORIES)
    throw Error("Choose up to five categories.");
  const key = sql(id);
  return `DELETE FROM entry_category WHERE entry=${key} ${values.length ? "AND category NOT IN (" + values.join(",") + ")" : ""};
  ${values.map((c) => `INSERT INTO entry_category(entry,category) VALUES(${key},${c}) ON CONFLICT DO NOTHING;`).join("\n")}
  ${values.length ? `DELETE FROM grammar_order WHERE kind='entry' AND id=${key};` : ""}`;
}

export class GrammarStore {
  readonly path: string;
  private ready?: Promise<void>;
  constructor(readonly directory: string) {
    this.path = join(directory, "grammar.sqlite");
  }
  private async run(query: string, signal?: AbortSignal) {
    this.ready ??= (async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const legacy = await sqlite(
        this.path,
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='section';",
      );
      const oldCategory = await sqlite(
        this.path,
        "SELECT 1 FROM pragma_table_info('entry') WHERE name='category';",
      );
      try {
        await sqlite(
          this.path,
          `PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE; ${legacy.trim() ? migrate : ""} ${schema} ${oldCategory.trim() ? migrateCategories : ""} COMMIT;`,
        );
      } catch (error) {
        if (
          legacy.trim() &&
          (error as Error).message.includes("CHECK constraint failed: ok=1")
        )
          throw Error(
            "Grammar migration requires exactly one section per entry. The library was not changed.",
          );
        throw error;
      }
    })().catch((error) => {
      this.ready = undefined;
      throw error;
    });
    await this.ready;
    return sqlite(
      this.path,
      `PRAGMA foreign_keys=ON; ${query}`,
      false,
      "json",
      { signal, maxBytes: 192 * 1024 },
    );
  }
  async exportBackup(path: string) {
    await this.run(`VACUUM INTO ${sql(path)};`);
  }
  async requireEmptyForRestore() {
    const [row] = await this.rows<{ occupied: number }>(
      "SELECT EXISTS(SELECT 1 FROM entry) OR EXISTS(SELECT 1 FROM category) AS occupied;",
    );
    if (row.occupied)
      throw Error("Restore requires an empty local grammar library.");
  }
  async restoreBackup(path: string) {
    const timestamps = await sqlite(
      path,
      "SELECT 1 FROM sqlite_master WHERE name='entry_updated' AND type='table';",
      true,
    );
    const oldCategory = await sqlite(
      path,
      "SELECT 1 FROM pragma_table_info('entry') WHERE name='category';",
      true,
    );
    try {
      await this.run(`
      PRAGMA trusted_schema=OFF;
      ATTACH DATABASE ${sql(path)} AS backup;
      BEGIN IMMEDIATE;
      CREATE TEMP TABLE restore_guard(empty_library INTEGER CHECK(empty_library=1));
      INSERT INTO restore_guard SELECT NOT EXISTS(SELECT 1 FROM main.entry) AND NOT EXISTS(SELECT 1 FROM main.category);
      INSERT INTO main.category(id,name,parent) SELECT id,name,parent FROM backup.category;
      INSERT INTO main.entry(id,title,aliases,key,document,image,source,search_text,search_key,tags)
        SELECT id,title,aliases,key,document,image,source,search_text,search_key,tags FROM backup.entry;
      ${timestamps.trim() ? "INSERT INTO main.entry_updated(entry,at) SELECT entry,at FROM backup.entry_updated;" : ""}
      INSERT INTO main.grammar_order(kind,id,position) SELECT kind,id,position FROM backup.grammar_order;
      ${
        oldCategory.trim()
          ? `
        INSERT INTO main.entry_category(entry,category,position)
        SELECT e.id,e.category,o.position FROM backup.entry e LEFT JOIN backup.grammar_order o ON o.kind='entry' AND o.id=e.id WHERE e.category IS NOT NULL;
        DELETE FROM main.grammar_order WHERE kind='entry' AND id IN (SELECT entry FROM main.entry_category);
      `
          : "INSERT INTO main.entry_category(entry,category,position) SELECT entry,category,position FROM backup.entry_category;"
      }
      INSERT INTO main.grammar_image_import(entry,hash,image) SELECT entry,hash,image FROM backup.grammar_image_import;
      INSERT INTO main.related(a,b) SELECT a,b FROM backup.related;
      INSERT INTO main.reading_link(key,entry) SELECT key,entry FROM backup.reading_link;
      COMMIT;`);
    } catch (error) {
      if (error instanceof Error && error.message.includes("empty_library=1"))
        throw Error("Restore requires an empty local grammar library.");
      throw error;
    }
  }
  private async rows<T>(query: string, signal?: AbortSignal): Promise<T[]> {
    return JSON.parse((await this.run(query, signal)) || "[]") as T[];
  }
  async moveSibling(
    kind: GrammarOrderKind,
    id: string,
    step: -1 | 1,
    scope: string | null = null,
  ) {
    if (kind === "entry" && scope !== null) {
      const key = sql(id),
        category = sql(scope);
      const [row] = await this.rows<{ position: number }>(`
        BEGIN IMMEDIATE;
        WITH ranked AS MATERIALIZED (
          SELECT n.id, row_number() OVER (ORDER BY m.position IS NULL,m.position,n.title,n.id) AS position
          FROM entry_category m JOIN entry n ON n.id=m.entry WHERE m.category=${category}
        ), pair AS MATERIALIZED (
          SELECT a.id AS picked,b.id AS neighbour,a.position AS first,b.position AS second
          FROM ranked a JOIN ranked b ON b.position=a.position+${step} WHERE a.id=${key}
        )
        UPDATE entry_category AS m SET position=CASE m.entry WHEN p.picked THEN p.second WHEN p.neighbour THEN p.first ELSE r.position END
        FROM ranked r CROSS JOIN pair p WHERE m.category=${category} AND m.entry=r.id;
        SELECT position FROM entry_category WHERE changes()>0 AND entry=${key} AND category=${category};
        COMMIT;`);
      return row ? Math.floor((row.position - 1) / PAGE) : undefined;
    }
    const { parent } = siblings[kind];
    const key = sql(id);
    const [row] = await this.rows<{ position: number }>(`
      BEGIN IMMEDIATE;
      WITH ranked AS MATERIALIZED (
        SELECT n.id, row_number() OVER (ORDER BY ${siblingOrder(kind)}) AS position
        FROM ${kind} n ${joinOrder(kind)}
        WHERE ${
          kind === "entry"
            ? inScope("n", null)
            : `EXISTS (SELECT 1 FROM category selected WHERE selected.id=${key} AND n.${parent} IS selected.${parent})`
        }
      ), pair AS (
        SELECT a.id AS picked, b.id AS neighbour, a.position AS first, b.position AS second
        FROM ranked a JOIN ranked b ON b.position=a.position+${step}
        WHERE a.id=${key}
      )
      INSERT INTO grammar_order(kind,id,position)
      SELECT '${kind}',r.id,CASE r.id WHEN p.picked THEN p.second
        WHEN p.neighbour THEN p.first ELSE r.position END
      FROM ranked r CROSS JOIN pair p WHERE 1
      ON CONFLICT(kind,id) DO UPDATE SET position=excluded.position;
      SELECT n.position FROM grammar_order n WHERE changes()>0 AND n.kind='${kind}' AND n.id=${key};
      COMMIT;`);
    return row ? Math.floor((row.position - 1) / PAGE) : undefined;
  }
  categories(parent: string | null, page = 0, signal?: AbortSignal) {
    return this.rows<Category>(
      `SELECT n.*, (WITH RECURSIVE subtree(id) AS (SELECT n.id UNION SELECT c.id FROM category c JOIN subtree s ON c.parent=s.id) SELECT count(DISTINCT m.entry) FROM subtree s JOIN entry_category m ON m.category=s.id) AS entryCount FROM category n ${joinOrder("category")} WHERE n.parent IS ${parent ? sql(parent) : "NULL"}
      ORDER BY ${siblingOrder("category")} LIMIT ${PAGE + 1} OFFSET ${page * PAGE};`,
      signal,
    );
  }
  hierarchy(parent: string | null, signal?: AbortSignal) {
    return this.rows<{
      title: string;
      kind: "category" | "entry";
      depth: number;
    }>(
      `WITH RECURSIVE
      nodes(id,parent,title,kind,sort_key) AS (
        SELECT 'c'||n.id, 'c'||n.parent, n.name, 'category',
          '0'||printf('%020d',row_number() OVER (PARTITION BY n.parent ORDER BY ${siblingOrder("category")}))
          FROM category n ${joinOrder("category")}
        UNION ALL
        SELECT 'e'||n.id, 'c'||m.category, n.title, 'entry',
          '1'||printf('%020d',row_number() OVER (PARTITION BY m.category ORDER BY
             coalesce(m.position,o.position) IS NULL, coalesce(m.position,o.position),n.title,n.id))
          FROM entry n LEFT JOIN entry_category m ON m.entry=n.id ${joinOrder("entry")}
      ),
      tree(id,title,kind,depth,path) AS (
        SELECT id,title,kind,0,sort_key FROM nodes WHERE parent IS ${parent === null ? "NULL" : sql("c" + parent)}
        UNION ALL
        SELECT n.id,n.title,n.kind,t.depth+1,t.path||'/'||n.sort_key
        FROM tree t JOIN nodes n ON n.parent=t.id
        ORDER BY 5 LIMIT 121
      )
      SELECT title,kind,depth FROM tree ORDER BY path;`,
      signal,
    );
  }
  placementCategories() {
    return this.rows<Category>("SELECT * FROM category ORDER BY id LIMIT 501;");
  }
  placementEntries(offset: number) {
    return this.rows<Omit<Entry, "categories"> & { categories: string }>(
      `SELECT id,title,aliases,${memberships("n")} AS categories FROM entry n ORDER BY id LIMIT 32 OFFSET ${offset};`,
    ).then((rows) =>
      rows.map((row) => ({
        ...row,
        categories: JSON.parse(row.categories) as string[],
      })),
    );
  }
  categoryOptions() {
    return this.rows<Category>(`WITH RECURSIVE tree(id,name,parent) AS (
      SELECT id,name,parent FROM category WHERE parent IS NULL UNION ALL
      SELECT c.id,tree.name || ' › ' || c.name,c.parent FROM category c JOIN tree ON c.parent=tree.id
    ) SELECT * FROM tree ORDER BY name;`);
  }
  async saveCategory(
    name: string,
    parent: string | null,
    id: string = randomUUID(),
  ) {
    const key = sql(id),
      target = parent ? sql(parent) : "NULL";
    const rows = await this.rows<{
      id: string;
    }>(`WITH RECURSIVE subtree(id) AS (
      SELECT ${key} UNION ALL SELECT c.id FROM category c JOIN subtree ON c.parent=subtree.id
    ) INSERT INTO category(id,name,parent)
      SELECT ${key},${sql(field(name, 120, true))},${target}
      WHERE ${target} IS NULL OR ${target} NOT IN (SELECT id FROM subtree)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,parent=excluded.parent RETURNING id;`);
    if (!rows.length)
      throw Error(
        "A category cannot be moved into itself or one of its descendants.",
      );
    return id;
  }
  search(
    query: string,
    scope: string | null | undefined,
    page = 0,
    signal?: AbortSignal,
  ) {
    const key = searchKey(query.slice(0, 250));
    const where = inScope("e", scope);
    const scoped = typeof scope === "string";
    const q = sql(key);
    const limit = `LIMIT ${PAGE + 1} OFFSET ${page * PAGE}`;
    return this.rows<Omit<Hit, "tags"> & { tags: string }>(
      key
        ? `
      SELECT e.id,e.title,e.tags,e.image<>'' AS hasImage,
        CASE WHEN instr(e.key,${q})>0 THEN substr(e.aliases,1,320)
        ELSE substr(e.search_text,max(1,instr(e.search_key,${q})-25),240) END AS snippet
      FROM entry e WHERE ${where} AND (instr(e.key,${q})>0 OR instr(e.search_key,${q})>0)
      ORDER BY CASE WHEN instr(char(10)||e.key||char(10),char(10)||${q}||char(10))>0 THEN 0
        WHEN instr(e.key,${q})>0 THEN 1 ELSE 2 END,e.title,e.id ${limit};`
        : `
      SELECT n.id,n.title,n.tags,n.image<>'' AS hasImage,NULL AS snippet FROM entry n ${scoped ? `JOIN entry_category o ON o.entry=n.id AND o.category=${sql(scope)}` : joinOrder("entry")}
      WHERE ${scoped ? "1" : inScope("n", scope)}
      ORDER BY ${scope === undefined ? siblings.entry.fallback : siblingOrder("entry")} ${limit};`,
      signal,
    ).then((rows) => rows.map(readTags));
  }
  async entry(id: string, signal?: AbortSignal) {
    const [row] = await this.rows<
      Omit<GrammarNote, "document" | "tags" | "categories"> & {
        categories: string;
        document: string;
        tags: string;
      }
    >(
      `SELECT id,title,aliases,${memberships("n")} AS categories,image,source,document,tags,(SELECT at FROM entry_updated WHERE entry=n.id) AS updatedAt FROM entry n WHERE id=${sql(id)};`,
      signal,
    );
    if (!row) throw Error("Grammar note not found.");
    return {
      ...readTags(row),
      categories: JSON.parse(row.categories) as string[],
      document: parseDocument(JSON.parse(row.document)),
    };
  }
  async setEntryCategories(id: string, categories: string[]) {
    return this.run(
      `BEGIN IMMEDIATE; ${updateMemberships(id, categories)} COMMIT;`,
    );
  }
  removeEntryCategory(id: string, category: string) {
    return this.run(
      `DELETE FROM entry_category WHERE entry=${sql(id)} AND category=${sql(category)};`,
    );
  }
  async saveEntry(v: Omit<Entry, "id"> & NoteWrite, id: string = randomUUID()) {
    const document = parseDocument(v.document);
    const title = field(v.title, 160, true);
    const searchable = [
      title,
      ...outline(document.blocks).flatMap(({ block: b }) => [
        b.title,
        b.text,
        b.legacyExamples,
        ...(b.examples ?? []).flatMap((e) => [
          e.fr.replace(/`/g, ""),
          e.zh,
          e.note,
        ]),
        ...(b.table?.headers ?? []),
        ...(b.table?.rows ?? []).flatMap((row) =>
          row.flatMap((e) => [e.fr.replace(/`/g, ""), e.zh, e.note]),
        ),
      ]),
    ]
      .filter(Boolean)
      .join("\n");
    if (v.image && !/^[a-f0-9-]{36}\.(png|jpg|webp)$/.test(v.image))
      throw Error("Invalid image reference.");
    const aliases = field(v.aliases, 600);
    await this.run(`BEGIN IMMEDIATE;
      INSERT INTO entry(id,title,aliases,key,document,image,source,search_text,search_key,tags)
      VALUES(${sql(id)},${sql(title)},${sql(aliases)},
        ${sql([title, ...aliases.split(/[\n,]/)].map(searchKey).join("\n"))},${sql(JSON.stringify(document))},
        ${sql(v.image)},${sql(field(v.source, 250))},${sql(searchable)},${sql(searchKey(searchable))},${sql(serializeTags(v.tags))})
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, aliases=excluded.aliases,
        key=excluded.key,document=excluded.document,image=excluded.image,source=excluded.source,
        search_text=excluded.search_text,search_key=excluded.search_key,tags=excluded.tags;
      ${updateMemberships(id, v.categories)}
      INSERT INTO entry_updated VALUES(${sql(id)},${sql(new Date().toISOString())}) ON CONFLICT(entry) DO UPDATE SET at=excluded.at;
      ${v.sourceHash ? this.imageImportSQL(id, v.sourceHash, v.sourceImageFile ?? "") : ""} COMMIT;`);
    return id;
  }
  private imageImportSQL(id: string, hash: string, image: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("Invalid image fingerprint.");
    return `INSERT INTO grammar_image_import VALUES(${sql(id)},${sql(hash)},${sql(image)})
      ON CONFLICT(entry,hash) DO UPDATE SET image=excluded.image WHERE excluded.image<>'';`;
  }
  rememberRetainedImage(id: string, hash: string, image: string) {
    return this.run(this.imageImportSQL(id, hash, image));
  }
  unindexedImages(after = "") {
    return this.rows<{ id: string; image: string }>(`
      SELECT s.id,s.image FROM entry s WHERE s.id>${sql(after)} AND s.image<>''
      AND NOT EXISTS (SELECT 1 FROM grammar_image_import i WHERE i.entry=s.id AND i.image=s.image)
      ORDER BY s.id LIMIT ${PAGE};`);
  }
  async imageMatches(hash: string): Promise<SourceMatch[]> {
    const rows = await this.rows<
      Omit<SourceMatch, "tags"> & { tags: string | null }
    >(`
      SELECT e.id,e.title,e.tags FROM grammar_image_import i JOIN entry e ON e.id=i.entry
      WHERE i.hash=${sql(hash)} ORDER BY e.title,e.id LIMIT ${PAGE + 1};`);
    return rows.map(readTags);
  }
  async deleteEntry(id: string) {
    const key = sql(id);
    await this.run(`BEGIN IMMEDIATE;
      DELETE FROM reading_link WHERE entry=${key};
      DELETE FROM related WHERE a=${key} OR b=${key};
      DELETE FROM grammar_order WHERE kind='entry' AND id=${key};
      DELETE FROM grammar_image_import WHERE entry=${key};
      DELETE FROM entry WHERE id=${key};
      COMMIT;`);
  }
  readingLinks(keys: string[]) {
    if (!keys.length) return Promise.resolve([]);
    return this.rows<{ key: string; entry: string; title: string }>(`
      SELECT r.key,r.entry,e.title FROM reading_link r JOIN entry e ON e.id=r.entry
      WHERE r.key IN (${keys.slice(0, 12).map(sql).join(",")});`);
  }
  async bindReading(key: string, entry: string) {
    await this.run(
      entry
        ? `INSERT INTO reading_link VALUES(${sql(key)},${sql(entry)}) ON CONFLICT(key) DO UPDATE SET entry=excluded.entry;`
        : `DELETE FROM reading_link WHERE key=${sql(key)};`,
    );
  }
  related(id: string, page: number) {
    return this.rows<
      Pick<Entry, "id" | "title">
    >(`SELECT e.id,e.title FROM related r JOIN entry e ON e.id=CASE WHEN r.a=${sql(id)} THEN r.b ELSE r.a END
      WHERE r.a=${sql(id)} OR r.b=${sql(id)} ORDER BY e.title,e.id LIMIT ${PAGE + 1} OFFSET ${page * PAGE};`);
  }
  async link(left: string, right: string, remove = false) {
    const [a, b] = [left, right].sort().map(sql);
    if (a === b) throw Error("Choose another entry.");
    await this.run(
      remove
        ? `DELETE FROM related WHERE a=${a} AND b=${b};`
        : `INSERT OR IGNORE INTO related VALUES(${a},${b});`,
    );
  }
}
