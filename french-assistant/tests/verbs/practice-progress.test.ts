import { test } from "node:test";
import assert from "node:assert/strict";
import {
  loadProgress,
  saveProgress,
  type Progress,
} from "../../src/verbs/practice-progress";
import {
  clearEntries,
  pageForVerb,
  quickCursor,
  gridRows,
  slotsForVerb,
  slotId,
  expected,
} from "../../src/verbs/practice-mine-model";

const verbs = [
  "être",
  "avoir",
  "aller",
  "venir",
  "faire",
  "pouvoir",
  "dire",
  "voir",
  "partir",
  "sortir",
  "vouloir",
  "prendre",
  "savoir",
];
test("resume the cleared cell, preserving other pages, layout and checked answers", async () => {
  const cursor = slotsForVerb("savoir", 1)[4];
  const earlier = slotId(slotsForVerb("aller", 1)[0]);
  const current = slotId(cursor);
  const other = slotId(slotsForVerb("savoir", 0)[4]);
  const answers = {
    [earlier]: "allais",
    [current]: "saviez",
    [other]: "savez",
  };
  const state: Progress = {
    layout: "persons",
    answers,
    checked: answers,
    cursor,
    showAll: true,
  };
  await saveProgress(state);
  assert.deepEqual(await loadProgress(verbs), state);
  const cleared = clearEntries(answers, slotsForVerb("savoir", 1));
  const next = { ...state, answers: cleared, checked: cleared, showAll: false };
  await Promise.all([saveProgress(state), saveProgress(next)]);
  const restored = await loadProgress(verbs);
  assert.deepEqual(restored, next);
  assert.equal(pageForVerb(verbs, restored.cursor.verb, restored.layout), 2);
  assert.deepEqual(restored.answers, { [earlier]: "allais", [other]: "savez" });
  assert.deepEqual(clearEntries(restored.answers, 1), { [other]: "savez" });
  assert.deepEqual((await loadProgress([...verbs].reverse())).cursor, cursor);
});
test("removed cursor falls back to first unfinished page skipping unavailable forms", async () => {
  const answers: Record<string, string> = {};
  for (const verb of verbs.slice(0, 12))
    for (const slot of slotsForVerb(verb, 5))
      if (expected(slot)) answers[slotId(slot)] = "x";
  await saveProgress({
    cursor: slotsForVerb("dormir", 5)[1],
    layout: "tenses",
    answers,
    checked: {},
    showAll: false,
  });
  const result = await loadProgress(verbs);
  assert.deepEqual(result.cursor, { verb: "savoir", mode: 5, row: 1 });
  assert.equal(pageForVerb(verbs, result.cursor.verb, result.layout), 2);
});
test("single verb drills start at the first available person in the matched tense", () => {
  const cursor = quickCursor("partir", [
    { tense: 5, person: 0 },
    { tense: 1, person: 3 },
    { tense: 2, person: 4 },
  ]);
  assert.deepEqual(cursor, { verb: "partir", mode: 1, row: 0 });
  assert.deepEqual(quickCursor("partir", [{ tense: 5, person: 4 }]), {
    verb: "partir",
    mode: 5,
    row: 1,
  });
  assert.ok(expected(cursor)?.includes("partais"));
  const rows = gridRows(["partir"], cursor.mode, "persons");
  assert.deepEqual(rows, [slotsForVerb("partir", 1)]);
  const present = quickCursor("partir", []);
  assert.deepEqual(present, { verb: "partir", mode: 0, row: 0 });
  assert.deepEqual(
    clearEntries(
      { [slotId(cursor)]: "partais", [slotId(present)]: "pars" },
      rows.flat(),
    ),
    { [slotId(present)]: "pars" },
  );
});
