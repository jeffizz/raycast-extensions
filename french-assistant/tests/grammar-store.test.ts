import {
  grammarNavigationTitle,
  grammarPage,
  grammarSelection,
} from "../src/grammar/list-selection";
import { grammarQuickLook } from "../src/grammar/source-preview";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { sql, sqlite } from "../src/core/sqlite";
import { GrammarStore, PAGE } from "../src/grammar/store";

const rule = (text: string, examples: { fr: string }[] = []) => ({
  version: 1 as const,
  blocks: [{ kind: "rule" as const, text, examples }],
});

const content = {
  document: rule("Quantité", [{ fr: "J’en ai déjà trois." }]),
  image: "",
  source: "",
  tags: [],
};
const note = (title: string, category: string | null = null) => ({
  ...content,
  title,
  aliases: "",
  categories: category ? [category] : [],
});
async function fixture(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), "grammar-note-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return new GrammarStore(path);
}
const legacy = `CREATE TABLE IF NOT EXISTS category(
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
);`;
const doc = sql(JSON.stringify(content.document));
const oldData = `
 INSERT INTO category VALUES('c','Pronouns',NULL);
 INSERT INTO entry VALUES('e','Pronoun en','en','c','en');
 INSERT INTO section VALUES('s','e','Quantity',${doc},'00000000-0000-4000-8000-000000000001.png','source.png','Quantité','quantite');
 INSERT INTO grammar_order VALUES('entry','e',1);
 INSERT INTO reading_link VALUES('old','e','s'),('direct','e',NULL);
 INSERT INTO grammar_image_import VALUES('s','${"a".repeat(64)}','');
`;

test("a cancelled grammar note read does not interfere with the next preview", async (t) => {
  const db = await fixture(t);
  await sqlite(db.path, legacy + oldData);
  const controller = new AbortController();
  const reason = new Error("Preview selection changed");
  controller.abort(reason);

  await assert.rejects(db.entry("e", controller.signal), reason);
  assert.deepEqual((await db.entry("e")).document, content.document);
});

test("legacy single-section notes migrate in place with tags, images and reading links", async (t) => {
  const db = await fixture(t);
  await sqlite(
    db.path,
    legacy +
      oldData +
      `
   CREATE TABLE grammar_section_tags(section TEXT PRIMARY KEY REFERENCES section(id),tags TEXT);
   INSERT INTO grammar_section_tags VALUES('s','["A1"]');
 `,
  );
  const saved = await db.entry("e");
  assert.deepEqual(saved.document, content.document);
  assert.deepEqual(saved.tags, ["A1"]);
  assert.equal(saved.title, "Pronoun en");
  assert.equal(saved.source, "source.png");
  assert.ok(saved.image.endsWith(".png"));
  assert.equal((await db.imageMatches("a".repeat(64)))[0].id, "e");
  assert.deepEqual(
    (await db.readingLinks(["old", "direct"])).map((link) => link.entry),
    ["e", "e"],
  );
  assert.equal(
    await sqlite(
      db.path,
      "SELECT name FROM sqlite_master WHERE name IN ('section','grammar_section_tags','grammar_image_note');",
    ),
    "",
  );
  assert.deepEqual(await new GrammarStore(db.directory).entry("e"), saved);
});

test("migration rolls back if an entry has zero or multiple sections", async (t) => {
  for (const data of [
    "INSERT INTO entry VALUES('e','Empty','',NULL,'empty');",
    oldData +
      `INSERT INTO section VALUES('extra','e','Extra',${doc},'','','','');`,
  ]) {
    const db = await fixture(t);
    await sqlite(db.path, legacy + data);
    await assert.rejects(db.categories(null), /exactly one section/);
    assert.equal(
      JSON.parse(
        await sqlite(
          db.path,
          "SELECT count(*) AS n FROM pragma_table_info('entry') WHERE name='document';",
        ),
      )[0].n,
      0,
    );
    assert.ok(
      await sqlite(
        db.path,
        "SELECT name FROM sqlite_master WHERE name='section';",
      ),
    );
  }
});

