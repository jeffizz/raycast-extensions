import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCandidates } from "../src/ai/core";
import { Store } from "../src/core/sqlite";
import { emptyLibrary } from "../src/core/model";
import { applyImport } from "../src/core/importer";
import {
  reinforcementState,
  eligibleReinforcements,
  reinforceAfterRecall,
  reinforceAfterChoice,
  reinforcementChoices,
  choicePool,
  mergeChoiceHints,
  choiceSpellingSimilarity,
  choicesFromPool,
} from "../src/core/reinforcement";

test("accumulates up to five unique choice hints with new suggestions first", () => {
  const hints = (...ids: string[]) =>
    ids.map((wordId) => ({ wordId, senseId: wordId }));
  const initial = mergeChoiceHints(hints("a", "b"), []);
  const next = mergeChoiceHints(hints("c", "d"), initial);
  assert.deepEqual(
    next.map(({ wordId }) => wordId),
    ["c", "d", "a", "b"],
  );
  const fresh = [
    { wordId: "e", senseId: "e" },
    { wordId: "a", senseId: "updated" },
  ];
  assert.deepEqual(mergeChoiceHints(fresh, next), [
    ...fresh,
    ...hints("c", "d", "b"),
  ]);
  assert.deepEqual(
    mergeChoiceHints(hints("e", "f"), next),
    hints("e", "f", "c", "d", "a"),
  );
});

test("raw completions include repeated words; sampled delays survive resume", () => {
  const lib = emptyLibrary();
  let state = reinforceAfterRecall(
    reinforcementState(lib),
    "target",
    2,
    () => 0,
  );
  assert.equal(state.tasks[0].delay, 2);
  state = reinforceAfterRecall(state, "target", undefined);
  assert.deepEqual(eligibleReinforcements(state), []);
  state = reinforcementState(lib, JSON.parse(JSON.stringify(state)));
  assert.equal(state.tasks[0].delay, 1);
  state = reinforceAfterRecall(state, "target", undefined);
  assert.equal(eligibleReinforcements(state)[0].wordId, "target");

  state = reinforceAfterChoice(state, "target", () => 0.999);
  assert.deepEqual(state.tasks, [{ wordId: "target", remaining: 1, delay: 7 }]);
  for (let i = 0; i < 6; i++)
    state = reinforceAfterRecall(state, "other", undefined);
  assert.deepEqual(eligibleReinforcements(state), []);
  state = reinforceAfterRecall(state, "other", undefined);
  assert.equal(eligibleReinforcements(state).length, 1);
  assert.deepEqual(reinforceAfterChoice(state, "target").tasks, []);
  assert.equal(reinforcementState(emptyLibrary(), state).tasks.length, 0);
});

test("legacy work migrates without retaining arrays of word IDs", () => {
  const lib = emptyLibrary();
  const compact = reinforcementState(lib, {
    libraryId: lib.libraryId,
    gap: 2,
    tasks: [{ wordId: "old", others: ["a", "b", "c", "d"] }],
  });
  assert.deepEqual(compact.tasks, [{ wordId: "old", remaining: 1, delay: 1 }]);
  assert.equal(compact.gap, 2);
});

test("AI may select three existing indices or decline, never generate options", () => {
  const parse = (item: unknown) =>
    parseCandidates(JSON.stringify({ items: [item] }), "multiple-choice");
  assert.deepEqual(parse({ picks: [8, 1, 3] }), [{ text: "[8,1,3]" }]);
  assert.deepEqual(parse({ picks: [] }), [{ text: "[]" }]);
  assert.deepEqual(
    parse({
      picks: [1, 12, 3],
      suggestions: ["assumer", "assurer", "résumer"],
    }),
    [{ text: "[1,12,3]", suggestions: ["assumer", "assurer"] }],
  );
  assert.deepEqual(parse({ picks: [], suggestions: ["not a gloss: x", 7] }), [
    { text: "[]" },
  ]);
  for (const picks of [
    [1, 1, 2],
    [1, 2, 13],
    ["1", 2, 3],
    [1, 2],
  ]) {
    assert.throws(() => parse({ picks }), /Invalid multiple-choice selection/);
  }
  assert.throws(
    () => parse({ text: "Invented meaning" }),
    /Invalid multiple-choice selection/,
  );
});

test("spelling similarity is normalized and conservative for short words", () => {
  assert.ok(choiceSpellingSimilarity("attention", "intention") > 0.6);
  assert.ok(choiceSpellingSimilarity("chat", "chut") > 0.6);
  assert.equal(choiceSpellingSimilarity("chat", "chou"), 0);
  assert.equal(choiceSpellingSimilarity("a".repeat(65), "a".repeat(65)), 0);
});

