import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sqlite } from "../src/core/sqlite";
import {
  ANALYSIS_HISTORY_FILENAME,
  ReadingHistory,
} from "../src/ai/reading-history";
import { indexTree, compareNodes } from "../src/ai/collection-library";
import {
  verifyOriginal,
  alignPastedParagraphs,
  sentencePage,
  sentenceIndex,
  moveSentence,
  paragraphContext,
  renderText,
  validateText,
} from "../src/ai/collection-text";
import { parseCandidates } from "../src/ai/core";
import {
  backupReadings,
  readingBackupName,
  listRemoteTexts,
  restoreReadings,
  textFile,
  deleteTextBackup,
} from "../src/ai/reading-backup";

const folder = (id: string, parent = "") => ({
  id,
  name: id,
  parent,
  position: 0,
  folder: true,
});
const doc = parseCandidates(
  JSON.stringify({
    sentences: [
      { original: "Il est là.", translation: "他在这里。", start: "paragraph" },
      { original: "Oui !", translation: "对！", start: "continue" },
      { original: "L’été.", translation: "夏天。", start: "heading" },
    ],
  }),
  "collection-text",
)[0].collectionText!;
test("collection text preserves spelling, punctuation, order and natural paragraphs", () => {
  verifyOriginal("Il est\nlà. Oui !\nL’été.", doc);
  for (const s of [
    "Il est la. Oui ! L’été.",
    "Oui ! Il est là. L’été.",
    "Il est là. Oui !",
    "Il est là. Oui ! L'été.",
  ])
    assert.throws(() => verifyOriginal(s, doc));
  assert.deepEqual(validateText(JSON.parse(JSON.stringify(doc))), doc);
  assert.throws(() =>
    validateText({ ...doc, sentences: [doc.sentences[0], doc.sentences[0]] }),
  );
  assert.equal(renderText(doc).original, "Il est là. Oui !\n\nL’été.");
  assert.equal(
    renderText(doc).markdown,
    "Il est là. Oui !\n\n他在这里。对！\n\n## L’été.\n\n夏天。",
  );
  assert.ok(!renderText(doc, "original").markdown.includes("夏天"));
  assert.match(renderText(doc, "separate").markdown, /L’été\.[\s\S]+他/);
});
test("collection directories enforce depth, cycles, natural order and recursive counts", () => {
  const levels = Array.from({ length: 5 }, (_, i) =>
    folder(String(i), i ? String(i - 1) : ""),
  );
  assert.equal(
    indexTree([
      ...levels,
      { ...folder("leaf", "4"), folder: false },
    ]).counts.get("0"),
    1,
  );
  assert.throws(() => indexTree([...levels, folder("5", "4")]));
  assert.throws(() => indexTree([folder("a", "b"), folder("b", "a")]));
  assert.ok(compareNodes(folder("unit2"), folder("unit10")) < 0);
});
test("scoped collection names, guarded text edits and missing-only directory and text restore", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "collection-text-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = new ReadingHistory(join(root, "db")),
    fresh = new ReadingHistory(join(root, "fresh"));
  await db.library.change((nodes) =>
    nodes.push(folder("book"), folder("unit", "book"), folder("empty")),
  );
  const one = await db.createCollection("Document A", "unit");
  const two = await db.createCollection("Document A", "book");
  await assert.rejects(db.createCollection("document a", "unit"));
  await db.renameCollection(two.id, "Document A");
  await assert.rejects(
    db.library.change((nodes) => {
      nodes.find((n) => n.id === two.id)!.parent = "unit";
    }),
  );
  assert.equal((await db.library.tree()).counts.get("book"), 2);
  const revision = await db.library.save(one.id, doc);
  await assert.rejects(db.library.save(one.id, doc));
  await assert.rejects(db.library.save(one.id, doc, "old"));
  assert.deepEqual((await db.library.read(one.id))?.document, doc);
  const { config, files, uploads } = mockWebDAV(t);
  assert.equal((await backupReadings(db, config)).failed, 0);
  assert.equal(files.size, 2);
  assert.equal((await backupReadings(db, config)).uploaded, 0);
  assert.equal(uploads(), 2);
  assert.equal((await restoreReadings(fresh, config)).restored, 1);
  assert.deepEqual(
    (await fresh.library.tree()).nodes,
    (await db.library.tree()).nodes,
  );
  const restored = await fresh.library.read(one.id);
  assert.deepEqual(restored?.document, doc);
  await fresh.library.save(
    one.id,
    { ...doc, sentences: doc.sentences.slice(0, 1) },
    restored!.revision,
  );
  assert.equal((await restoreReadings(fresh, config)).skipped, 1);
  assert.equal(
    (await fresh.library.read(one.id))?.document.sentences.length,
    1,
  );
  assert.equal((await backupReadings(fresh, config)).uploaded, 1);
  await assert.rejects(deleteTextBackup(db, config, one.id));
  await deleteTextBackup(fresh, config, one.id);
  await db.library.remove(one.id, revision, textFile(one.id));
  assert.equal(await db.library.read(one.id), undefined);
  assert.equal(files.size, 1);
});

