import test from "node:test";
import assert from "node:assert/strict";
import { saveAI } from "../src/ai/save";
import { candidateSense } from "../src/ai/core";
import { emptyLibrary, newWord } from "../src/core/model";
test("examples keep target meaning and group comparison replaces notes with stale-write protection", () => {
  const lib = emptyLibrary();
  const w = newWord(
    "ami",
    candidateSense({ pos: "n.m.", ipa: "a.mi", zh: "friend", en: "friend" }),
  );
  lib.words.push(w);
  const original = structuredClone(w);
  saveAI(lib, {
    word: original,
    spelling: "ami",
    task: "examples",
    items: [{ french: "Mon ami arrive.", translation: "My friend arrives." }],
    targets: [],
    senseId: w.senses[0].id,
  });
  assert.equal(w.examples[0].senseId, w.senses[0].id);
  const group = {
    id: "g",
    name: "Group",
    wordIds: [w.id],
    notes: "Original",
    updatedAt: "",
  };
  lib.groups.push(group);
  const before = JSON.stringify(group);
  saveAI(lib, {
    spelling: "",
    task: "comparison",
    items: [{ text: "New comparison" }],
    targets: [],
    groupId: "g",
    groupBefore: before,
    append: true,
  });
  assert.equal(group.notes, "New comparison");
  assert.throws(
    () =>
      saveAI(lib, {
        spelling: "",
        task: "comparison",
        items: [{ text: "Stale" }],
        targets: [],
        groupId: "g",
        groupBefore: before,
      }),
    /Group changed/,
  );
});