test("bounded candidate pages prioritize confusion members but reject any matching target sense", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fv-choice-pool-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new Store(root);
  const lib = emptyLibrary();
  applyImport(
    lib,
    [
      ["chat", "n.m.", "猫", "cat"],
      ["félin", "n.m.", "猫科动物", "feline"],
      ["chien", "n.m.", "狗", "dog"],
      ["arbre", "n.m.", "树", "tree"],
      ["livre", "n.m.", "书", "book"],
      ["cheval", "n.m.", "马", "horse"],
      ["vite", "adv.", "快", "quickly"],
    ],
    ["word", "pos", "zh", "en"],
  );
  const [target, duplicate, linked, a, b, archived] = lib.words;
  // Only the target's later sense overlaps the candidate's English gloss.
  duplicate.senses[0].zh = "一种动物";
  target.senses.push({
    ...duplicate.senses[0],
    id: target.senses[0].id + "-extra",
    zh: "猫科",
  });
  archived.archived = true;
  lib.groups.push({
    id: "g",
    name: "Related",
    notes: "",
    updatedAt: target.updatedAt,
    wordIds: [target.id, duplicate.id, linked.id],
  });
  const libraryId = await store.mutate((saved) => {
    saved.words = lib.words;
    saved.groups = lib.groups;
    return saved.libraryId;
  });
  store.load = async () => {
    throw Error("Full library read");
  };
  const rows = await store.loadChoiceCandidatePage(
    libraryId,
    target.id,
    "n.m.",
    false,
    0,
  );
  assert.deepEqual(
    new Set(rows.slice(0, 2).map(({ id }) => id)),
    new Set([duplicate.id, linked.id]),
  );
  assert.deepEqual(
    await store.loadChoiceCandidatePage(
      "other-library",
      target.id,
      "n.m.",
      false,
      0,
    ),
    [],
  );
  assert.deepEqual(Object.keys(rows[0]), [
    "id",
    "word",
    "entryType",
    "rank",
    "senses",
  ]);
  const exact = await store.loadChoiceReferences(libraryId, "word", [
    linked.word,
    "missing",
  ]);
  assert.deepEqual(
    exact.map(({ id }) => id),
    [linked.id],
  );
  assert.deepEqual(
    await store.loadChoiceReferences("other-library", "id", [linked.id]),
    [],
  );
  const pool = choicePool(target, rows, false);
  assert.deepEqual(
    new Set(pool.map(({ wordId }) => wordId)),
    new Set([linked.id, a.id, b.id]),
  );
  const choices = choicesFromPool(target, pool, false)!;
  assert.ok(
    choices.every(
      ({ wordId, meaning }) =>
        lib.words.find(({ id }) => id === wordId)?.senses[0].zh === meaning,
    ),
  );
});

test("choices deduplicate overlapping meanings and never mutate library or FSRS", () => {
  const lib = emptyLibrary();
  applyImport(
    lib,
    [
      ["chat", "n.m.", "猫", "cat"],
      ["chien", "n.m.", "狗", "dog"],
      ["livre", "n.m.", "书", "book"],
      ["arbre", "n.m.", "树", "tree"],
      ["félin", "n.m.", "猫", "cat"],
      ["vite", "adv.", "快", "quickly"],
    ],
    ["word", "pos", "zh", "en"],
  );
  const before = JSON.stringify(lib);
  const choices = reinforcementChoices(lib, lib.words[0], false, () => 0.5)!;
  assert.equal(choices.length, 4);
  assert.equal(new Set(choices.map((c) => c.meaning)).size, 4);
  assert.ok(choices.some((c) => c.wordId === lib.words[0].id));
  assert.ok(!choices.some((c) => c.word === "vite" || c.word === "félin"));
  assert.equal(JSON.stringify(lib), before);
  lib.words[1].archived = true;
  assert.equal(reinforcementChoices(lib, lib.words[0], false), undefined);
});

test("mature tasks line up, and choice answers do not advance other tasks", () => {
  const lib = emptyLibrary();
  let state = reinforceAfterRecall(reinforcementState(lib), "a", 3, () => 0);
  state = reinforceAfterRecall(state, "b", 1, () => 0);
  state = reinforceAfterRecall(state, "other", undefined);
  assert.equal(eligibleReinforcements(state)[0].wordId, "a");
  state = reinforceAfterChoice(state, "a", () => 0);
  assert.equal(state.tasks.find(({ wordId }) => wordId === "b")?.delay, 1);
  for (let i = 0; i < 2; i++)
    state = reinforceAfterRecall(state, "other", undefined);
  assert.deepEqual(eligibleReinforcements(state), []);
  state = reinforceAfterRecall(state, "other", undefined);
  assert.deepEqual(
    eligibleReinforcements(state).map(({ wordId }) => wordId),
    ["b", "a"],
  );
  state = reinforceAfterRecall(state, "a", 1, () => 0);
  assert.deepEqual(state.tasks.at(-1), { wordId: "a", remaining: 1, delay: 2 });
  state = reinforceAfterRecall(state, "a", 0);
  assert.deepEqual(
    state.tasks.map(({ wordId }) => wordId),
    ["b"],
  );
  assert.equal(lib.cards.length, 0);
  assert.equal(lib.reviews.length, 0);
});