test("notes index titles aliases and body content and keep links when moved", async (t) => {
  const db = await fixture(t);
  const category = await db.saveCategory("Pronouns", null);
  const id = await db.saveEntry({
    ...note("副代词 en"),
    aliases: "alias",
    tags: [" A1-01 ", "语法"],
  });
  await db.bindReading("reading", id);
  await db.setEntryCategories(id, [category]);
  assert.deepEqual((await db.entry(id)).categories, [category]);
  for (const term of ["副代词", "alias", "j'en ai deja trois", "quantite"])
    assert.equal((await db.search(term, undefined))[0].id, id);
  assert.deepEqual((await db.search("", category))[0].tags, ["A1-01", "语法"]);
  assert.deepEqual((await db.readingLinks(["reading"]))[0], {
    key: "reading",
    entry: id,
    title: "副代词 en",
  });
  const saved = await db.entry(id);
  await assert.rejects(
    db.saveEntry({ ...saved, tags: ["a", "b", "c", "d"] }, id),
    /up to three/,
  );
  await assert.rejects(
    db.saveEntry({ ...saved, tags: ["12345678901"] }, id),
    /up to 10/,
  );
  await assert.rejects(
    db.saveEntry({ ...saved, document: { version: 1, blocks: [] } }, id),
    /Invalid grammar document/,
  );
  assert.deepEqual(await db.entry(id), saved);
  await db.saveEntry({ ...saved, tags: [] }, id);
  assert.deepEqual((await db.entry(id)).tags, []);
  await db.bindReading("reading", "");
  assert.deepEqual(await db.readingLinks(["reading"]), []);
});

test("image deduplication survives without a retained copy and can index existing images", async (t) => {
  const db = await fixture(t);
  const hash = "a".repeat(64);
  const id = await db.saveEntry({ ...note("First"), sourceHash: hash });
  const image = "00000000-0000-4000-8000-000000000001.png";
  const other = await db.saveEntry({ ...note("Second"), image });
  assert.deepEqual(await db.unindexedImages(), [{ id: other, image }]);
  await db.rememberRetainedImage(other, hash, image);
  assert.deepEqual(await db.unindexedImages(), []);
  assert.deepEqual(
    (await db.imageMatches(hash)).map((row) => row.id),
    [id, other],
  );
});

test("manual ordering persists across pages and does not override search rank", async (t) => {
  const db = await fixture(t);
  const a = await db.saveCategory("A", null),
    b = await db.saveCategory("B", null);
  await db.saveCategory("Nested", a);
  assert.equal(await db.moveSibling("category", b, -1), 0);
  assert.deepEqual(
    (await db.categories(null)).map((row) => row.id),
    [b, a],
  );
  const ids = [];
  for (let i = 0; i <= PAGE; i++)
    ids.push(await db.saveEntry(note("Note " + String(i).padStart(2, "0"), b)));
  assert.equal(await db.moveSibling("entry", ids[PAGE - 1], 1, b), 1);
  assert.equal(
    (await new GrammarStore(db.directory).search("", b, 1))[0].id,
    ids[PAGE - 1],
  );
  assert.equal(await db.moveSibling("entry", ids[PAGE - 1], 1, b), undefined);
  assert.equal((await db.search("Note", b))[PAGE - 1].id, ids[PAGE - 1]);
  assert.equal((await db.hierarchy(b)).at(-1)?.title, "Note " + (PAGE - 1));
  await db.link(ids[0], ids[1]);
  assert.equal((await db.related(ids[1], 0))[0].id, ids[0]);
  await db.link(ids[1], ids[0], true);
  assert.deepEqual(await db.related(ids[0], 0), []);
});

test("grammar backup restores notes, images, tags and links only into an empty library", async (t) => {
  const original = await fixture(t);
  const restored = await fixture(t);
  const category = await original.saveCategory("Pronouns", null);
  const image = "00000000-0000-4000-8000-000000000001.png";
  const hash = "a".repeat(64);
  const id = await original.saveEntry({
    ...note("Example", category),
    image,
    tags: ["A1"],
    sourceHash: hash,
    sourceImageFile: image,
  });
  await original.bindReading("reading", id);
  const snapshot = join(original.directory, "snapshot.sqlite");
  await original.exportBackup(snapshot);
  await restored.requireEmptyForRestore();
  await restored.restoreBackup(snapshot);
  assert.deepEqual(await restored.entry(id), await original.entry(id));
  assert.deepEqual(
    await restored.imageMatches(hash),
    await original.imageMatches(hash),
  );
  assert.deepEqual(
    await restored.readingLinks(["reading"]),
    await original.readingLinks(["reading"]),
  );
  await assert.rejects(
    restored.restoreBackup(snapshot),
    /empty local grammar library/,
  );
  assert.equal((await restored.entry(id)).image, image);
});

