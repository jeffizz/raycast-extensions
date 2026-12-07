import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { sql, sqlite } from "../core/sqlite";

import { outline, parseDocument, type GrammarDocument } from "./document";

export type Category = { id: string; name: string; parent: string | null };
export type Section = {
  id: string;
  entry: string;
  title: string;
  image: string;
  source: string;
  sourceNote?: string;
  document: GrammarDocument;
};
type SectionWrite = Omit<Section, "id" | "entry"> & {
  sourceHash?: string;
  sourceImageFile?: string;
};
export type SourceMatch = {
  id: string;
  title: string;
  entryTitle: string;
  sourceNote: string;
};

export type Entry = {
  id: string;
  title: string;
  aliases: string;
  category: string | null;
};
export type Hit = {
  id: string;
  title: string;
  section: string | null;
  label: string | null;
  snippet: string | null;
};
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
  entry: { parent: "category", fallback: "n.title,n.id" },
  section: { parent: "entry", fallback: "n.rowid" },
} as const;
export type GrammarOrderKind = keyof typeof siblings;

function joinOrder(kind: GrammarOrderKind) {
  return `LEFT JOIN grammar_order o ON o.kind='${kind}' AND o.id=n.id`;
}

function siblingOrder(kind: GrammarOrderKind) {
  return `o.position IS NULL,o.position,${siblings[kind].fallback}`;
}

const schema = `
CREATE TABLE IF NOT EXISTS category(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, parent TEXT REFERENCES category(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS category_name ON category(ifnull(parent,''),name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS entry(
 id TEXT PRIMARY KEY, title TEXT NOT NULL, aliases TEXT NOT NULL,
 category TEXT REFERENCES category(id), key TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS section(
 id TEXT PRIMARY KEY, entry TEXT NOT NULL REFERENCES entry(id), title TEXT NOT NULL,
 document TEXT NOT NULL CHECK(json_valid(document)),
 image TEXT NOT NULL, source TEXT NOT NULL, search_text TEXT NOT NULL, search_key TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS section_entry ON section(entry);
CREATE TABLE IF NOT EXISTS grammar_order(
 kind TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL,
 PRIMARY KEY(kind,id)
);
CREATE TRIGGER IF NOT EXISTS category_order_on_move AFTER UPDATE OF parent ON category
 WHEN OLD.parent IS NOT NEW.parent BEGIN
  DELETE FROM grammar_order WHERE kind='category' AND id=NEW.id;
 END;
CREATE TRIGGER IF NOT EXISTS entry_order_on_move AFTER UPDATE OF category ON entry
 WHEN OLD.category IS NOT NEW.category BEGIN
  DELETE FROM grammar_order WHERE kind='entry' AND id=NEW.id;
 END;
CREATE TABLE IF NOT EXISTS grammar_image_import(
 section TEXT NOT NULL REFERENCES section(id) ON DELETE CASCADE,
 hash TEXT NOT NULL, image TEXT NOT NULL,
 PRIMARY KEY(section,hash)
);
CREATE INDEX IF NOT EXISTS grammar_image_hash ON grammar_image_import(hash);
CREATE TABLE IF NOT EXISTS grammar_image_note(
 section TEXT PRIMARY KEY REFERENCES section(id) ON DELETE CASCADE,
 note TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS related(
 a TEXT NOT NULL REFERENCES entry(id), b TEXT NOT NULL REFERENCES entry(id),
 PRIMARY KEY(a,b), CHECK(a<b)
);
CREATE TABLE IF NOT EXISTS reading_link(
 key TEXT PRIMARY KEY, entry TEXT NOT NULL REFERENCES entry(id), section TEXT REFERENCES section(id)
);
`;

