import test from "node:test";
import assert from "node:assert/strict";
import { emptyLibrary, validateLibrary } from "../src/core/model";
import { applyImport } from "../src/core/importer";
import {
  practiceSourceQuestions,
  questions,
  recordAnswer,
} from "../src/core/learning";
import {
  changeCollectionMembers,
  createCollection,
} from "../src/core/collections";
import {
  countReadyDueCards,
  dailySummary,
  dailyUsage,
  limitDailyQueue,
} from "../src/core/daily-limits";
import { Store } from "../src/core/sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

function library() {
  const lib = emptyLibrary();
  applyImport(
    lib,
    Array.from({ length: 15 }, (_, i) => ["word" + i, "n.m.", "meaning"]),
    ["word", "pos", "en"],
  );
  return lib;
}
test("daily limits default to ten new cards per mode without altering FSRS or sources", () => {
  const lib = library();
  for (const mode of ["meaning", "spelling", "gender"] as const) {
    const queue = questions(lib, mode, true);
    const before = JSON.stringify(lib);
    assert.equal(limitDailyQueue(lib, mode, queue).length, 10);
    assert.equal(JSON.stringify(lib), before);
    const q = queue[0];
    recordAnswer(lib, q, 3, q.expected, true);
    recordAnswer(lib, q, 3, q.expected, true);
    const usage = dailyUsage(lib, mode);
    assert.equal(usage.newToday.size, 1);
    assert.equal(usage.reviews.size, 0);
    assert.equal(limitDailyQueue(lib, mode, queue.slice(1)).length, 9);
    lib.words.forEach((w) => (w.familiarity = "fuzzy"));
    assert.equal(
      limitDailyQueue(
        lib,
        mode,
        questions(lib, mode, true, undefined, "fuzzy"),
      ).filter((x) => x.id !== q.id).length,
      9,
    );
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    assert.equal(dailyUsage(lib, mode, tomorrow).newToday.size, 0);
  }
});
test("source totals count distinct new, future and due words independently of daily limits", () => {
  const lib = library();
  const [dueWord, futureWord, newWord, archivedWord, excludedWord] = lib.words;
  archivedWord.archived = true;
  excludedWord.practice = false;
  newWord.senses.push({ ...newWord.senses[0], id: "second-noun-sense" });
  const collectionId = createCollection(lib, "Source");
  changeCollectionMembers(
    lib,
    collectionId,
    lib.words.slice(0, 5).map((w) => w.id),
    true,
  );
  const settings = {
    autoSpeak: false,
    scope: "default" as const,
    wordIds: [],
    dailyNew: 0,
    dailyReview: 0,
    sourceFilters: {
      collectionId,
      pos: "all" as const,
      familiarity: "all" as const,
    },
  };
  lib.settings!.practice = {
    meaning: settings,
    spelling: settings,
    gender: settings,
    copy: settings,
  };

  for (const mode of ["meaning", "spelling", "gender"] as const) {
    const queue = questions(lib, mode, true);
    for (const [word, due] of [
      [dueWord, "2000-01-01T00:00:00Z"],
      [futureWord, "2999-01-01T00:00:00Z"],
    ] as const) {
      recordAnswer(
        lib,
        queue.find((q) => q.word.id === word.id)!,
        3,
        "",
        true,
      );
      lib.cards.at(-1)!.card.due = due;
      lib.reviews.at(-1)!.at = "2000-01-01T00:00:00Z";
    }
    const source = practiceSourceQuestions(lib, mode);
    const total = mode === "gender" ? 4 : 3;
    assert.equal(source.dueCount, 1);
    assert.equal(source.totalCount, 3);
    assert.equal(source.newCount, 1);
    assert.equal(source.candidates.length, total - 1);
    assert.equal(
      practiceSourceQuestions(lib, mode, true).candidates.length,
      total,
    );
    assert.equal(limitDailyQueue(lib, mode, source.candidates).length, 0);
  }

  const copy = practiceSourceQuestions(lib, "copy");
  assert.equal(copy.dueCount, 0);
  assert.equal(copy.totalCount, 3);
});
test("due repeats remain ready when both daily quotas have been used", () => {
  const lib = library();
  const [newToday, oldToday, unused] = questions(lib, "meaning", true);
  const usage = {
    newToday: new Set([newToday.id]),
    reviews: new Set([oldToday.id]),
    newLimit: 1,
    reviewLimit: 1,
  };
  for (const card of [newToday, oldToday]) {
    recordAnswer(lib, card, 1, "", false);
    lib.cards.at(-1)!.card.due = "2000-01-01T00:00:00Z";
  }
  const ready = limitDailyQueue(
    lib,
    "meaning",
    [newToday, oldToday, unused],
    undefined,
    usage,
  );
  assert.deepEqual(
    new Set(ready.map(({ id }) => id)),
    new Set([newToday.id, oldToday.id]),
  );
  assert.equal(countReadyDueCards(lib, "meaning", usage), 2);
  assert.equal(countReadyDueCards(lib, "meaning", usage, [unused.word.id]), 0);
  lib.cards[0].card.due = "2999-01-01T00:00:00Z";
  assert.equal(countReadyDueCards(lib, "meaning", usage), 1);

  recordAnswer(lib, unused, 3, "", true);
  lib.cards.at(-1)!.card.due = "2000-01-01T00:00:00Z";
  lib.reviews.at(-1)!.at = "2000-01-01T00:00:00Z";
  assert.equal(countReadyDueCards(lib, "meaning", usage), 1);
  assert.equal(
    countReadyDueCards(lib, "meaning", { ...usage, reviewLimit: 2 }),
    2,
  );
  assert.equal(countReadyDueCards(lib, "meaning", usage, undefined, true), 2);
});
test("review-first order, independent caps, pause and repeated reviews", () => {
  const lib = library();
  const queue = questions(lib, "meaning", true);
  recordAnswer(lib, queue[12], 3, "", true);
  lib.reviews[0].at = new Date(2000, 0, 1).toISOString();
  lib.settings = {
    practice: {
      meaning: {
        autoSpeak: false,
        scope: "default",
        wordIds: [],
        dailyNew: 2,
        dailyReview: 1,
      },
    },
  };
  const limited = limitDailyQueue(lib, "meaning", queue, undefined, undefined, {
    placement: "review-first",
  });
  assert.equal(limited.length, 3);
  assert.equal(limited[0].id, queue[12].id);
  recordAnswer(lib, queue[12], 3, "", true);
  assert.equal(dailyUsage(lib, "meaning").reviews.size, 1);
  assert.equal(limitDailyQueue(lib, "meaning", queue).length, 3);
  lib.settings.practice!.meaning!.dailyNew = 0;
  lib.settings.practice!.meaning!.dailyReview = 0;
  assert.equal(limitDailyQueue(lib, "meaning", queue.slice(0, 12)).length, 0);
  assert.equal(
    limitDailyQueue(lib, "copy", questions(lib, "copy", true)).length,
    15,
  );
});
test("scheduled mixing spreads admitted new cards while preserving due and new order", () => {
  const lib = library();
  const queue = questions(lib, "meaning", true);
  const reviews = queue.slice(0, 7);
  for (const q of reviews) recordAnswer(lib, q, 3, "", true);
  for (const review of lib.reviews) {
    review.at = new Date(2000, 0, 1).toISOString();
  }
  lib.settings = {
    practice: {
      meaning: {
        autoSpeak: false,
        scope: "default",
        wordIds: [],
        dailyNew: 2,
        dailyReview: 6,
      },
    },
  };
  const [firstNew, secondNew] = queue.slice(7);
  const mixed = limitDailyQueue(lib, "meaning", queue, undefined, undefined, {
    newOrder: "alphabetical",
    placement: "mixed",
  });
  assert.deepEqual(mixed, [
    ...reviews.slice(0, 2),
    firstNew,
    ...reviews.slice(2, 5),
    secondNew,
    reviews[5],
  ]);
  lib.settings.practice!.meaning!.dailyNew = 1;
  assert.deepEqual(
    limitDailyQueue(lib, "meaning", queue, undefined, undefined, {
      newOrder: "alphabetical",
      placement: "mixed",
    }),
    [...reviews.slice(0, 3), firstNew, ...reviews.slice(3, 6)],
  );
  lib.settings.practice!.meaning!.dailyNew = 0;
  assert.deepEqual(
    limitDailyQueue(lib, "meaning", queue, undefined, undefined, {
      newOrder: "alphabetical",
      placement: "mixed",
    }),
    reviews.slice(0, 6),
  );
});
test("targeted grading preserves limits, schedules and history without loading the library", async () => {
  const lib = library();
  const queue = questions(lib, "meaning", true);
  const [old, fresh, rejected] = queue;
  recordAnswer(lib, old, 3, "", true);
  lib.reviews[0].at = new Date(2000, 0, 1).toISOString();
  lib.settings = {
    practice: {
      meaning: {
        autoSpeak: false,
        scope: "default",
        wordIds: [],
        dailyNew: 1,
        dailyReview: 1,
      },
    },
  };
  const root = await mkdtemp(join(tmpdir(), "fv-grade-"));
  try {
    const db = new Store(root);
    await db.mutate((l) => Object.assign(l, lib));
    const baseline = await db.load();
    const historicalReview = baseline.reviews[0];
    const noLoad = new Store(root);
    noLoad.load = async () => {
      throw Error("Unexpected full library load");
    };
    const grade = { rating: 3, answer: "", correct: true } as const;
    const save = (q: typeof old) =>
      noLoad.savePracticeAnswer(lib.libraryId, q, grade);
    await save(old);
    await save(old);
    const updated = await noLoad.savePracticeAnswer(lib.libraryId, fresh, {
      ...grade,
      updateMeaningFamiliarity: true,
    });
    assert.equal(updated.familiarity, "known");
    await assert.rejects(save(rejected), /Daily limit reached/);
    await assert.rejects(
      noLoad.savePracticeAnswer("different-library", fresh, grade),
      /Library changed/,
    );
    for (let i = 0; i < 60; i++)
      await noLoad.savePracticeAnswer(lib.libraryId, fresh, {
        ...grade,
        extraPractice: true,
      });
    const copy = questions(lib, "copy", true)[0];
    await save(copy);
    const practice = await db.load(true, false);
    assert.deepEqual(practice.reviews, []);
    const usage = (
      await db.practiceDailyUsage(practice, ["meaning", "spelling"])
    ).get("meaning")!;
    assert.deepEqual([...usage.reviews], [old.id]);
    assert.deepEqual([...usage.newToday], [fresh.id]);
    assert.equal(
      dailySummary(usage, 5, 2, 15, "15m / 69h"),
      [
        "| New | Review |",
        "| :---: | :---: |",
        "| 1 / 1 | 1 / 1 |",
        "",
        "| New\\* | Due\\* | Total | Practice Time |",
        "| :---: | :---: | :---: | :---: |",
        "| 5 | 2 | 15 | 15m / 69h |",
      ].join("\n"),
    );
    await db.setMeta("meaning-reinforcement", {
      libraryId: lib.libraryId,
      tasks: [
        { wordId: old.word.id, remaining: 2, delay: 3 },
        { wordId: fresh.word.id, others: [] },
        { wordId: old.word.id, remaining: 1, delay: 0 },
      ],
    });
    const pending = await db.pendingPracticeChoices(lib.libraryId);
    assert.deepEqual(pending, { questions: 4, words: 2 });
    assert.deepEqual(await db.pendingPracticeChoices("other-library"), {
      questions: 0,
      words: 0,
    });
    assert.equal(
      dailySummary(usage, 5, 2, 15, "12h36m / 69h", pending),
      [
        "| New | Review | Mul-Choice |",
        "| :---: | :---: | :---: |",
        "| 1 / 1 | 1 / 1 | 4 (2) |",
        "",
        "| New\\* | Due\\* | Total | Practice Time |",
        "| :---: | :---: | :---: | :---: |",
        "| 5 | 2 | 15 | 12h36m / 69h |",
      ].join("\n"),
    );
    const actual = await db.load();
    assert.deepEqual(
      actual.reviews.find((r) => r.id === historicalReview.id),
      historicalReview,
    );
    assert.equal(actual.reviews.length, 65);
    assert.equal(actual.cards.length, 2);
    assert.deepEqual(
      actual.words.find((w) => w.id === rejected.word.id),
      baseline.words.find((w) => w.id === rejected.word.id),
    );
    assert.equal(dailyUsage(actual, "meaning").reviews.size, 1);
    assert.equal(dailyUsage(actual, "meaning").newToday.size, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("daily settings persist and reject unsafe values while accepting old libraries", async () => {
  const lib = library();
  validateLibrary(lib);
  lib.settings = {
    practice: {
      spelling: {
        autoSpeak: false,
        scope: "default",
        wordIds: [],
        dailyNew: 5,
        dailyReview: null,
      },
    },
  };
  validateLibrary(lib);
  const root = await mkdtemp(join(tmpdir(), "fv-daily-"));
  try {
    const db = new Store(root);
    await db.mutate((l) => {
      l.settings = lib.settings;
    });
    assert.equal(
      (await new Store(root).load()).settings?.practice?.spelling?.dailyNew,
      5,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  for (const bad of [-1, 1.5, NaN, 100001]) {
    lib.settings.practice!.spelling!.dailyNew = bad;
    assert.throws(() => validateLibrary(lib), /practice settings/);
  }
});
