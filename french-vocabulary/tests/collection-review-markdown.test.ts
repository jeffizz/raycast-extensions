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

test("collection review highlights saved quotes only in the original", () => {
  assert.equal(
    collectionReviewMarkdown("texts", [
      {
        title: "J’en tiens compte et je note (ça).",
        gloss: "J’en tiens compte.",
        quotes: ["j'en tiens compte", "tiens compte", "(ça)", "unmatched"],
      },
    ]),
    "**J’en tiens compte** et je note **(ça)**.\n\nJ’en tiens compte.",
  );
});

test("collection review escapes pipes and keeps each table entry on one line", () => {
  const rows = [{ title: "mot | expression", gloss: "释义\n说明" }];
  for (const kind of ["vocabulary", "collocations"] as const) {
    const lines = collectionReviewMarkdown(kind, rows).split("\n");
    assert.equal(lines.length, 3);
    assert.equal(lines[2], "| mot \\| expression | 释义 说明 |");
  }
});
