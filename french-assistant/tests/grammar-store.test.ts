import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sqlite } from "../src/core/sqlite";
import { GrammarStore, PAGE } from "../src/grammar/store";

const rule = (text: string, examples: { fr: string }[] = []) => ({
  version: 1 as const,
  blocks: [{ kind: "rule" as const, text, examples }],
});

test("image imports can be found without retaining a copy and notes remain editable", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "grammar-image-import-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const db = new GrammarStore(path);
  const hash = "a".repeat(64);
  const nextHash = "b".repeat(64);
  const image = "00000000-0000-4000-8000-000000000001.png";
  const draft = {
    title: "Pronoun position",
    document: rule("Rule"),
    image: "",
    source: "source.png",
    sourceHash: hash,
    sourceNote: " A1-01 ",
  };
  const entry = await db.saveEntry(
    { title: "Pronouns", category: null, aliases: "" },
    undefined,
    draft,
  );
  const [section] = await db.sections(entry, 0);
  assert.deepEqual(await db.imageMatches(hash), [
    {
      id: section.id,
      title: section.title,
      entryTitle: "Pronouns",
      sourceNote: "A1-01",
    },
  ]);
  const legacy = await db.saveSection(entry, {
    title: "Older note",
    document: draft.document,
    image,
    source: "older.png",
  });
  assert.deepEqual(await db.unindexedImages(), [{ id: legacy, image }]);
  await db.rememberRetainedImage(legacy, hash, image);
  assert.equal((await db.imageMatches(hash)).length, 2);
  assert.deepEqual(await db.unindexedImages(), []);
  const reopened = new GrammarStore(path);
  await reopened.saveSection(
    entry,
    {
      ...(await reopened.section(section.id)),
      sourceNote: "A1-02",
      sourceHash: nextHash,
    },
    section.id,
  );
  assert.equal((await reopened.section(section.id)).sourceNote, "A1-02");
  assert.equal((await reopened.imageMatches(nextHash))[0].id, section.id);
  assert.ok(
    (await reopened.imageMatches(hash)).some(
      (match) => match.id === section.id,
    ),
  );
  await reopened.saveSection(
    entry,
    { ...(await reopened.section(section.id)), sourceNote: "" },
    section.id,
  );
  assert.equal((await reopened.section(section.id)).sourceNote, "");
});

test("manual sibling order persists, stays scoped, and matches the hierarchy", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "grammar-order-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const db = new GrammarStore(path);
  const a = await db.saveCategory("A", null);
  const b = await db.saveCategory("B", null);
  const nested = await db.saveCategory("Nested", a);
  assert.equal(await db.moveSibling("category", nested, -1), undefined);
  assert.equal(await db.moveSibling("category", b, -1), 0);
  assert.deepEqual(
    (await db.categories(null)).map((x) => x.id),
    [b, a],
  );
  const alpha = await db.saveEntry({
    title: "Alpha",
    category: b,
    aliases: "",
  });
  const beta = await db.saveEntry({ title: "Beta", category: b, aliases: "" });
  assert.equal(await db.moveSibling("entry", alpha, 1), 0);
  const s = (title: string) => ({
    title,
    image: "",
    source: "",
    document: rule("Example rule"),
  });
  const first = await db.saveSection(beta, s("First"));
  const second = await db.saveSection(beta, s("Second"));
  assert.equal(await db.moveSibling("section", second, -1), 0);
  const reopened = new GrammarStore(path);
  assert.deepEqual(
    (await reopened.search("", b)).map((x) => x.id),
    [beta, alpha],
  );
  assert.deepEqual(
    (await reopened.sections(beta, 0)).map((x) => x.id),
    [second, first],
  );
  assert.deepEqual(
    (await reopened.hierarchy(b)).map((x) => x.title),
    ["Beta", "Second", "First", "Alpha"],
  );
  assert.deepEqual(
    (await reopened.search("a", b)).filter((x) => !x.section).map((x) => x.id),
    [alpha, beta],
  );
  await reopened.saveCategory("B", a, b);
  assert.deepEqual(
    (await reopened.categories(a)).map((x) => x.id),
    [b, nested],
  );
});