function mockWebDAV(t: import("node:test").TestContext) {
  const config = {
    url: "https://test.example.test/dav/",
    username: "test",
    password: "fixture",
  };
  const files = new Map<string, { body: string; etag: string }>();
  let v = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const name = new URL(url).pathname,
      old = files.get(name),
      headers = new Headers(init.headers);
    if (init.method === "MKCOL") return new Response(null, { status: 201 });
    if (init.method === "PROPFIND")
      return new Response(
        "<multistatus>" +
          [...files.keys()]
            .map(
              (path) =>
                "<response><href>" +
                path +
                "</href><getcontentlength>123</getcontentlength></response>",
            )
            .join("") +
          "</multistatus>",
        { status: 207 },
      );
    if (init.method === "PUT" || init.method === "DELETE") {
      if (
        old
          ? headers.get("If-Match") !== old.etag
          : headers.get("If-None-Match") !== "*"
      )
        return new Response(null, { status: 412 });
      if (init.method === "DELETE") files.delete(name);
      else files.set(name, { body: String(init.body), etag: '"v' + ++v + '"' });
      return new Response(null, { status: 204 });
    }
    return old
      ? new Response(old.body, { headers: { etag: old.etag } })
      : new Response(null, { status: 404 });
  });

  return { config, files, uploads: () => v };
}
const source = {
  text: "Bonjour !",
  analysis: {
    translation: "你好！",
    sentenceTranslations: ["你好！"],
    grammar: [],
    vocabulary: [],
    collocations: [],
  },
  provider: "fixture",
  model: "test",
};
const base = "/dav/analysis-history/v1/";
test("a broken directory never cancels independent recovery, including old files without paths", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "directory-recovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { config, files } = mockWebDAV(t);
  const db = new ReadingHistory(join(root, "source"));
  await db.library.change((nodes) => nodes.push(folder("books")));
  const collection = await db.createCollection("Chapter", "books");
  const reading = await db.save({ ...source, collection });
  const inbox = await db.save(source);
  await db.library.save(collection.id, doc);
  assert.equal((await backupReadings(db, config)).failed, 0);
  const directory = base + "collections.json",
    file = base + textFile(collection.id);
  const index = files.get(directory)!;
  files.set(directory, { body: "{", etag: '"broken"' });
  assert.equal((await listRemoteTexts(config)).length, 1);
  const recovery = new ReadingHistory(join(root, "recovery"));
  assert.deepEqual(await restoreReadings(recovery, config), {
    restored: 3,
    skipped: 0,
    failed: 1,
  });
  assert.equal(
    (await recovery.library.tree()).paths.get(collection.id),
    "books",
  );
  assert.deepEqual((await recovery.library.read(collection.id))?.document, doc);
  assert.equal((await recovery.read(inbox.id)).text, source.text);
  assert.equal((await recovery.read(reading.id)).collection?.id, collection.id);
  files.delete(directory);
  files.set(file, {
    body: JSON.stringify({ id: collection.id, document: doc }),
    etag: '"old"',
  });
  const legacy = new ReadingHistory(join(root, "legacy"));
  assert.equal((await restoreReadings(legacy, config)).failed, 0);
  assert.deepEqual((await legacy.library.read(collection.id))?.document, doc);
  assert.equal((await legacy.library.tree()).paths.get(collection.id), "");
  files.set(directory, index);
  const renamed = new ReadingHistory(join(root, "renamed"));
  await renamed.library.change(
    (nodes) =>
      nodes.push({
        ...folder(collection.id),
        folder: false,
        name: "Edited here",
      }),
    true,
  );
  await restoreReadings(renamed, config);
  assert.equal(
    (await renamed.read(reading.id)).collection?.name,
    "Edited here",
  );
  assert.equal((await renamed.collection(collection.id))?.name, "Edited here");
  assert.ok(files.has(base + readingBackupName(reading.id)));
});
test("directory conflicts preserve local data, restore unrelated entries, and do not block independent text updates", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "directory-conflict-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { config, files } = mockWebDAV(t);
  const db = new ReadingHistory(join(root, "source"));
  await db.library.change((nodes) => nodes.push(folder("one"), folder("two")));
  const a = await db.createCollection("A", "one");
  const b = await db.createCollection("B", "two");
  await db.library.save(a.id, doc);
  const revision = await db.library.save(b.id, doc);
  await backupReadings(db, config);
  const local = new ReadingHistory(join(root, "local"));
  await local.library.change((nodes) =>
    nodes.push({ ...folder("different"), name: "one" }),
  );
  const restored = await restoreReadings(local, config);
  assert.ok(restored.failed > 0);
  assert.equal((await local.library.tree()).index.has("different"), true);
  assert.equal(await local.collection(a.id), undefined);
  assert.deepEqual((await local.library.read(b.id))?.document, doc);
  const directory = base + "collections.json";
  const before = files.get(base + textFile(a.id));
  await db.library.change((nodes) => {
    nodes.find((n) => n.id === "one")!.name = "Renamed";
  });
  await backupReadings(db, config);
  assert.equal(files.get(base + textFile(a.id)), before);
  assert.ok(
    (await listRemoteTexts(config)).some((f) => f.title === "Renamed / A"),
  );
  const fresh = new ReadingHistory(join(root, "fresh"));
  await restoreReadings(fresh, config);
  assert.equal((await fresh.library.tree()).paths.get(a.id), "Renamed");
  const remote = { ...files.get(directory)!, etag: '"another-device"' };
  files.set(directory, remote);
  await db.library.change((nodes) => nodes.push(folder("three")));
  await db.library.save(
    b.id,
    { ...doc, sentences: doc.sentences.slice(0, 1) },
    revision,
  );
  const result = await backupReadings(db, config);
  assert.equal(result.failed, 1);
  assert.equal(result.uploaded, 1);
  assert.equal(files.get(directory), remote);
});
test("legacy collections stay accessible and legacy restores cannot introduce new root collisions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "legacy-folders-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await sqlite(
    join(root, ANALYSIS_HISTORY_FILENAME),
    `CREATE TABLE analysis_collections(id TEXT PRIMARY KEY,name TEXT NOT NULL,search TEXT NOT NULL,used TEXT NOT NULL);
INSERT INTO analysis_collections VALUES('old-a','Title','title',''),('old-b','Title','title','');`,
  );
  const db = new ReadingHistory(root);
  assert.equal((await db.library.tree()).nodes.length, 2);
  await db.library.change((nodes) => nodes.push(folder("book")));
  await db.library.change((nodes) => {
    nodes.find((n) => n.id === "old-a")!.parent = "book";
  });
  await assert.rejects(
    db.save({ ...source, collection: { id: "conflict", name: "Title" } }),
  );
  assert.equal(await db.collection("conflict"), undefined);
  await assert.rejects(
    db.save({ ...source, collection: { id: "book", name: "Other" } }),
  );
  assert.equal((await db.library.tree()).nodes.length, 3);
  assert.equal((await db.page("", "recent", 0)).rows.length, 0);
});

