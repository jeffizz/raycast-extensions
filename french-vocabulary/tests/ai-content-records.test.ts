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
        w.collocationEntries = Array.from({ length: entries }, (_, i) => ({
          ...collocation,
          id: String(i),
          senseId: i === 1 ? undefined : w.senses[0].id,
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
    await assert.rejects(db.loadCollocationPage("", 0, cancelled.signal), {
      name: "AbortError",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("mnemonic prompt requests brief cues and collocations require structured fields", () => {
  assert.match(instruction("mnemonic"), /1–2 extremely short/);
  assert.throws(() =>
    parseCandidates('{"items":[{"text":"Old Markdown"}]}', "collocations"),
  );
});
