import {
  reviewActions,
  initialHistoryView,
  readingReviewActions,
  overviewTitles,
} from "../src/ai/collection-review-actions";
import assert from "node:assert/strict";
import test from "node:test";
import { collectionReviewMarkdown } from "../src/ai/collection-review-markdown";

test("collection review renders originals and translations in input order", () => {
  assert.equal(
    collectionReviewMarkdown("texts", [
      { title: "Première phrase.", gloss: "第一句。" },
      { title: "Deuxième phrase.", gloss: "第二句。" },
    ]),
    "Première phrase.\n\n第一句。\n\n---\n\nDeuxième phrase.\n\n第二句。",
  );
});

test("collection review leaves originals and translations unhighlighted", () => {
  assert.equal(
    collectionReviewMarkdown("texts", [
      {
        title: "J’en tiens compte et je note (ça).",
        gloss: "J’en tiens compte.",
      },
    ]),
    "J’en tiens compte et je note (ça).\n\nJ’en tiens compte.",
  );
});

test("collection vocabulary table includes the full recommended sense", () => {
  const table = collectionReviewMarkdown("vocabulary", [
    {
      title: "trouver",
      gloss: "找到",
      candidate: {
        headword: "trouver",
        quote: "trouvé",
        pos: "v.t.",
        ipa: "tʁu.ve",
        zh: "找到",
        en: "to find",
        reason: "Common verb",
        sentence: 1,
      },
    },
  ]);
  assert.ok(
    table.includes(
      "| trouver | v.t. | /tʁu.ve/ | 找到 | to find | Common verb |",
    ),
  );
});

test("collection review escapes pipes and keeps each table entry on one line", () => {
  const rows = [{ title: "mot | expression", gloss: "释义\n说明" }];
  for (const kind of ["vocabulary", "collocations"] as const) {
    const lines = collectionReviewMarkdown(kind, rows).split("\n");
    assert.equal(lines.length, 3);
    assert.equal(
      lines[2],
      kind === "vocabulary"
        ? "| mot \\| expression |  |  | 释义 说明 |  |  |"
        : "| mot \\| expression | 释义 说明 |",
    );
  }
});

test("collection review occupies the secondary action slot with or without a selected analysis", () => {
  for (const id of ["inbox", "custom"]) {
    assert.deepEqual(reviewActions(id, true, false), [
      "texts",
      ...(id === "custom" ? ["addText"] : []),
      "collocations",
      "vocabulary",
      "images",
    ]);
    assert.deepEqual(reviewActions(id, false, false), [
      "images",
      "texts",
      ...(id === "custom" ? ["addText"] : []),
      "collocations",
      "vocabulary",
    ]);
  }
  assert.deepEqual(reviewActions("custom", true, true), [
    "document",
    "texts",
    "collocations",
    "vocabulary",
    "images",
  ]);
  assert.deepEqual(reviewActions("custom", false, true), [
    "images",
    "document",
    "texts",
    "collocations",
    "vocabulary",
  ]);
  assert.equal(overviewTitles.texts, "Analyses");
  assert.deepEqual(reviewActions("all", true, true), []);
  assert.deepEqual(reviewActions("temporary", true, true), []);
});

test("history opens saved Text only for the selected custom collection", () => {
  const texts = new Set(["custom", "all", "temporary", "inbox"]);
  for (const id of ["all", "temporary", "inbox"]) {
    assert.equal(initialHistoryView(id), "history");
    assert.equal(initialHistoryView(id, texts), "history");
  }
  assert.equal(initialHistoryView("custom"), "loading");
  assert.equal(initialHistoryView("custom", texts), "reading");
  assert.equal(initialHistoryView("other", texts), "history");
  assert.deepEqual(readingReviewActions, [
    "collocations",
    "vocabulary",
    "images",
  ]);
});

test("history waits for the local auto-open preference and skips Text when disabled", () => {
  const texts = new Set(["custom"]);
  assert.equal(initialHistoryView("custom", texts, "loading"), "loading");
  assert.equal(initialHistoryView("custom", texts, false), "history");
  assert.equal(initialHistoryView("custom", undefined, false), "history");
  assert.equal(initialHistoryView("custom", texts, true), "reading");
  assert.equal(initialHistoryView("custom", texts), "reading");
});