test("OCR paragraphs and sentence boundaries survive preview and persistence independently", () => {
  const raw = JSON.stringify({
    paragraphs: [
      { type: "heading", sentences: [doc.sentences[2]] },
      { type: "paragraph", sentences: [doc.sentences[0], doc.sentences[1]] },
      {
        type: "paragraph",
        sentences: [{ original: "Il repart.", translation: "他又走了。" }],
      },
    ],
  });
  const draft = parseCandidates(raw, "collection-image")[0].collectionText!;
  assert.deepEqual(
    draft.sentences.map((p) => p.start),
    ["heading", "paragraph", "continue", "paragraph"],
  );
  assert.equal(
    renderText(draft).markdown,
    "## L’été.\n\n夏天。\n\nIl est là. Oui !\n\n他在这里。对！\n\nIl repart.\n\n他又走了。",
  );
  assert.deepEqual(validateText(JSON.parse(JSON.stringify(draft))), draft);
  assert.throws(() =>
    parseCandidates(
      '{"paragraphs":[{"type":"paragraph","sentences":[]}]}',
      "collection-image",
    ),
  );
});

test("pasted paragraphs retain blank lines and separate sentence IDs even with flattened model output", () => {
  const flat = {
    ...doc,
    sentences: doc.sentences.map((p) => ({
      ...p,
      start: "paragraph" as const,
    })),
  };
  const input = "Il est là. Oui !\r\n\r\nL’été.";
  const aligned = alignPastedParagraphs(input, flat);
  assert.deepEqual(
    aligned.sentences.map((p) => p.start),
    ["paragraph", "continue", "paragraph"],
  );
  assert.deepEqual(
    aligned.sentences.map((p) => p.id),
    flat.sentences.map((p) => p.id),
  );
  assert.equal(renderText(aligned).original, "Il est là. Oui !\n\nL’été.");
  assert.equal(
    alignPastedParagraphs(input, {
      ...aligned,
      sentences: aligned.sentences.map((p, i) =>
        i ? { ...p, start: "continue" } : p,
      ),
    }).sentences[2].start,
    "paragraph",
  );
  assert.throws(() => alignPastedParagraphs("Il est ici. Oui ! L’été.", flat));
});