export class GrammarStore {
  readonly path: string;
  private ready?: Promise<void>;
  constructor(readonly directory: string) {
    this.path = join(directory, "grammar.sqlite");
  }
  private async run(query: string, signal?: AbortSignal) {
    this.ready ??= (async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await sqlite(
        this.path,
        `PRAGMA busy_timeout=5000; BEGIN IMMEDIATE; ${schema} COMMIT;`,
      );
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
  private async rows<T>(query: string, signal?: AbortSignal): Promise<T[]> {
    return JSON.parse((await this.run(query, signal)) || "[]") as T[];
  }
  async moveSibling(kind: GrammarOrderKind, id: string, step: -1 | 1) {
    const { parent } = siblings[kind];
    const key = sql(id);
    const [row] = await this.rows<{ position: number }>(`
      BEGIN IMMEDIATE;
      WITH ranked AS MATERIALIZED (
        SELECT n.id, row_number() OVER (ORDER BY ${siblingOrder(kind)}) AS position
        FROM ${kind} n ${joinOrder(kind)}
        WHERE EXISTS (SELECT 1 FROM ${kind} selected
          WHERE selected.id=${key} AND n.${parent} IS selected.${parent})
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
      `SELECT n.* FROM category n ${joinOrder("category")} WHERE n.parent IS ${parent ? sql(parent) : "NULL"}
      ORDER BY ${siblingOrder("category")} LIMIT ${PAGE + 1} OFFSET ${page * PAGE};`,
      signal,
    );
  }
  hierarchy(parent: string | null, signal?: AbortSignal) {
    return this.rows<{
      title: string;
      kind: "category" | "entry" | "section";
      depth: number;
    }>(
      `WITH RECURSIVE
      nodes(id,parent,title,kind,sort_key) AS (
        SELECT 'c'||n.id, 'c'||n.parent, n.name, 'category',
          '0'||printf('%020d',row_number() OVER (PARTITION BY n.parent ORDER BY ${siblingOrder("category")}))
          FROM category n ${joinOrder("category")}
        UNION ALL
        SELECT 'e'||n.id, 'c'||n.category, n.title, 'entry',
          '1'||printf('%020d',row_number() OVER (PARTITION BY n.category ORDER BY ${siblingOrder("entry")}))
          FROM entry n ${joinOrder("entry")}
        UNION ALL
        SELECT 's'||n.id, 'e'||n.entry, n.title, 'section',
          '2'||printf('%020d',row_number() OVER (PARTITION BY n.entry ORDER BY ${siblingOrder("section")}))
          FROM section n ${joinOrder("section")}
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
    return this.rows<Entry>(
      `SELECT id,title,aliases,category FROM entry ORDER BY id LIMIT 32 OFFSET ${offset};`,
    );
  }
  categoryOptions() {
    return this.rows<Category>(`WITH RECURSIVE tree(id,name,parent) AS (
      SELECT id,name,parent FROM category WHERE parent IS NULL UNION ALL
      SELECT c.id,tree.name || ' › ' || c.name,c.parent FROM category c JOIN tree ON c.parent=tree.id
    ) SELECT * FROM tree ORDER BY name LIMIT 128;`);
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
    const where =
      scope === undefined
        ? "1"
        : `e.category IS ${scope ? sql(scope) : "NULL"}`;
    const q = sql(key);
    const limit = `LIMIT ${PAGE + 1} OFFSET ${page * PAGE}`;
    return this.rows<Hit>(
      key
        ? `
      WITH hits AS (
        SELECT e.id,e.title,NULL AS section,NULL AS label,e.aliases AS snippet,
          CASE WHEN instr(char(10)||e.key||char(10),char(10)||${q}||char(10))>0 THEN 0 ELSE 1 END AS rank
        FROM entry e WHERE ${where} AND instr(e.key,${q})>0
        UNION ALL
        SELECT e.id,e.title,s.id,s.title,
          substr(s.search_text,max(1,instr(s.search_key,${q})-25),240),2
        FROM section s JOIN entry e ON e.id=s.entry WHERE ${where}
          AND instr(s.search_key,${q})>0
      ) SELECT id,title,section,label,substr(snippet,1,320) AS snippet FROM hits
      ORDER BY rank,title,id,section ${limit};`
        : `
      SELECT n.id,n.title,NULL AS section,NULL AS label,NULL AS snippet FROM entry n ${joinOrder("entry")}
      WHERE ${scope === undefined ? "1" : `n.category IS ${scope ? sql(scope) : "NULL"}`}
      ORDER BY ${scope === undefined ? siblings.entry.fallback : siblingOrder("entry")} ${limit};`,
      signal,
    );
  }
  async entry(id: string) {
    const row = (
      await this.rows<Entry>(
        `SELECT id,title,aliases,category FROM entry WHERE id=${sql(id)};`,
      )
    )[0];
    if (!row) throw Error("Grammar entry not found.");
    return row;
  }
  async saveEntry(
    values: Omit<Entry, "id">,
    id: string = randomUUID(),
    draft?: SectionWrite,
  ) {
    const title = field(values.title, 160, true),
      aliases = field(values.aliases, 600);
    await this.run(`BEGIN IMMEDIATE;
      INSERT INTO entry VALUES(${sql(id)},${sql(title)},${sql(aliases)},${values.category ? sql(values.category) : "NULL"},${sql(searchKey(title) + "\n" + aliases.split(/[\n,]/).map(searchKey).join("\n"))})
      ON CONFLICT(id) DO UPDATE SET title=excluded.title,aliases=excluded.aliases,category=excluded.category,key=excluded.key;
      ${draft ? this.sectionSQL(id, draft, randomUUID()) : ""} COMMIT;`);
    return id;
  }
  sections(id: string, page: number) {
    return this.rows<
      Pick<Section, "id" | "title">
    >(`SELECT n.id,n.title FROM section n ${joinOrder("section")} WHERE n.entry=${sql(id)}
      ORDER BY ${siblingOrder("section")} LIMIT ${PAGE + 1} OFFSET ${page * PAGE};`);
  }
  async section(id: string) {
    const row = (
      await this.rows<Omit<Section, "document"> & { document: string }>(
        `SELECT s.id,s.entry,s.title,s.image,s.source,s.document,coalesce(n.note,'') AS sourceNote
         FROM section s LEFT JOIN grammar_image_note n ON n.section=s.id WHERE s.id=${sql(id)};`,
      )
    )[0];
    if (!row) throw Error("Grammar section not found.");
    return { ...row, document: parseDocument(JSON.parse(row.document)) };
  }
  private sectionSQL(entry: string, v: SectionWrite, id: string) {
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
    return `INSERT INTO section(id,entry,title,document,image,source,search_text,search_key)
      VALUES(${sql(id)},${sql(entry)},${sql(title)},${sql(JSON.stringify(document))},${sql(v.image)},${sql(field(v.source, 250))},${sql(searchable)},${sql(searchKey(searchable))})
      ON CONFLICT(id) DO UPDATE SET title=excluded.title,document=excluded.document,image=excluded.image,source=excluded.source,search_text=excluded.search_text,search_key=excluded.search_key;
      ${v.sourceNote === undefined ? "" : `INSERT INTO grammar_image_note VALUES(${sql(id)},${sql(field(v.sourceNote, 250))}) ON CONFLICT(section) DO UPDATE SET note=excluded.note;`}
      ${v.sourceHash ? this.imageImportSQL(id, v.sourceHash, v.sourceImageFile ?? "") : ""}`;
  }
  async saveSection(entry: string, v: SectionWrite, id: string = randomUUID()) {
    await this.run(`BEGIN IMMEDIATE; ${this.sectionSQL(entry, v, id)} COMMIT;`);
    return id;
  }
  private imageImportSQL(id: string, hash: string, image: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("Invalid image fingerprint.");
    return `INSERT INTO grammar_image_import VALUES(${sql(id)},${sql(hash)},${sql(image)})
      ON CONFLICT(section,hash) DO UPDATE SET image=excluded.image WHERE excluded.image<>'';`;
  }
  rememberRetainedImage(id: string, hash: string, image: string) {
    return this.run(this.imageImportSQL(id, hash, image));
  }
  unindexedImages(after = "") {
    return this.rows<{ id: string; image: string }>(`
      SELECT s.id,s.image FROM section s WHERE s.id>${sql(after)} AND s.image<>''
      AND NOT EXISTS (SELECT 1 FROM grammar_image_import i WHERE i.section=s.id AND i.image=s.image)
      ORDER BY s.id LIMIT ${PAGE};`);
  }
  imageMatches(hash: string) {
    return this.rows<SourceMatch>(`
      SELECT s.id,s.title,e.title AS entryTitle,coalesce(n.note,'') AS sourceNote
      FROM grammar_image_import i JOIN section s ON s.id=i.section JOIN entry e ON e.id=s.entry
      LEFT JOIN grammar_image_note n ON n.section=s.id WHERE i.hash=${sql(hash)}
      ORDER BY e.title,s.title,s.id LIMIT ${PAGE + 1};`);
  }
  readingLinks(keys: string[]) {
    if (!keys.length) return Promise.resolve([]);
    return this.rows<{
      key: string;
      entry: string;
      section: string | null;
      title: string;
      heading: string | null;
    }>(`
      SELECT r.key,r.entry,r.section,e.title,s.title AS heading
      FROM reading_link r JOIN entry e ON e.id=r.entry LEFT JOIN section s ON s.id=r.section
      WHERE r.key IN (${keys.slice(0, 12).map(sql).join(",")});`);
  }
  async bindReading(key: string, entry: string, section?: string | null) {
    const selected = section ? sql(section) : "NULL";
    if (!entry) {
      await this.run(`DELETE FROM reading_link WHERE key=${sql(key)};`);
      return;
    }
    const changed = await this.rows<{ key: string }>(`
      INSERT INTO reading_link SELECT ${sql(key)},${sql(entry)},${selected}
      WHERE ${selected} IS NULL OR EXISTS(SELECT 1 FROM section WHERE id=${selected} AND entry=${sql(entry)})
      ON CONFLICT(key) DO UPDATE SET entry=excluded.entry,section=excluded.section RETURNING key;`);
    if (!changed.length)
      throw Error("The selected section does not belong to that entry.");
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