test("deleting a grammar note removes only its links and image matches", async (t) => {
  const db = await fixture(t);
  const hash = "b".repeat(64);
  const first = await db.saveEntry({ ...note("Duplicate"), sourceHash: hash });
  const second = await db.saveEntry({ ...note("Keep"), sourceHash: hash });
  await db.link(first, second);
  await db.bindReading("removed", first);
  await db.bindReading("retained", second);
  await db.deleteEntry(first);
  await assert.rejects(db.entry(first), /not found/);
  assert.deepEqual(
    (await db.imageMatches(hash)).map((row) => row.id),
    [second],
  );
  assert.deepEqual(await db.related(second, 0), []);
  assert.deepEqual(
    (await db.readingLinks(["removed", "retained"])).map((row) => row.key),
    ["retained"],
  );
});

test("hierarchy is bounded and starts in the selected category", async (t) => {
  const db = await fixture(t);
  const a = await db.saveCategory("A", null);
  for (let i = 0; i < 125; i++) await db.saveEntry(note("Note " + i, a));
  assert.equal((await db.hierarchy(a)).length, 121);
  assert.ok(
    (await db.hierarchy(a)).every(
      (row) => row.kind === "entry" && row.depth === 0,
    ),
  );
});

test("single-category SQLite backups restore membership and ordering", async (t) => {
  const source = await fixture(t);
  const target = await fixture(t);
  const category = await source.saveCategory("Pronouns", null);
  const first = await source.saveEntry(note("Alphabetically later", category));
  const second = await source.saveEntry(note("A", category));
  await source.moveSibling("entry", first, -1, category);
  const snapshot = join(source.directory, "old-schema.sqlite");
  await source.exportBackup(snapshot);
  await sqlite(
    snapshot,
    `
    ALTER TABLE entry ADD COLUMN category TEXT REFERENCES category(id);
    UPDATE entry SET category=(SELECT category FROM entry_category WHERE entry=entry.id);
    INSERT INTO grammar_order(kind,id,position)
      SELECT 'entry',entry,position FROM entry_category WHERE position IS NOT NULL;
    DROP TABLE entry_category;
  `,
  );
  await target.restoreBackup(snapshot);
  assert.deepEqual((await target.entry(first)).categories, [category]);
  assert.deepEqual(
    (await target.search("", category)).map((r) => r.id),
    [first, second],
  );
});

test("one note has independent category order and one global search result", async (t) => {
  const db = await fixture(t);
  const categories = await Promise.all(
    Array.from({ length: 6 }, (_, i) => db.saveCategory("Category " + i, null)),
  );
  const [a, b] = categories;
  const first = await db.saveEntry({ ...note("Tout"), categories: [a, b] });
  const second = await db.saveEntry({ ...note("Autre"), categories: [a, b] });
  assert.deepEqual(
    (await db.search("Tout", undefined)).map((r) => r.id),
    [first],
  );
  assert.deepEqual(await db.search("", null), []);
  await db.moveSibling("entry", first, -1, a);
  assert.deepEqual(
    (await db.search("", a)).map((r) => r.id),
    [first, second],
  );
  assert.deepEqual(
    (await db.search("", b)).map((r) => r.id),
    [second, first],
  );
  assert.equal(
    (await db.hierarchy(a)).some((r) => r.title === "Tout"),
    true,
  );
  await assert.rejects(db.setEntryCategories(first, categories), /up to five/);
  assert.equal((await db.entry(first)).categories.length, 2);
  await db.setEntryCategories(first, [a, b]);
  assert.equal((await db.search("", a))[0].id, first);
  await db.removeEntryCategory(first, a);
  assert.deepEqual((await db.entry(first)).categories, [b]);
  await db.removeEntryCategory(first, b);
  assert.equal((await db.search("", null))[0].id, first);
});

