import { sql, sqlite } from "../core/sqlite";
import { uid } from "../core/model";
import { readingQuoteKey } from "./reading-analysis";
import { validateText, type CollectionText } from "./collection-text";

export type LibraryNode = {
  id: string;
  name: string;
  parent: string;
  folder: boolean;
  position: number;
};
export const librarySchema = `
CREATE TABLE IF NOT EXISTS analysis_nodes(id TEXT PRIMARY KEY,parent TEXT NOT NULL,folder_name TEXT,position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS collection_texts(id TEXT PRIMARY KEY,revision TEXT NOT NULL,document TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS library_tracking(file TEXT PRIMARY KEY,destination TEXT,etag TEXT,digest TEXT,revision TEXT);
CREATE INDEX IF NOT EXISTS library_pending ON library_tracking(destination,revision);
CREATE TABLE IF NOT EXISTS library_version(id INTEGER PRIMARY KEY,revision INTEGER);
INSERT OR IGNORE INTO library_version VALUES(1,0);
${["INSERT", "DELETE", "UPDATE OF name"].map((op, i) => `CREATE TRIGGER IF NOT EXISTS library_changed_${i} AFTER ${op} ON analysis_collections BEGIN UPDATE library_version SET revision=revision+1; END;`).join("")}
`;
const collator = new Intl.Collator("fr", {
  numeric: true,
  sensitivity: "base",
});
export function compareNodes(a: LibraryNode, b: LibraryNode) {
  return (
    Number(b.folder) - Number(a.folder) ||
    a.position - b.position ||
    collator.compare(a.name, b.name) ||
    a.id.localeCompare(b.id)
  );
}
const siblingKey = (n: LibraryNode) =>
  JSON.stringify([n.parent, n.folder, readingQuoteKey(n.name)]);
// Older restores could create root collections with matching names but distinct IDs.
// Keep them accessible for manual rename or move without admitting new collisions.
export function indexTree(
  nodes: LibraryNode[],
  existing?: ReadonlyMap<string, LibraryNode>,
) {
  const index = new Map(nodes.map((n) => [n.id, n]));
  if (
    index.size !== nodes.length ||
    Buffer.byteLength(JSON.stringify(nodes)) > 950000
  )
    throw Error("Duplicate IDs or directory too large.");
  const keys = new Map<string, LibraryNode>(),
    counts = new Map<string, number>(),
    paths = new Map<string, string>();
  for (const n of nodes) {
    if (
      typeof n.id !== "string" ||
      !/^[a-z0-9-]{1,100}$/i.test(n.id) ||
      ["inbox", "all", "temporary"].includes(n.id) ||
      typeof n.folder !== "boolean" ||
      typeof n.name !== "string" ||
      !readingQuoteKey(n.name) ||
      n.name.length > 120 ||
      /[\0\r\n]/.test(n.name) ||
      typeof n.parent !== "string" ||
      !Number.isSafeInteger(n.position) ||
      n.position < 0
    )
      throw Error("Invalid folder or collection name.");
    const key = siblingKey(n),
      previous = keys.get(key);
    if (
      previous &&
      (!existing ||
        ![previous, n].every((item) => {
          const original = existing.get(item.id);
          return original && siblingKey(original) === key;
        }))
    )
      throw Error("That name is already used in this folder.");
    keys.set(key, n);
    const names: string[] = [];
    let parent = n.parent;
    while (parent) {
      const p = index.get(parent);
      if (!p?.folder || names.length + Number(n.folder) >= 5)
        throw Error("Choose a valid parent within five folder levels.");
      if (!n.folder) counts.set(parent, (counts.get(parent) ?? 0) + 1);
      names.unshift(p.name);
      parent = p.parent;
    }
    paths.set(n.id, names.join(" / "));
  }
  return { counts, paths, index };
}
// Run inside the existing reading/image restore transaction. Never attach a new
// ID to an occupied root name or to a folder that happens to have the same ID.
export function restoreCollectionSQL(
  id: string,
  name: string,
  condition = "1",
) {
  const key = sql(readingQuoteKey(name));
  return `CREATE TEMP TABLE collection_guard(ok INTEGER CHECK(ok=1));
INSERT INTO collection_guard SELECT NOT EXISTS(SELECT 1 FROM analysis_nodes WHERE id=${sql(id)} AND folder_name IS NOT NULL)
AND NOT EXISTS(SELECT 1 FROM analysis_collections c LEFT JOIN analysis_nodes n ON n.id=c.id WHERE c.search=${key} AND coalesce(n.parent,'')='')
WHERE (${condition}) AND NOT EXISTS(SELECT 1 FROM analysis_collections WHERE id=${sql(id)});
INSERT OR IGNORE INTO analysis_collections SELECT ${sql(id)},${sql(name)},${key},'' WHERE (${condition});`;
}