test("manual section ordering crosses the page boundary", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "grammar-order-page-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const db = new GrammarStore(path);
  const entry = await db.saveEntry({
    title: "Entry",
    category: null,
    aliases: "",
  });
  const ids = [];
  for (let i = 0; i <= PAGE; i++) {
    ids.push(
      await db.saveSection(entry, {
        title: String(i),
        image: "",
        source: "",
        document: rule("Rule"),
      }),
    );
  }
  assert.equal(await db.moveSibling("section", ids[PAGE - 1], 1), 1);
  assert.equal((await db.sections(entry, 1))[0].id, ids[PAGE - 1]);
  assert.equal(await db.moveSibling("section", ids[PAGE - 1], 1), undefined);
  assert.equal(await db.moveSibling("section", ids[PAGE - 1], -1), 0);
  assert.equal((await db.sections(entry, 0))[PAGE - 1].id, ids[PAGE - 1]);
});

test("structured sections round-trip, index translations, and reject invalid edits atomically", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "grammar-document-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const db = new GrammarStore(path);
  const document = {
    version: 1,
    blocks: [
      {
        kind: "rule",
        title: "Same title",
        text: "First rule",
        examples: [{ fr: "J’y vais.", zh: "我去那里。" }],
      },
      {
        kind: "comparison",
        title: "Same title",
        table: {
          headers: ["Negative", "Affirmative"],
          rows: [
            [
              { fr: "Je ne viens pas.", zh: "我不来。" },
              { fr: "Je viens.", zh: "我来。" },
            ],
          ],
        },
      },
    ],
  } as const;
  const content = JSON.parse(JSON.stringify(document));
  const entry = await db.saveEntry(
    { title: "Grammar fixture", aliases: "", category: null },
    undefined,
    {
      title: "Section",
      image: "",
      source: "",
      document: content,
    },
  );
  const columns = JSON.parse(
    await sqlite(db.path, "PRAGMA table_info(section);", false, "json"),
  ) as { name: string }[];
  assert.deepEqual(
    columns.map((c) => c.name),
    [
      "id",
      "entry",
      "title",
      "document",
      "image",
      "source",
      "search_text",
      "search_key",
    ],
  );
  const id = (await db.sections(entry, 0))[0].id;
  const saved = await new GrammarStore(path).section(id);
  assert.deepEqual(saved.document, document);
  assert.equal((await db.search("我去那里", undefined))[0].section, id);
  assert.equal((await db.search("je ne viens pas", undefined))[0].section, id);
  await assert.rejects(
    db.saveSection(
      entry,
      { ...saved, document: { version: 1, blocks: [] } },
      id,
    ),
    /Invalid grammar document/,
  );
  assert.deepEqual((await db.section(id)).document, document);
});

test("grammar hierarchy starts at the selected category and bounds its recursive output", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "grammar-hierarchy-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const db = new GrammarStore(path);
  const category = await db.saveCategory("Pronouns", null);
  const nested = await db.saveCategory("Objects", category);
  await db.saveCategory("Unrelated", null);
  await db.saveEntry(
    { title: "en", aliases: "", category: nested },
    undefined,
    {
      title: "Quantity",
      document: rule("Keep the number."),
      image: "",
      source: "",
    },
  );
  assert.deepEqual(await db.hierarchy(category), [
    { title: "Objects", kind: "category", depth: 0 },
    { title: "en", kind: "entry", depth: 1 },
    { title: "Quantity", kind: "section", depth: 2 },
  ]);
  assert.deepEqual(
    (await db.hierarchy(null)).map(({ title }) => title),
    ["Pronouns", "Objects", "en", "Quantity", "Unrelated"],
  );
  for (let index = 0; index < 121; index++) {
    await db.saveEntry({ title: "Fixture " + index, aliases: "", category });
  }
  assert.equal((await db.hierarchy(category)).length, 121);
});