test("grammar lists report recursive distinct counts and source images, and restore update timestamps", async (t) => {
  const db = await fixture(t);
  const restored = await fixture(t);
  const parent = await db.saveCategory("Parent", null);
  const child = await db.saveCategory("Child", parent);
  const id = await db.saveEntry({
    ...note("Visible", parent),
    image: "00000000-0000-4000-8000-000000000001.png",
  });
  await db.saveEntry(note("Nested", child));
  await db.saveEntry({ ...note("Shared"), categories: [parent, child] });
  assert.equal((await db.categories(null))[0].entryCount, 3);
  assert.equal((await db.categories(parent))[0].entryCount, 2);
  assert.equal(
    (await db.search("", parent)).find((hit) => hit.id === id)?.hasImage,
    1,
  );
  assert.equal((await db.search("Nested", undefined))[0].hasImage, 0);
  const updated = (await db.entry(id)).updatedAt;
  assert.ok(updated && Number.isFinite(Date.parse(updated)));
  const snapshot = join(db.directory, "dated.sqlite");
  await db.exportBackup(snapshot);
  await restored.restoreBackup(snapshot);
  assert.equal((await restored.entry(id)).updatedAt, updated);
});

test("grammar Quick Look binds only the selected note's retained image", async (t) => {
  const db = await fixture(t);
  const image = "00000000-0000-4000-8000-000000000001.png";
  const id = await db.saveEntry({ ...note("Pronouns"), image });
  const entry = await db.entry(id);
  const dir = join(db.directory, "images");
  assert.deepEqual(grammarQuickLook(dir, id, entry), {
    path: join(dir, image),
    name: "Pronouns",
  });
  assert.equal(grammarQuickLook(dir, "another", entry), undefined);
  assert.equal(grammarQuickLook(dir, id, undefined), undefined);
  for (const file of ["", "../" + image, "/tmp/" + image, "invalid.txt"])
    assert.equal(
      grammarQuickLook(dir, id, { id, title: "Pronouns", image: file }),
      undefined,
    );
});

test("category entry selects the first content row and never selects parent navigation", async (t) => {
  const store = await fixture(t);
  const parent = await store.saveCategory("Pronouns", null);
  const read = async () => ({
    parent,
    text: "",
    page: 0,
    categories: await store.categories(parent, 0),
    hits: await store.search("", parent, 0),
  });
  assert.equal(grammarSelection(await read()), undefined);
  const first = await store.saveEntry(note("First", parent));
  const second = await store.saveEntry(note("Second", parent));
  const notes = await read();
  assert.equal(grammarSelection(notes), "hit:" + first);
  assert.equal(grammarSelection(notes, "hit:" + second), "hit:" + second);
  const child = await store.saveCategory("Objects", parent);
  const mixed = await read();
  assert.equal(grammarSelection(mixed), "category:" + child);
  assert.equal(
    grammarSelection(mixed, "parent:" + parent),
    "category:" + child,
  );
  assert.equal(grammarSelection(mixed, "parent:stale"), "category:" + child);
  assert.equal(grammarSelection(mixed, "hit:" + second), "hit:" + second);
  assert.equal(grammarPage(mixed, parent, "", 0), mixed);
  for (const stale of [
    grammarPage(mixed, child, "", 0),
    grammarPage(mixed, parent, "query", 0),
    grammarPage(mixed, parent, "", 1),
  ])
    assert.equal(grammarSelection(stale), undefined);
});

test("grammar navigation preserves the entire category path during search", () => {
  const path = [{ name: "代词" }, { name: "间接宾语代词" }];
  assert.equal(grammarNavigationTitle(path, ""), "代词 / 间接宾语代词");
  assert.equal(grammarNavigationTitle(path, "lui"), "代词 / 间接宾语代词");
  assert.equal(grammarNavigationTitle(path.slice(0, -1), ""), "代词");
  assert.equal(grammarNavigationTitle([], ""), "Grammar Library");
});
