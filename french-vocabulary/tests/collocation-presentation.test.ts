import test from "node:test";
import assert from "node:assert/strict";
import {
  collocationDetailMarkdown,
  collocationSelection,
  inlineCollocationExample,
  inlineExampleId,
} from "../src/core/collocation-presentation";

test("only the expanded preview is skipped, even across word groups", () => {
  const ids = ["tenir:1", "tenir:2", "voir:1"];
  assert.equal(
    collocationSelection(ids, ids[0], inlineExampleId(ids[0])),
    ids[1],
  );
  assert.equal(
    collocationSelection(ids, ids[1], inlineExampleId(ids[1])),
    ids[2],
  );
  assert.equal(collocationSelection(ids, ids[2], ids[1]), ids[1]);
  assert.equal(
    collocationSelection(ids, ids[2], inlineExampleId(ids[2])),
    ids[2],
  );
  assert.equal(
    collocationSelection(ids, ids[2], inlineExampleId(ids[1])),
    undefined,
  );
  assert.equal(
    collocationSelection(ids, undefined, inlineExampleId(ids[0])),
    undefined,
  );
  assert.equal(collocationSelection(ids, ids[0], null), undefined);
});

test("the detail separates the example and translation while the list uses a subtitle", () => {
  const row = {
    word: "rencontres",
    pos: "n.f.pl.",
    zh: "相遇",
    en: "meetings / encounters",
    pattern: "faire des rencontres",
    meaning: "结识人",
    french: "On fait\n des rencontres.",
    translation: "我们会结识一些人。",
  };
  assert.deepEqual(inlineCollocationExample(row.french, row.translation), {
    title: "On fait des rencontres.",
    subtitle: "我们会结识一些人。",
  });
  assert.equal(inlineCollocationExample(row.french, " ").subtitle, undefined);
  assert.equal(
    collocationDetailMarkdown(row),
    [
      "**rencontres** · n.f.pl. · 相遇 · meetings / encounters",
      "## faire des rencontres",
      "结识人",
      "---",
      "On fait des rencontres.",
      "我们会结识一些人。",
    ].join("\n\n"),
  );
  assert.match(
    collocationDetailMarkdown(row, "en-only"),
    /^\*\*rencontres\*\* · n\.f\.pl\. · meetings \/ encounters\n/,
  );
});