test("grammar search finds accents, apostrophes, Chinese titles and example sections", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "grammar-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const db = new GrammarStore(path);
  const pronouns = await db.saveCategory("代词", null);
  const objects = await db.saveCategory("宾语代词", pronouns);
  const entry = await db.saveEntry({
    title: "副代词 en",
    aliases: "en, pronom adverbial",
    category: pronouns,
  });
  const section = await db.saveSection(entry, {
    title: "数量保留",
    document: rule("代替名词，数量保留。", [{ fr: "J’en ai déjà trois." }]),
    image: "",
    source: "A2/24.png",
  });
  assert.equal((await db.search("代词", undefined))[0]?.id, entry);
  assert.equal((await db.search("en", undefined))[0]?.section, null);
  assert.equal(
    (await db.search("j'en ai deja trois", undefined))[0]?.section,
    section,
  );
  assert.equal((await db.search("数量", undefined))[0]?.section, section);
  await assert.rejects(
    db.saveCategory("代词", objects, pronouns),
    /descendants/,
  );
  await db.saveEntry({ ...(await db.entry(entry)), category: objects }, entry);
  assert.equal((await db.search("", pronouns)).length, 0);
  assert.equal((await db.search("", objects))[0]?.id, entry);
  assert.equal((await new GrammarStore(path).section(section)).entry, entry);
  assert.equal((await db.section(section)).source, "A2/24.png");
  await db.bindReading("fixture-reading-key", entry, section);
  const saved = await db.section(section);
  const image = "00000000-0000-4000-8000-000000000001.png";
  await db.saveSection(entry, { ...saved, image }, section);
  const retained = await db.section(section);
  await db.saveSection(
    entry,
    { ...retained, document: rule("Revised rule.") },
    section,
  );
  const reopened = new GrammarStore(path);
  assert.deepEqual(await reopened.section(section), {
    ...retained,
    document: rule("Revised rule."),
  });
  assert.equal(
    (await reopened.readingLinks(["fixture-reading-key"]))[0]?.section,
    section,
  );
  const other = await db.saveEntry({
    title: "y",
    aliases: "",
    category: objects,
  });
  await assert.rejects(
    db.bindReading("fixture-reading-key", other, section),
    /does not belong/,
  );
  await db.bindReading("fixture-reading-key", "");
  assert.equal(
    (await reopened.readingLinks(["fixture-reading-key"])).length,
    0,
  );
});

test("grammar pages are bounded and cross-links are symmetric and removable", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "grammar-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const db = new GrammarStore(path);
  const ids: string[] = [];
  for (let n = 0; n < PAGE + 2; n++)
    ids.push(
      await db.saveEntry({
        title: `Rule ${String(n).padStart(2, "0")}`,
        aliases: "",
        category: null,
      }),
    );
  assert.equal((await db.search("Rule", undefined)).length, PAGE + 1);
  assert.equal((await db.search("Rule", undefined, 1)).length, 2);
  await db.link(ids[0], ids[1]);
  await db.link(ids[1], ids[0]);
  assert.equal((await db.related(ids[0], 0)).length, 1);
  assert.equal((await db.related(ids[1], 0))[0]?.id, ids[0]);
  await db.link(ids[1], ids[0], true);
  assert.equal((await db.related(ids[0], 0)).length, 0);
});

test("new entry and first section save together or not at all", async (t) => {
  const path = await mkdtemp(join(tmpdir(), "grammar-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const db = new GrammarStore(path);
  const values = { title: "Negation", aliases: "ne pas", category: null };
  const section = {
    title: "Examples",
    document: rule(""),
    image: "",
    source: "",
  };
  await assert.rejects(
    db.saveEntry(values, undefined, section),
    /Invalid grammar document/,
  );
  assert.equal((await db.search("", undefined)).length, 0);
  const id = await db.saveEntry(values, undefined, {
    ...section,
    document: rule("", [{ fr: "Je ne parle pas." }]),
  });
  assert.equal((await db.sections(id, 0)).length, 1);
});