test("live cursor wins over stale storage on reopen, arrows and page changes", () => {
  const rows = Array.from({ length: 65 }, (_, i) => ({
    ...doc.sentences[0],
    id: String(i),
  }));
  assert.equal(sentencePage(rows, undefined, undefined, "36").current, 1);
  for (const id of ["37", "38", "37", "36", "35"]) {
    assert.equal(sentencePage(rows, undefined, id, "36").selected, id);
  }
  assert.equal(sentencePage(rows, 2, "60", "36").selected, "60");
  assert.equal(sentencePage(rows, undefined, undefined, "gone").selected, "0");
  assert.equal(sentencePage([], 0, undefined).selected, undefined);
});

test("sentence focus decorates only reading Markdown and leaves clean copies and paragraphs intact", () => {
  const clean = renderText(doc);
  const focus = {
    id: doc.sentences[1].id,
    analyzed: new Set([doc.sentences[0].original]),
  };
  for (const layout of ["interleaved", "separate", "original"] as const) {
    const marked = renderText(doc, layout, focus);
    assert.ok(marked.markdown.includes("Il est là. ✓ **▸ Oui !**"));
    assert.equal(marked.markdown.includes("**对！**"), layout !== "original");
    assert.doesNotMatch(marked.markdown, /^> /m);
    assert.equal(marked.original, clean.original);
    assert.equal(marked.bilingual, clean.bilingual);
    assert.equal(marked.translation, clean.translation);
  }
  assert.doesNotMatch(renderText(doc).markdown, /✓|▸|^> /m);
  assert.deepEqual(
    validateText({
      version: 1,
      passages: doc.sentences,
    } as unknown as typeof doc),
    doc,
  );
});
test("sentence navigation wraps both ways and stays on a single sentence", () => {
  assert.equal(moveSentence(2, 1, 3), 0);
  assert.equal(moveSentence(0, -1, 3), 2);
  assert.equal(moveSentence(1, 1, 3), 2);
  assert.equal(moveSentence(1, -1, 3), 0);
  assert.equal(moveSentence(0, 1, 1), 0);
  assert.equal(moveSentence(0, -1, 1), 0);
});
test("follow requires a second move in the same direction to wrap", () => {
  for (const direction of [1, -1] as const) {
    const end = direction === 1 ? 2 : 0;
    const opposite = direction === 1 ? -1 : 1;
    assert.equal(moveSentence(end, direction, 3, true), undefined);
    assert.equal(moveSentence(end, direction, 3, true, opposite), undefined);
    assert.equal(moveSentence(end, direction, 3, true, direction), 2 - end);
    assert.equal(moveSentence(end, opposite, 3, true, direction), 1);
    assert.equal(moveSentence(0, direction, 1, true), 0);
  }
});
test("sentence focus resumes by ID and keeps every paragraph while moving", () => {
  const sentences = Array.from({ length: 2000 }, (_, i) => ({
    ...doc.sentences[0],
    id: String(i),
    original: i === 150 ? "é".repeat(1500) : "Il arrive.",
  }));
  const text = { ...doc, sentences };
  assert.equal(sentenceIndex(text, undefined, 1), 0);
  assert.equal(sentenceIndex(text, undefined, -1), 1999);
  for (const direction of [1, -1] as const) {
    const resumed = sentenceIndex(text, "150", direction);
    assert.equal(resumed, 150);
    assert.equal(
      moveSentence(resumed, direction, sentences.length),
      150 + direction,
    );
    assert.equal(
      sentenceIndex(text, "removed", direction),
      direction === 1 ? 0 : 1999,
    );
  }
  for (const index of [0, 1, 149, 150, 151, 1999]) {
    const output = renderText(text, "interleaved", { id: sentences[index].id });
    assert.equal(
      output.markdown
        .replace("**▸ ", "")
        .replace("**", "")
        .replace(" **", "")
        .replace("** ", ""),
      renderText(text).markdown,
    );
    assert.equal(output.markdown.match(/▸/g)?.length, 1);
  }
});
test("follow keeps a stable paragraph through its last sentence and bounds long neighbors", () => {
  const sentences = [
    { ...doc.sentences[0], id: "before", original: "a".repeat(2000) + " Fin." },
    ...doc.sentences.slice(0, 2),
    {
      ...doc.sentences[0],
      id: "after",
      original: "Début. " + "b".repeat(2000),
    },
  ];
  const text = { ...doc, sentences };
  const saved = JSON.stringify(text);
  for (const layout of ["interleaved", "separate", "original"] as const) {
    const window = paragraphContext(text, 2, layout);
    assert.deepEqual(window, paragraphContext(text, 1, layout));
    assert.equal(window.anchor, sentences[1].id);
    const visible = window.document.sentences;
    assert.deepEqual(visible.slice(1, 3), sentences.slice(1, 3));
    assert.match(visible[0].original, /^…a+ Fin\.$/);
    assert.match(visible[3].original, /^Début\. b+…$/);
    assert.match(
      renderText(window.document, layout, { id: sentences[2].id }).markdown,
      /Il est là\. \*\*▸ Oui !\*\*/,
    );
    const first = paragraphContext(text, 0, layout);
    const last = paragraphContext(text, 3, layout);
    assert.equal(first.anchor, "before");
    assert.equal(last.anchor, "after");
    assert.deepEqual(first.document.sentences[0], sentences[0]);
    assert.deepEqual(last.document.sentences.at(-1), sentences[3]);
  }
  assert.equal(JSON.stringify(text), saved);
});
test("analysis checkmarks are scoped to the collection and disappear after deletion", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sentence-focus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = new ReadingHistory(root);
  const a = await db.createCollection("A"),
    b = await db.createCollection("B");
  const record = await db.save({ ...source, collection: a });
  assert.deepEqual(
    await db.sentenceMatches(a.id, [source.text, "Autre"]),
    new Set([source.text]),
  );
  assert.equal((await db.sentenceMatches(b.id, [source.text])).size, 0);
  await db.deleteAnalysis(record.id);
  assert.equal((await db.sentenceMatches(a.id, [source.text])).size, 0);
});
