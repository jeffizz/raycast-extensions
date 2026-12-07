import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument, renderDocument } from "../src/grammar/document";
import { displayExampleTranslations } from "../src/grammar/presentation";

test("table validation accepts explicit blank cells and identifies mismatched rows", () => {
  const fixture = (row: unknown[]) => ({
    version: 1,
    blocks: [
      { kind: "comparison", table: { headers: ["A", "B"], rows: [row] } },
    ],
  });
  const valid = fixture([{ fr: "Example" }, { fr: "" }]);
  assert.deepEqual(parseDocument(valid), valid);
  assert.throws(
    () => parseDocument(fixture([{ fr: "Example" }])),
    /blocks\[0\]\.table\.rows\[0\]: expected 2 cells, received 1/,
  );
});

test("merged labels from the indefinite pronoun chart remain three numbered peer groups", () => {
  const leaf = (title: string, text: string) => ({ kind: "rule", title, text });
  const document = parseDocument({
    version: 1,
    blocks: [
      {
        kind: "comparison",
        title: "泛指代词列表",
        children: [
          {
            kind: "comparison",
            title: "只能指称人",
            table: {
              headers: ["Form", "Meaning"],
              rows: [[{ fr: "on" }, { fr: "人们" }]],
            },
          },
          leaf("只能指称物", "rien"),
          leaf("指称人或物", "plusieurs"),
        ],
      },
      {
        kind: "rule",
        title: "主要用法",
        children: [leaf("用作主语", "Certains disent oui.")],
      },
      leaf("注意事项", "Use de before a modifying adjective."),
    ],
  });
  const markdown = renderDocument(document, true);
  assert.deepEqual(markdown.match(/^## .+$/gm), [
    "## 1. 泛指代词列表",
    "## 2. 主要用法",
    "## 3. 注意事项",
  ]);
  assert.match(markdown, /### 1\.1\. 只能指称人/);
  assert.match(markdown, /### 2\.1\. 用作主语/);
  assert.match(markdown, /\| on \| 人们 \|/);
  assert.doesNotMatch(markdown, /\*\*Examples\*\*/);
});

test("nested grammar groups use one set of numbers and keep grammar notes when translations are hidden", () => {
  const document = parseDocument({
    version: 1,
    blocks: [
      { kind: "rule", title: "1. Avec avoir", text: "Rule" },
      {
        kind: "rule",
        title: "Avec être",
        children: [
          {
            kind: "rule",
            title: "2.1. Verbes pronominaux",
            examples: [
              {
                fr: "Elle s’est `levée` tôt.",
                zh: "她起得很早。",
                note: "se 是直接宾语。",
              },
            ],
          },
        ],
      },
      { kind: "note", text: "Unlabelled note" },
    ],
  });
  const markdown = renderDocument(document, true);
  assert.match(markdown, /## 1\. Avec avoir/);
  assert.match(markdown, /### 2\.1\. Verbes pronominaux/);
  assert.doesNotMatch(markdown, /Group|\(1\)|1\. 1\./);
  assert.match(markdown, /`levée`/);
  assert.match(displayExampleTranslations(markdown, false), /se 是直接宾语/);
  assert.doesNotMatch(
    displayExampleTranslations(markdown, false),
    /她起得很早/,
  );
});