export function mergeDirectory(nodes: LibraryNode[], incoming: LibraryNode[]) {
  const { index } = indexTree(incoming);
  const local = new Map(nodes.map((n) => [n.id, n]));
  const occupied = new Set(nodes.map(siblingKey));
  const blocked = new Set<string>();
  const depth = (node: LibraryNode, tree: Map<string, LibraryNode>) => {
    let i = 0;
    while (node.parent) {
      node = tree.get(node.parent)!;
      i++;
    }
    return i;
  };
  for (const n of [...incoming].sort(
    (a, b) => depth(a, index) - depth(b, index),
  )) {
    const old = local.get(n.id);
    if (old) {
      if (old.folder !== n.folder) blocked.add(n.id);
      continue;
    }
    if (
      blocked.has(n.parent) ||
      occupied.has(siblingKey(n)) ||
      (n.parent &&
        depth(local.get(n.parent)!, local) + 1 + Number(n.folder) > 5)
    ) {
      blocked.add(n.id);
      continue;
    }
    nodes.push(n);
    local.set(n.id, n);
    occupied.add(siblingKey(n));
  }
  return blocked;
}
export class CollectionLibrary {
  constructor(
    private path: string,
    private init: () => Promise<void>,
  ) {}
  private async rows<T>(
    query: string,
    write = false,
    signal?: AbortSignal,
  ): Promise<T[]> {
    await this.init();
    return JSON.parse(
      (await sqlite(this.path, query, !write, "json", {
        signal,
        maxBytes: 2100000,
      })) || "[]",
    );
  }
  async tree(signal?: AbortSignal) {
    const rows = await this.rows<LibraryNode & { revision: number }>(
      `SELECT revision,t.* FROM library_version LEFT JOIN (
SELECT c.id,c.name,coalesce(n.parent,'') parent,0 folder,coalesce(n.position,0) position FROM analysis_collections c LEFT JOIN analysis_nodes n ON n.id=c.id
UNION ALL SELECT id,folder_name,parent,1,position FROM analysis_nodes WHERE folder_name IS NOT NULL) t ON 1 ORDER BY t.id;`,
      false,
      signal,
    );
    const nodes = rows
      .filter((r) => r.id)
      .map(({ id, name, parent, folder, position }) => ({
        id,
        name,
        parent,
        folder: !!folder,
        position,
      }));
    return {
      nodes,
      revision: rows[0].revision,
      ...indexTree(nodes, new Map(nodes.map((n) => [n.id, n]))),
    };
  }
  async change(edit: (nodes: LibraryNode[]) => void, restore = false) {
    const { nodes, revision, index } = await this.tree();
    const old = new Map(nodes.map((n) => [n.id, { ...n }]));
    edit(nodes);
    indexTree(nodes, old);
    const commands: string[] = [];
    for (const n of nodes) {
      const prev = old.get(n.id);
      old.delete(n.id);
      if (!prev && !n.folder) {
        if (!restore) throw Error("Invalid collection.");
        commands.push(
          `INSERT INTO analysis_collections VALUES(${sql(n.id)},${sql(n.name)},${sql(readingQuoteKey(n.name))},'');`,
        );
      }
      if (
        !prev ||
        prev.parent !== n.parent ||
        prev.position !== n.position ||
        prev.name !== n.name
      )
        commands.push(
          `INSERT OR REPLACE INTO analysis_nodes VALUES(${sql(n.id)},${sql(n.parent)},${n.folder ? sql(n.name) : "NULL"},${n.position});`,
        );
    }
    for (const id of old.keys()) {
      if (!index.get(id)?.folder) throw Error("Cannot delete a collection.");
      commands.push(`DELETE FROM analysis_nodes WHERE id=${sql(id)};`);
    }
    if (commands.length)
      await this.rows(
        `BEGIN IMMEDIATE; CREATE TEMP TABLE guard(ok INTEGER CHECK(ok=1));INSERT INTO guard SELECT revision=${revision} FROM library_version;${commands.join("")} UPDATE library_version SET revision=revision+1;COMMIT;`,
        true,
      );
  }
  async read(id: string) {
    const [row] = await this.rows<{ revision: string; document: string }>(
      `SELECT revision,document FROM collection_texts WHERE id=${sql(id)};`,
    );
    return row
      ? {
          revision: row.revision,
          document: validateText(JSON.parse(row.document)),
        }
      : undefined;
  }
  async save(id: string, doc: CollectionText, previous?: string) {
    const revision = uid(),
      value = sql(JSON.stringify(validateText(doc)));
    const result = await this.rows<{ ok: number }>(
      `${previous ? `UPDATE collection_texts SET document=${value},revision=${sql(revision)} WHERE id=${sql(id)} AND revision=${sql(previous)}` : `INSERT OR IGNORE INTO collection_texts SELECT id,${sql(revision)},${value} FROM analysis_collections WHERE id=${sql(id)}`};SELECT changes() ok;`,
      true,
    );
    if (!result[0].ok)
      throw Error("Collection or text changed. Reopen it first.");
    return revision;
  }
  async restoreText(
    id: string,
    doc: CollectionText,
    file: string,
    destination: string,
    etag: string,
    digest: string,
  ) {
    const revision = uid();
    const result = await this.rows<{ ok: number }>(
      `BEGIN IMMEDIATE;
INSERT INTO collection_texts SELECT id,${sql(revision)},${sql(JSON.stringify(validateText(doc)))} FROM analysis_collections WHERE id=${sql(id)};
INSERT OR REPLACE INTO library_tracking SELECT ${[file, destination, etag, digest, revision].map((v) => sql(v)).join(",")} WHERE changes()=1;
SELECT changes() ok; COMMIT;`,
      true,
    );
    if (!result[0].ok) throw Error("Missing collection for text backup.");
  }
  async remove(id: string, revision: string, file: string) {
    const [r] = await this.rows<{ ok: number }>(
      `BEGIN IMMEDIATE;DELETE FROM collection_texts WHERE id=${sql(id)} AND revision=${sql(revision)};SELECT changes() ok;DELETE FROM library_tracking WHERE file=${sql(file)} AND changes()=1;COMMIT;`,
      true,
    );
    if (!r.ok) throw Error("Text changed. Reopen it first.");
  }
  async ids() {
    return this.rows<{ id: string }>(
      "SELECT id FROM collection_texts ORDER BY id;",
    );
  }
  async pendingTexts(destination: string) {
    return this.rows<{ id: string }>(
      `SELECT id FROM collection_texts c WHERE NOT EXISTS (SELECT 1 FROM library_tracking t WHERE t.destination=${sql(destination)} AND t.revision=c.revision) ORDER BY id;`,
    );
  }
  async tracking(file: string, destination: string) {
    return (
      await this.rows<{ etag: string; digest: string }>(
        `SELECT etag,digest FROM library_tracking WHERE file=${sql(file)} AND destination=${sql(destination)};`,
      )
    )[0];
  }
  async mark(
    file: string,
    destination: string,
    etag: string,
    digest: string,
    revision = "",
  ) {
    await this.rows(
      `INSERT OR REPLACE INTO library_tracking VALUES(${[file, destination, etag, digest, revision].map((v) => sql(v)).join(",")});`,
      true,
    );
  }
}
