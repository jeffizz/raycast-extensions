import test from "node:test";
import assert from "node:assert/strict";
import { emptyLibrary } from "../src/core/model";
import { applyImport } from "../src/core/importer";
import {
  reinforcementState,
  eligibleReinforcements,
  reinforceAfterRecall,
  reinforceAfterChoice,
  reinforcementChoices,
} from "../src/core/reinforcement";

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
