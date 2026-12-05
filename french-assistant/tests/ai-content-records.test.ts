import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyLibrary, validateLibrary } from "../src/core/model";
import { saveAI } from "../src/ai/save";
import { parseCandidates, instruction } from "../src/ai/core";
import {
  COLLOCATION_PAGE_SIZE,
  Store,
  readSQLiteBackup,
  sqlite,
} from "../src/core/sqlite";
import { baseline, makeDelta, applyDelta } from "../src/core/delta";
const sense = { pos: "n.m.", ipa: "a.mi", zh: "朋友", en: "friend" };
const collocation = {
  pattern: "un ami proche",
  meaning: "亲密的朋友",
  preposition: "",
  french: "C'est un ami proche.",
  translation: "这是一位亲密的朋友。",
};
test("structured collocations retain IDs, target sense and legacy notes", async () => {
  const root = await mkdtemp(join(tmpdir(), "fv-content-"));
  try {
    const lib = emptyLibrary();
    saveAI(lib, {
      spelling: "ami",
      task: "senses",
      items: [sense],
      targets: [],
      provider: "gemini",
      model: "test-model",
    });
    const w = lib.words[0];
    assert.equal(w.senses[0].source?.kind, "ai");
    assert.equal(w.senses[0].source?.model, "test-model");
    w.collocations = "Legacy Markdown";
    w.notes = "Keep notes";
    const before = structuredClone(lib);
    const options = {
      word: structuredClone(w),
      spelling: "ami",
      task: "collocations" as const,
      items: parseCandidates(
        JSON.stringify({ items: [collocation] }),
        "collocations",
      ),
      targets: [],
      senseId: w.senses[0].id,
    };
    saveAI(lib, options);
    const id = w.collocationEntries![0].id;
    saveAI(lib, { ...options, word: structuredClone(w) });
    assert.equal(w.collocationEntries!.length, 1);
    assert.equal(w.collocationEntries![0].id, id);
    assert.equal(w.collocationEntries![0].senseId, w.senses[0].id);
    assert.equal(w.notes, "Keep notes");
    assert.equal(w.collocations, "Legacy Markdown");
    lib.revision = before.revision + 1;
    validateLibrary(lib);
    assert.deepEqual(applyDelta(before, makeDelta(baseline(before), lib)), lib);
    const db = new Store(root);
    await db.mutate((l) => {
      l.words = structuredClone(lib.words);
    });
    await db.exportSQLite(join(root, "snapshot.sqlite"));
    assert.deepEqual(
      (await readSQLiteBackup(await readFile(join(root, "snapshot.sqlite"))))
        .words,
      JSON.parse(JSON.stringify(lib.words)),
    );
    const invalid = structuredClone(lib);
    invalid.words[0].collocationEntries![0].source.kind = "bad" as "ai";
    assert.throws(() => validateLibrary(invalid));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("collocation browsing counts and pages only active structured records", async () => {
  const root = await mkdtemp(join(tmpdir(), "fv-collocations-"));
  try {
    const db = new Store(root);
    await db.mutate((lib) => {
      for (const spelling of [
        "zèle",
        "tenir",
        "Écouter",
        "legacy",
        "archived",
      ]) {
        saveAI(lib, {
          spelling,
          task: "senses",
          items: [sense],
          targets: [],
        });
      }
      for (const w of lib.words) {
        if (w.word === "legacy") {
          w.collocations = "Legacy text";
          continue;
        }
        w.archived = w.word === "archived";
        const entries = w.word === "tenir" ? COLLOCATION_PAGE_SIZE + 2 : 1;
        const verbId = "verb-sense";
        if (w.word === "tenir")
          w.senses.push({ ...w.senses[0], id: verbId, pos: "V.t.ind." });
        w.collocationEntries = Array.from({ length: entries }, (_, i) => ({
          ...collocation,
          id: String(i),
          senseId: i === 1 ? undefined : i > 1 ? verbId : w.senses[0].id,
          pattern: `${w.word} ${i}`,
          meaning: i === 1 ? "百分比 100%" : collocation.meaning,
          source: { kind: "import", at: w.createdAt },
          createdAt: w.createdAt,
        }));
      }
    });

    const first = await db.loadCollocationPage("", 0);
    const next = await db.loadCollocationPage("", 1);
    assert.equal(first.totalWords, 3);
    assert.equal(first.totalCollocations, COLLOCATION_PAGE_SIZE + 4);
    assert.equal(first.matchingWords, 3);
    assert.equal(first.rows.length, COLLOCATION_PAGE_SIZE);
    assert.equal(next.rows.length, 4);
    assert.equal(
      new Set([...first.rows, ...next.rows].map((r) => `${r.wordId}:${r.id}`))
        .size,
      COLLOCATION_PAGE_SIZE + 4,
    );
    const filtered = await db.loadCollocationPage("tenir", 1);
    assert.equal(filtered.matchingWords, 1);
    assert.equal(filtered.matchingCollocations, COLLOCATION_PAGE_SIZE + 2);
    assert.equal(filtered.totalWords, 3);
    assert.deepEqual(
      filtered.rows.map((r) => r.id),
      [String(COLLOCATION_PAGE_SIZE), String(COLLOCATION_PAGE_SIZE + 1)],
    );
    const verbs = await db.loadCollocationPage(
      "tenir",
      0,
      "alphabetical",
      undefined,
      "verb",
    );
    assert.equal(verbs.totalCollocations, COLLOCATION_PAGE_SIZE + 4);
    assert.equal(verbs.matchingWords, 1);
    assert.equal(verbs.matchingCollocations, COLLOCATION_PAGE_SIZE);
    assert.equal(verbs.rows.length, COLLOCATION_PAGE_SIZE);
    assert.ok(verbs.rows.every((row) => row.senseId === "verb-sense"));
    assert.equal(
      (
        await db.loadCollocationPage(
          "tenir",
          1,
          "alphabetical",
          undefined,
          "verb",
        )
      ).rows.length,
      0,
    );
    const nouns = await db.loadCollocationPage(
      "tenir",
      0,
      "alphabetical",
      undefined,
      "noun",
    );
    assert.deepEqual(
      nouns.rows.map((row) => row.id),
      ["0"],
    );
    const accented = await db.loadCollocationPage("ecouter", 0);
    assert.equal(accented.rows[0].word, "Écouter");
    assert.equal(accented.rows[0].zh, sense.zh);
    assert.equal(accented.rows[0].translation, collocation.translation);
    const literal = await db.loadCollocationPage("100%", 0);
    assert.equal(literal.matchingCollocations, 1);
    assert.equal(literal.rows[0].senseId, null);
    for (const query of ["archived", "legacy", "' OR 1=1 --"]) {
      const empty = await db.loadCollocationPage(query, 0);
      assert.equal(empty.matchingWords, 0);
      assert.deepEqual(empty.rows, []);
    }
    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(
      db.loadCollocationPage("", 0, "recent", cancelled.signal),
      { name: "AbortError" },
    );

    const beforeViews = await db.load(false);
    const getId = (word: string) =>
      beforeViews.words.find((entry) => entry.word === word)!.id;
    const z = getId("zèle");
    const tenir = getId("tenir");
    await db.recordCollocationView(z, "0");
    await db.recordCollocationView(z, "0");
    await db.recordCollocationView(tenir, "0");
    await db.recordCollocationView(tenir, "missing");
    await db.recordCollocationView(getId("archived"), "0");
    await db.recordCollocationView(getId("legacy"), "0");
    assert.deepEqual(await db.load(false), beforeViews);

    const stats = JSON.parse(
      await sqlite(
        db.path,
        "SELECT view_count AS count FROM collocation_word_views ORDER BY view_count;",
        true,
      ),
    );
    assert.deepEqual(stats, [{ count: 1 }, { count: 2 }]);
    // Fix distinct timestamps so the ordering assertion is independent of clock resolution.
    await sqlite(
      db.path,
      "UPDATE collocation_word_views SET viewed_at=printf('%02d', 10-view_count);",
    );

    const reopened = new Store(root);
    const recent = await reopened.loadCollocationPage("", 0);
    const frequent = await reopened.loadCollocationPage("", 0, "frequent");
    const alphabetical = await reopened.loadCollocationPage(
      "",
      0,
      "alphabetical",
    );
    assert.equal(recent.rows[0].wordId, tenir);
    assert.deepEqual(
      [...new Set(frequent.rows.map((row) => row.wordId))],
      [z, tenir],
    );
    assert.equal(alphabetical.rows[0].wordId, first.rows[0].wordId);
    const secondFrequent = await reopened.loadCollocationPage(
      "",
      1,
      "frequent",
    );
    assert.equal(
      new Set(
        [...frequent.rows, ...secondFrequent.rows].map(
          (row) => `${row.wordId}:${row.id}`,
        ),
      ).size,
      COLLOCATION_PAGE_SIZE + 4,
    );
    assert.equal(
      (await reopened.loadCollocationPage("zèle", 0, "recent")).rows[0].wordId,
      z,
    );

    const portable = await db.exportSQLite(join(root, "portable.sqlite"));
    assert.equal(
      await sqlite(
        portable,
        "SELECT name FROM sqlite_master WHERE name='collocation_word_views';",
        true,
      ),
      "",
    );
    assert.equal(
      (await readSQLiteBackup(await readFile(portable))).words.length,
      beforeViews.words.length,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("mnemonic prompt requests brief cues and collocations require structured fields", () => {
  const prompt = instruction("mnemonic");
  assert.doesNotMatch(prompt, /with French examples/);
  assert.ok(
    prompt.includes(
      "Return only 1–2 extremely short mnemonic cues in Chinese, each one or two short sentences (at most 100 Chinese characters). Choose the most useful connection from morphology, word family, semantic links, words similar in spelling, sound, or meaning, or an already-known anecdote. Do not give a survey or long explanations. Do not include usage examples, whether sentences or phrases. Label folklore or disputed origins briefly. Do not invent stories or URLs; omit stories when none is known.",
    ),
  );
  assert.throws(() =>
    parseCandidates('{"items":[{"text":"Old Markdown"}]}', "collocations"),
  );
});
