import test from "node:test";
import assert from "node:assert/strict";
import { emptyLibrary, validateLibrary } from "../src/core/model";
import { applyImport } from "../src/core/importer";
import {
  limitDailyQueue,
  type NewCardPlacement,
} from "../src/core/daily-limits";
import type { NewCardOrder } from "../src/core/learning";
import { questions, recordAnswer } from "../src/core/learning";

test("familiarity sources preserve scheduling, eligibility and card identity", () => {
  const lib = emptyLibrary();
  applyImport(
    lib,
    [
      ["z", "n.m.", "last"],
      ["a", "n.f.", "first"],
      ["b", "n.m.", "middle"],
    ],
    ["word", "pos", "en"],
  );
  lib.words[0].familiarity = "known";
  lib.words[1].familiarity = "fuzzy";
  lib.words[2].familiarity = "unknown";
  for (const mode of ["meaning", "spelling", "gender"] as const) {
    const original = questions(lib, mode, true);
    lib.settings = {
      practice: { [mode]: { autoSpeak: false, scope: "fuzzy", wordIds: [] } },
    };
    validateLibrary(lib);
    assert.equal(questions(lib, mode, true).length, 2);
    lib.settings.practice![mode]!.scope = "known";
    const known = questions(lib, mode, true);
    assert.equal(known.length, 1);
    assert.equal(
      known[0].id,
      original.find((q) => q.word.id === lib.words[0].id)!.id,
    );
    recordAnswer(lib, known[0], 3, known[0].expected, true);
    lib.cards.find((c) => c.id === known[0].id)!.card.due =
      "2999-01-01T00:00:00.000Z";
    assert.equal(questions(lib, mode).length, 0);
    assert.equal(questions(lib, mode, true).length, 1);
    lib.words[0].archived = true;
    assert.equal(questions(lib, mode, true).length, 0);
    lib.words[0].archived = false;
    lib.words[0].practice = false;
    assert.equal(questions(lib, mode, true).length, 0);
    lib.words[0].practice = true;
  }
});

test("new-card order controls admissions independently of placement and review due order", () => {
  const lib = emptyLibrary();
  applyImport(
    lib,
    [
      ["z", "n.m.", "last"],
      ["a", "n.f.", "first"],
      ["b", "n.m.", "middle"],
      ["rev-a", "n.m.", "more recent"],
      ["rev-z", "n.m.", "more overdue"],
    ],
    ["word", "pos", "en"],
  );
  lib.settings = {
    practice: {
      meaning: {
        autoSpeak: false,
        scope: "default",
        wordIds: [],
        dailyNew: 1,
        dailyReview: 2,
      },
    },
  };
  for (const q of questions(lib, "meaning", true).filter((q) =>
    q.word.word.startsWith("rev-"),
  )) {
    recordAnswer(lib, q, 3, "", true);
    lib.reviews.at(-1)!.at = "2000-01-01T00:00:00.000Z";
    lib.cards.at(-1)!.card.due =
      q.word.word === "rev-z"
        ? "2000-01-02T00:00:00.000Z"
        : "2000-01-03T00:00:00.000Z";
  }
  const before = JSON.stringify(lib);
  const queue = questions(lib, "meaning");
  const names = (
    newOrder?: NewCardOrder,
    placement?: NewCardPlacement,
    extraPractice = false,
  ) =>
    limitDailyQueue(lib, "meaning", queue, undefined, undefined, {
      newOrder,
      placement,
      random: () => 0,
      extraPractice,
    }).map((q) => q.word.word);

  assert.deepEqual(names(), ["rev-z", "z", "rev-a"]);
  assert.deepEqual(names("alphabetical", "review-first"), [
    "rev-z",
    "rev-a",
    "a",
  ]);
  assert.deepEqual(names("alphabetical", "mixed"), ["rev-z", "a", "rev-a"]);
  assert.deepEqual(names("alphabetical", "new-first"), ["a", "rev-z", "rev-a"]);
  assert.deepEqual(names("random", "mixed"), ["rev-z", "b", "rev-a"]);
  assert.deepEqual(names("import", "new-first", true), [
    "z",
    "a",
    "b",
    "rev-z",
    "rev-a",
  ]);
  assert.equal(JSON.stringify(lib), before);
});
