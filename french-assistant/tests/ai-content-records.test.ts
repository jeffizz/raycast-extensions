import {
  lookupReadingWords,
  readingExpressionStatus,
} from "../src/ai/reading-lexicon";
import {
  setRelatedHeadword,
  changeEntryType,
  expressionEntry,
  selectExpressionExamples,
  expressionMatches,
  expressionsOverlap,
  studyLinks,
  patternKey,
  supplementExpressions,
} from "../src/core/expressions";
import { questions, recordAnswer } from "../src/core/learning";
import { modeSettings } from "../src/core/practice-settings";
import { entryPos, speechWord } from "../src/core/model";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyLibrary, validateLibrary } from "../src/core/model";
import { autoSaveFirstExamples, saveAI } from "../src/ai/save";
import { generationInput } from "../src/ai/duplicates";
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
  en: "close friend",
  headword: "ami",
  french: "C'est un ami proche.",
  translation: "这是一位亲密的朋友。",
};
test("independent expressions survive SQLite and delta round trips", async () => {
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
    const before = structuredClone(lib);
    const expression = expressionEntry(
      { ...collocation, sourceHeadword: "proche" },
      w.senses[0].source!,
    );
    lib.words.push(expression);
    assert.equal(expression.relatedHeadword, "ami");
    assert.equal(expression.sourceHeadword, "proche");
    assert.equal(expression.senses[0].pos, "expr.");
    assert.equal(expression.examples[0].senseId, expression.senses[0].id);
    assert.notEqual(expression.senses[0].id, w.senses[0].id);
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
    invalid.words[0].relatedHeadword = "ami";
    assert.throws(() => validateLibrary(invalid));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
const source = { kind: "ai" as const, at: new Date().toISOString() };
async function fixture(run: (db: Store) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "expressions-"));
  try {
    await run(new Store(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test("Browse AI creates one typed expression for expr. senses and Study saves the first examples like a word", () =>
  fixture(async (db) => {
    const lib = emptyLibrary();
    const spelling = "passer de qch à qch";
    saveAI(lib, {
      spelling,
      task: "senses",
      targets: [],
      items: [
        {
          pos: "expr.",
          ipa: "pa.se",
          zh: "从某事转到某事",
          en: "move from one thing to another",
        },
        {
          pos: "Expr.",
          ipa: "pa.se",
          zh: "从某状态转变为某状态",
          en: "change from one state to another",
        },
      ],
    });
    assert.equal(lib.words.length, 1);
    const { libraryId, revision } = await db.libraryStamp();
    await db.insertWordContent(lib.words, libraryId, revision);
    const word = (await db.loadWordContent(lib.words[0].id)).words[0];
    assert.equal(word.entryType, "expression");
    assert.deepEqual(
      word.senses.map((s) => s.pos),
      ["expr.", "expr."],
    );
    assert.equal(autoSaveFirstExamples(word), true);
    const withExample = {
      ...word,
      examples: [
        {
          id: "first",
          senseId: word.senses[0].id,
          french: "On passe du rire aux larmes.",
          translation: "我们从欢笑转为哭泣。",
        },
      ],
    };
    assert.equal(autoSaveFirstExamples(withExample), false);
    assert.equal(
      JSON.parse(generationInput(spelling, word, "examples", word.senses[0].id))
        .entryType,
      "expression",
    );
    assert.equal((await db.loadExpressionPage("", 0)).total, 1);
    const ordinary = emptyLibrary();
    saveAI(ordinary, {
      spelling: "ami",
      task: "senses",
      targets: [],
      items: [sense],
    });
    assert.equal(autoSaveFirstExamples(ordinary.words[0]), true);
    saveAI(ordinary, {
      spelling: "ami",
      word: ordinary.words[0],
      task: "senses",
      targets: [],
      items: [{ ...sense, pos: "expr." }],
    });
    assert.equal(ordinary.words[0].entryType, undefined);
  }));

test("expression save opts in per example and updates collections atomically without duplicate membership", () =>
  fixture(async (db) => {
    await db.mutate((lib) => {
      lib.settings = {
        collections: [
          { id: "a", name: "A", wordIds: [] },
          { id: "b", name: "B", wordIds: [] },
        ],
      };
    });
    const drafts = [
      expressionEntry(collocation, source),
      expressionEntry(
        {
          pattern: "avoir peur",
          meaning: "害怕",
          en: "be afraid",
          french: "Il a peur.",
          translation: "他很害怕。",
        },
        source,
      ),
    ];
    assert.deepEqual(
      selectExpressionExamples(drafts, {}).map((w) => w.examples),
      [[], []],
    );
    const chosen = selectExpressionExamples(drafts, {
      [drafts[0].examples[0].id]: false,
      [drafts[1].examples[0].id]: true,
    });
    assert.equal(drafts[0].examples.length, 1);
    const { libraryId, revision } = await db.libraryStamp();
    await db.insertWordContent(chosen, libraryId, revision, ["a"]);
    const [first, second] = chosen;
    assert.deepEqual(
      (await db.loadWordContent(first.id)).words[0].examples,
      [],
    );
    assert.deepEqual(
      (await db.loadWordContent(second.id)).words[0].examples,
      drafts[1].examples,
    );
    const before = await db.load(false);
    await assert.rejects(
      db.updateWord(
        first.id,
        (w) => {
          w.notes = "rollback";
        },
        libraryId,
        undefined,
        undefined,
        ["b", "missing"],
      ),
      /collection no longer exists/,
    );
    assert.deepEqual(await db.load(false), before);
    await db.updateWord(
      first.id,
      (w) => {
        w.examples.push(...drafts[0].examples);
      },
      libraryId,
      undefined,
      undefined,
      ["a", "b", "b"],
    );
    const after = await db.load(false);
    assert.deepEqual(
      after.settings?.collections?.map((c) => c.wordIds),
      [[first.id, second.id], [first.id]],
    );
    assert.deepEqual(
      after.words.find((w) => w.id === first.id)?.examples,
      drafts[0].examples,
    );
    assert.deepEqual(
      applyDelta(before, makeDelta(baseline(before), after)).settings,
      after.settings,
    );
  }));

test("bounded expression pages support literal search, cancellation and local-only activity", () =>
  fixture(async (db) => {
    await db.mutate((lib) => {
      lib.words = Array.from({ length: COLLOCATION_PAGE_SIZE + 2 }, (_, i) =>
        expressionEntry(
          {
            ...collocation,
            pattern: i ? `en parler ${i}` : "Écouter à 100%",
            headword: "ami",
          },
          source,
        ),
      );
      lib.words[1].archived = true;
    });
    const first = await db.loadExpressionPage("", 0);
    assert.equal(first.total, COLLOCATION_PAGE_SIZE + 1);
    assert.equal(first.rows.length, COLLOCATION_PAGE_SIZE);
    assert.equal((await db.loadExpressionPage("", 1)).rows.length, 1);
    const row = (await db.loadExpressionPage("ecouter", 0)).rows[0];
    assert.equal(row.translation, collocation.translation);
    assert.equal((await db.loadExpressionPage("%", 0)).matches, 1);
    assert.equal((await db.loadExpressionPage("*", 0)).matches, 0);
    assert.equal((await db.loadExpressionPage("ami", 0)).matches, first.total);
    await assert.rejects(
      db.loadExpressionPage("", 0, "recent", AbortSignal.abort()),
    );
    await db.recordExpressionView(row.id);
    await db.recordExpressionView(row.id);
    assert.equal(
      (await db.loadExpressionPage("", 0, "frequent")).rows[0].id,
      row.id,
    );
    assert.equal((await db.loadExpressionPage("", 0)).rows[0].id, row.id);
    const snapshot = await db.exportSQLite(join(db.root, "copy.sqlite"));
    assert.equal(
      (
        await sqlite(
          snapshot,
          "select name from sqlite_master where name='expression_views'",
          true,
        )
      ).trim(),
      "",
    );
  }));
test("links resolve after creation, edits and clearing, including conversion guards", () =>
  fixture(async (db) => {
    const e = expressionEntry(collocation, source);
    await db.mutate((l) => l.words.push(e));
    const { libraryId } = await db.load(false);
    assert.deepEqual(await studyLinks(db, e, libraryId), []);
    await db.mutate((l) =>
      saveAI(l, {
        spelling: "ami",
        task: "senses",
        items: [sense],
        targets: [],
      }),
    );
    const w = (await db.load(false)).words[1];
    assert.equal((await studyLinks(db, w, libraryId))[0].id, e.id);
    assert.equal((await studyLinks(db, e, libraryId))[0].id, w.id);
    await assert.rejects(changeEntryType(db, w, libraryId), /linked/);
    await assert.rejects(changeEntryType(db, e, libraryId), /linked/);
    await setRelatedHeadword(db, e, libraryId, " autre ");
    await assert.rejects(setRelatedHeadword(db, e, libraryId, ""), /changed/);
    assert.equal((await studyLinks(db, w, libraryId)).length, 0);
    await setRelatedHeadword(
      db,
      { ...e, relatedHeadword: "autre" },
      libraryId,
      "",
    );
    await changeEntryType(db, w, libraryId);
    const converted = (await db.loadWordContent(w.id)).words[0];
    assert.equal(converted.entryType, "expression");
    assert.equal(entryPos(converted), "expr.");
    assert.deepEqual(converted.senses, w.senses);
    await changeEntryType(db, converted, libraryId);
    assert.equal(
      (await db.loadWordContent(w.id)).words[0].entryType,
      undefined,
    );
  }));
test("meaning sessions filter types independently, speech expands slots without changing the answer", () => {
  const lib = emptyLibrary();
  saveAI(lib, { spelling: "ami", task: "senses", items: [sense], targets: [] });
  const e = expressionEntry(
    { ...collocation, pattern: "permettre qch à qn" },
    source,
  );
  lib.words.push(e);
  assert.equal(speechWord(e), "permettre quelque chose à quelqu'un");
  assert.equal(questions(lib, "meaning").length, 2);
  for (const mode of ["spelling", "copy", "gender"] as const)
    assert.ok(questions(lib, mode).every((q) => q.word.id !== e.id));
  lib.settings = {
    practice: {
      meaning: {
        ...modeSettings(lib, "meaning"),
        sourceFilters: {
          entryType: "expression",
          collectionId: "",
          pos: "verb",
          familiarity: "all",
        },
      },
    },
  };
  const qs = questions(lib, "meaning");
  assert.equal(qs.length, 1);
  assert.equal(qs[0].expected, e.word);
  recordAnswer(lib, qs[0], 3, "", true);
  assert.equal(lib.cards[0].id, e.id + ":meaning");
});
test("saved patterns come first and AI suggestions fill only vacant distinct places", () => {
  assert.deepEqual(
    supplementExpressions(
      ["un ami proche"],
      [
        collocation,
        ...Array.from({ length: 6 }, (_, i) => ({
          ...collocation,
          pattern: "ami " + i,
        })),
      ],
    ).map((e) => e.pattern),
    ["ami 0", "ami 1", "ami 2", "ami 3"],
  );
  assert.notEqual(patternKey("parler de qn"), patternKey("parler à qn"));
  assert.notEqual(patternKey("tenir à qn"), patternKey("tenir à + inf"));
  assert.equal(
    patternKey("il vaut mieux que ..."),
    patternKey("il vaut mieux que + subj."),
  );
  assert.throws(() =>
    expressionEntry({ ...collocation, translation: "" }, source),
  );
  const noExample = {
    pattern: "avoir lieu",
    meaning: "发生",
    en: "take place",
  };
  assert.equal(
    parseCandidates(JSON.stringify({ items: [noExample] }), "collocations")[0]
      .en,
    "take place",
  );
  assert.throws(() =>
    parseCandidates(
      JSON.stringify({ items: [{ ...noExample, french: "Ça a lieu." }] }),
      "collocations",
    ),
  );
});
test("reading and save review the same slash alternatives without matching unrelated complements", () =>
  fixture(async (db) => {
    const pattern = "se retrouver + adj. / lieu";
    const first = "se retrouver + adj.";
    const last = "se retrouver + lieu";
    const other = "se retrouver avec qn";
    const saved = expressionEntry({ ...collocation, pattern }, source);
    const archived = expressionEntry(
      { ...collocation, pattern: "se retrouver seul" },
      source,
    );
    archived.archived = true;
    await db.mutate((lib) => {
      saveAI(lib, {
        spelling: "se retrouver",
        task: "senses",
        items: [{ ...sense, pos: "v.pr." }],
        targets: [],
      });
      lib.words.push(saved, archived);
    });
    const patterns = [
      first,
      last,
      other,
      pattern,
      archived.word,
      "retrouver + adj.",
    ];
    const lookup = await lookupReadingWords(
      db,
      ["se retrouver"],
      undefined,
      patterns,
    );
    assert.equal(lookup.byHeadword.get("se retrouver")?.length, 1);
    assert.deepEqual(
      patterns.map((p) => readingExpressionStatus(p, lookup)),
      [
        "Possible Overlap",
        "Possible Overlap",
        "New Expression",
        "Saved Expression",
        "Archived Match",
        "New Expression",
      ],
    );
    const check = await expressionMatches(db, patterns, lookup.libraryId);
    assert.deepEqual(
      check.matches,
      patterns.map((p) => lookup.byPattern.get(p)),
    );
    assert.equal(check.matches[0][0].id, saved.id);
    assert.equal(
      expressionsOverlap("parler à qn", "parler de qn / qch"),
      false,
    );
    assert.equal(
      expressionsOverlap("parler de qch", "parler de qn / qch"),
      true,
    );
    assert.equal(expressionsOverlap("lieu", pattern), false);
    assert.deepEqual(
      supplementExpressions(
        [pattern],
        [
          { ...collocation, pattern: first },
          { ...collocation, pattern: other },
        ],
      ).map((i) => i.pattern),
      [other],
    );
    const narrower = expressionEntry(
      { ...collocation, pattern: first },
      source,
    );
    await db.mutate((l) => l.words.push(narrower));
    assert.deepEqual(
      (await expressionMatches(db, [pattern], lookup.libraryId)).matches[0].map(
        (w) => w.word,
      ),
      [pattern, first],
    );
    assert.equal((await db.loadWordContent(saved.id)).words[0].word, pattern);
  }));

test("a broad expression does not hide unrelated reading candidates or bypass duplicate checks", () =>
  fixture(async (db) => {
    await db.mutate((lib) => {
      lib.words = Array.from({ length: 81 }, (_, i) =>
        expressionEntry({ ...collocation, pattern: "tenir " + i }, source),
      );
      lib.words.push(expressionEntry(collocation, source));
    });
    const lookup = await lookupReadingWords(db, [], undefined, [
      "tenir qch",
      collocation.pattern,
    ]);
    assert.equal(
      readingExpressionStatus("tenir qch", lookup),
      "Match Limit Reached",
    );
    assert.equal(
      readingExpressionStatus(collocation.pattern, lookup),
      "Saved Expression",
    );
    await assert.rejects(
      expressionMatches(db, ["tenir qch"], lookup.libraryId),
      /Too many/,
    );
  }));
test("batch insert guards revision, matches archived words and spelling variants", () =>
  fixture(async (db) => {
    const l = await db.load(false);
    const patterns = [
      "permettre quelque chose à quelqu’un",
      "il vaut mieux que ...",
    ];
    const words = patterns.map((pattern) =>
      expressionEntry({ ...collocation, pattern }, source),
    );
    words[0].archived = true;
    await db.insertWordContent(words, l.libraryId, l.revision);
    await assert.rejects(
      db.insertWordContent(words, l.libraryId, l.revision),
      /changed/,
    );
    const { matches } = await expressionMatches(
      db,
      ["permettre qch à qn", "il vaut mieux que + subj."],
      l.libraryId,
    );
    assert.equal(matches[0][0].archived, 1);
    assert.equal(matches[1][0].word, patterns[1]);
  }));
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

test("same-type choice pages, collection membership and stale session grading", () =>
  fixture(async (db) => {
    await db.mutate((l) => {
      saveAI(l, {
        spelling: "mot",
        task: "senses",
        items: [sense],
        targets: [],
      });
      l.words[0].senses[0].pos = "expr.";
      l.settings = {
        collections: [{ id: "recent", name: "Recent", wordIds: [] }],
      };
    });
    const { libraryId, revision } = await db.libraryStamp();
    const entries = [
      "avoir peur",
      "avoir besoin",
      "faire face",
      "prendre soin",
    ].map((pattern, i) =>
      expressionEntry({ pattern, meaning: String(i), en: pattern }, source),
    );
    entries[1].senses[0].pos = "v.";
    await db.insertWordContent(entries, libraryId, revision, ["recent"]);
    const lib = await db.load(false);
    assert.deepEqual(
      lib.settings?.collections?.[0].wordIds,
      entries.map((w) => w.id),
    );
    const ids = await db.loadChoiceCandidatePage(
      libraryId,
      entries[0].id,
      "expr.",
      false,
      0,
    );
    assert.deepEqual(
      new Set(ids.map((w) => w.id)),
      new Set(entries.slice(1).map((w) => w.id)),
    );
    const q = questions(lib, "meaning").find(
      (q) => q.word.id === entries[0].id,
    )!;
    const grade = {
      rating: 3 as const,
      answer: "",
      correct: true,
      expectedReps: q.meaningReps,
    };
    await db.savePracticeAnswer(libraryId, q, grade);
    await assert.rejects(
      db.savePracticeAnswer(libraryId, q, grade),
      /another session/,
    );
    assert.equal((await db.load()).reviews.length, 1);
  }));
test("study caps saved expressions at five, excludes archived entries and respects accents", () =>
  fixture(async (db) => {
    await db.mutate((l) => {
      saveAI(l, {
        spelling: "décision",
        task: "senses",
        items: [sense],
        targets: [],
      });
      for (let i = 0; i < 8; i++) {
        const w = expressionEntry(
          {
            ...collocation,
            pattern: "expression " + i,
            headword: i === 0 ? "decision" : "Décision",
          },
          source,
        );
        if (i === 1) w.archived = true;
        l.words.push(w);
      }
    });
    const lib = await db.load(false);
    const links = await studyLinks(db, lib.words[0], lib.libraryId);
    assert.equal(links.length, 5);
    assert.ok(links.every((w) => !w.archived && w.word !== "expression 0"));
    assert.deepEqual(
      supplementExpressions(
        links.map((w) => w.word),
        [collocation],
      ),
      [],
    );
  }));

test("two distinct editable expression links resolve independently and protect both endpoints", () =>
  fixture(async (db) => {
    const draft = expressionEntry(
      { ...collocation, sourceHeadword: "rencontrer" },
      source,
    );
    assert.equal(
      expressionEntry({ ...collocation, sourceHeadword: "AMI" }, source)
        .sourceHeadword,
      undefined,
    );
    await db.mutate((lib) => {
      lib.words.push(draft);
      for (const spelling of ["ami", "rencontrer"])
        saveAI(lib, { spelling, task: "senses", items: [sense], targets: [] });
    });
    const { words, libraryId } = await db.load(false);
    assert.deepEqual(
      (await studyLinks(db, draft, libraryId)).map((w) => w.word),
      ["ami", "rencontrer"],
    );
    for (const w of words.slice(1)) {
      assert.deepEqual(
        (await studyLinks(db, w, libraryId)).map((row) => row.id),
        [draft.id],
      );
      await assert.rejects(changeEntryType(db, w, libraryId), /linked/);
    }
    assert.equal(
      (await db.loadExpressionPage("rencontrer", 0)).rows[0].id,
      draft.id,
    );
    await assert.rejects(
      setRelatedHeadword(db, draft, libraryId, "ami", "Ami"),
      /distinct/,
    );
    await setRelatedHeadword(db, draft, libraryId, "", "rencontrer");
    const changed = (await db.loadWordContent(draft.id)).words[0];
    assert.equal(changed.relatedHeadword, undefined);
    await assert.rejects(changeEntryType(db, changed, libraryId), /linked/);
    await setRelatedHeadword(db, changed, libraryId, "", "inconnu");
    await assert.rejects(
      setRelatedHeadword(db, changed, libraryId, "", ""),
      /changed/,
    );
    assert.deepEqual(await studyLinks(db, words[2], libraryId), []);
    await changeEntryType(db, words[2], libraryId);
  }));
test("unknown AI pronunciation is optional and preserves known pronunciation on replacement", () => {
  const lib = emptyLibrary();
  saveAI(lib, { spelling: "ami", task: "senses", items: [sense], targets: [] });
  const w = lib.words[0];
  const items = parseCandidates(
    JSON.stringify({ items: [{ ...sense, ipa: "" }] }),
    "senses",
  );
  saveAI(lib, {
    spelling: "ami",
    word: w,
    task: "senses",
    items,
    targets: [w.senses[0].id],
  });
  assert.equal(lib.words[0].senses[0].ipa, sense.ipa);
  saveAI(lib, { spelling: "copain", task: "senses", items, targets: [] });
  assert.equal(lib.words[1].senses[0].ipa, "");
  assert.equal(
    parseCandidates(
      JSON.stringify({
        items: [
          { ...sense, ipa: undefined, headword: "amitié", text: "related" },
        ],
      }),
      "family",
    )[0].ipa,
    "",
  );
  validateLibrary(lib);
});
