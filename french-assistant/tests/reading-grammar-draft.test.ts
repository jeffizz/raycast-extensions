import assert from "node:assert/strict";
import test from "node:test";
import { instruction, parseCandidates } from "../src/ai/core";
import {
  readingInstruction,
  libraryGrammarPayload,
  readingGrammarPayload,
} from "../src/ai/reading-analysis";
import {
  mergeReadingDrafts,
  removeTopicDraft,
  parseGrammarDraft,
  storedReadingDrafts,
} from "../src/grammar/draft-model";
import {
  displayExampleTranslations,
  exampleMarkdown,
  sectionContent,
} from "../src/grammar/presentation";

test("inline rendering omits empty example headings without dropping real examples", () => {
  const body = "### Position\n\nBefore the verb.";
  const examples = "### Position\n\n- J’y vais.\n\n### Empty\n\n### Also empty";
  assert.equal(
    sectionContent(body, examples, true),
    body + "\n\n**Examples**\n\n- J’y vais.",
  );
  assert.equal(sectionContent(body, "### Empty", true), body);
});

test("marked example translations toggle independently without changing table columns", () => {
  const example = "| J’y vais. {{zh:我去那里。}} |";
  assert.equal(
    displayExampleTranslations(example, true),
    "| J’y vais.<br>我去那里。 |",
  );
  assert.equal(displayExampleTranslations(example, false), "| J’y vais. |");
  assert.equal(
    displayExampleTranslations("- J’y vais. {{zh:我去那里。}}", true),
    "- J’y vais. — 我去那里。",
  );
  assert.equal(
    displayExampleTranslations("J’y vais.（我去那里。）", false),
    "J’y vais.（我去那里。）",
  );
});

test("section layouts preserve tables and leave ambiguous or unmatched examples separate", () => {
  const table = "| Form | Example |\n| --- | --- |\n| en | J’en veux trois. |";
  const body =
    "### Quantity\n\nKeep the number.\n\n### Position\n\nPlace it before the verb.";
  const examples =
    "### Quantity\n\n" + table + "\n\n### Other\n\n- J’en parle.";
  assert.equal(
    sectionContent(body, examples, false),
    body + "\n\n## Examples\n\n" + examples,
  );
  const inline = sectionContent(body, examples, true);
  assert.ok(inline.includes("**Examples**\n\n" + table + "\n\n### Position"));
  assert.ok(inline.endsWith("## Examples\n\n### Other\n\n- J’en parle."));
  const ambiguous = body + "\n\n### Quantity\n\nAnother rule.";
  assert.equal(
    sectionContent(ambiguous, examples, true),
    sectionContent(ambiguous, examples, false),
  );
  assert.equal(
    sectionContent(body, "J’en parle.", true),
    sectionContent(body, "J’en parle.", false),
  );
});
import { codexArguments } from "../src/ai/codex-cli";

const draft = {
  title: "代词 en",
  aliases: "en, pronom adverbial",
  heading: "数量保留",
  body: "可保留数量。",
  examples: "J’en veux trois.",
};

test("grammar drafting has an independent prompt and leaves reading analysis unchanged", () => {
  assert.equal(instruction("reading"), readingInstruction);
  assert.match(instruction("reading-grammar"), /\bJSON object\b/i);
  assert.notEqual(instruction("reading-grammar"), instruction("reading"));
  assert.deepEqual(parseCandidates('{"items":[]}', "reading-grammar"), []);
  assert.equal(
    parseCandidates(JSON.stringify({ items: [draft] }), "reading-grammar")[0]
      .grammarDraft?.title,
    draft.title,
  );
});

test("valid documents survive omitted metadata and harmless trailing commas", () => {
  const raw =
    '{"title":"Quantité","aliases":null,"notes":null,"document":{"version":1,"blocks":[{"kind":"rule","text":"Keep comma,} in quoted text.",},],},}';
  const parsed = parseGrammarDraft(raw);
  assert.equal(parsed.heading, "Quantité");
  assert.equal(parsed.aliases, "");
  assert.equal(parsed.document?.blocks[0].text, "Keep comma,} in quoted text.");
  assert.throws(
    () => parseGrammarDraft(raw.slice(0, -1)),
    /invalid or incomplete grammar JSON/,
  );
  assert.throws(
    () => parseGrammarDraft(raw.replace('"Quantité"', "[]")),
    /"title" must be/,
  );
});

test("incomplete grammar JSON produces an actionable error", () => {
  assert.throws(
    () => parseGrammarDraft('{"title":"Interrupted"'),
    /invalid or incomplete grammar JSON.*no automatic retry/i,
  );
});

test("grammar drafts cap response count and reject invalid content", () => {
  assert.throws(
    () =>
      parseCandidates(
        JSON.stringify({ items: [draft, draft, draft, draft] }),
        "reading-grammar",
      ),
    /up to three/,
  );
  assert.throws(
    () => parseGrammarDraft(JSON.stringify({ ...draft, body: [] })),
    /usable grammar draft/,
  );
  assert.equal(
    parseGrammarDraft(JSON.stringify(draft)).examples,
    draft.examples,
  );
});

test("image draft examples retain comparisons, usage headings and simple legacy lines", () => {
  const comparison =
    "| Usage | Example |\n| --- | --- |\n| Quantity | J’en veux trois. |";
  const grouped =
    "### Quantity\n\n- J’en veux trois.\n\n### Origin\n\n- J’en sors.";
  assert.equal(exampleMarkdown(comparison), comparison);
  assert.equal(exampleMarkdown(grouped), grouped);
  assert.equal(
    exampleMarkdown("J’en veux trois.\nJ’en sors."),
    "- J’en veux trois.\n- J’en sors.",
  );
  assert.equal(
    parseCandidates(
      JSON.stringify({ ...draft, examples: comparison }),
      "image-grammar",
    )[0].grammarDraft?.examples,
    comparison,
  );
});

test("Codex images are explicit attachments and preserve tool restrictions", () => {
  const base = codexArguments("/tmp/isolated", "model");
  const image = codexArguments(
    "/tmp/isolated",
    "model",
    "/tmp/isolated/source.png",
  );
  assert.deepEqual(
    image.filter((arg) => !arg.startsWith("--image=")),
    base,
  );
  assert.ok(image.includes("--image=/tmp/isolated/source.png"));
  assert.ok(image.includes("features.view_image=false"));
  assert.ok(image.includes("permissions.vocabulary.network.enabled=false"));
});

test("topic and excerpt drafts retain the same example notes as image drafts", () => {
  const example = {
    fr: "Même quand il pleut, je sors.",
    zh: "即使下雨，我也出门。",
    note: "quand 引导时间从句，même 强调让步。",
  };
  const item = {
    title: "Même quand",
    aliases: "让步",
    document: {
      version: 1,
      blocks: [{ kind: "rule", text: "让步", examples: [example] }],
    },
  };
  const raw = JSON.stringify({ items: [item] });
  const image = parseCandidates(JSON.stringify(item), "image-grammar")[0]
    .grammarDraft!;
  for (const task of [
    "library-grammar",
    "topic-grammar",
    "reading-grammar",
  ] as const) {
    assert.match(instruction(task), /JSON object/);
    assert.match(instruction(task), /"note":/);
    const parsed = parseCandidates(raw, task)[0].grammarDraft!;
    assert.deepEqual(parsed.document, image.document);
    assert.deepEqual(parsed.document?.blocks[0].examples?.[0], example);
  }
  assert.deepEqual(parseCandidates('{"items":[]}', "topic-grammar"), []);
  assert.throws(() =>
    parseCandidates(JSON.stringify({ items: [item, item] }), "topic-grammar"),
  );
});

test("supplements stay newest first across storage and excerpt regeneration", () => {
  const base = { ...draft, notes: "" };
  const first = mergeReadingDrafts(
    [base],
    [{ ...base, title: "Même quand" }],
    true,
  );
  const second = mergeReadingDrafts(
    first,
    [{ ...base, title: "Même si" }],
    true,
  );
  const stored = storedReadingDrafts(JSON.parse(JSON.stringify(second)));
  assert.deepEqual(
    stored.map((x) => x.title),
    ["Même si", "Même quand", base.title],
  );
  const next = mergeReadingDrafts(stored, [{ ...base, title: "New" }], false);
  assert.deepEqual(
    next.map((x) => x.title),
    ["Même si", "Même quand", "New"],
  );
  assert.deepEqual(mergeReadingDrafts(next, [], false), next.slice(0, 2));
  assert.throws(() => mergeReadingDrafts(next, [base], true));
  assert.throws(() => removeTopicDraft(next, 2));
  const remaining = removeTopicDraft(next, 1);
  assert.deepEqual(remaining, [next[0], next[2]]);
  assert.equal(mergeReadingDrafts(remaining, [base], true).length, 3);
  assert.equal(
    removeTopicDraft(storedReadingDrafts(Array(3).fill(next[0])), 0).length,
    2,
  );
  assert.throws(() => storedReadingDrafts(Array(10).fill(next[0])));
});

test("library grammar sends only the screened topic and requires one draft", () => {
  const topic = "被影响用 -é，令人……用 -ant";
  assert.deepEqual(JSON.parse(libraryGrammarPayload(" " + topic + " ")), {
    topic,
  });
  for (const input of [
    " ",
    "x".repeat(1001),
    "password=supersecret123",
    "a\0b",
  ])
    assert.throws(() => libraryGrammarPayload(input));
  assert.deepEqual(parseCandidates('{"items":[]}', "library-grammar"), []);
  assert.match(instruction("library-grammar"), /topic alone/);
});

test("topic requests screen both fields and preserve the original excerpt", () => {
  const text = "Même quand il pleut, je sors.";
  const topic = "Même quand";
  assert.deepEqual(JSON.parse(readingGrammarPayload(text, topic)), {
    text,
    topic,
  });
  assert.deepEqual(JSON.parse(readingGrammarPayload(text)), { text });
  assert.throws(() => readingGrammarPayload("", topic));
  assert.throws(() => readingGrammarPayload(text, " "));
  assert.throws(() => readingGrammarPayload(text, "x".repeat(1001)));
});

test("reading and grammar action panels preserve Return and Command-Return order", async () => {
  const { readFile } = await import("node:fs/promises");
  const grammar = await readFile("src/grammar-library.tsx", "utf8");
  const start = grammar.indexOf("const request = (includeTopic");
  const emptyPanel = grammar.slice(
    start,
    grammar.indexOf("const possible = new Map", start),
  );
  assert.match(
    emptyPanel,
    /Generate Related Grammar[\s\S]*?includeTopic && topicAction\(\)[\s\S]*?ModelAction scope="related"/,
  );
  assert.equal(grammar.split("{request(true)}").length - 1, 2);
  const list = grammar.slice(
    grammar.indexOf('<List.Section title="Grammar Drafts">'),
    grammar.indexOf('<List.Section title="Saved Grammar Notes">'),
  );
  assert.match(list, /title="Review as New Note"\s+target=\{\s*<EntryForm/);
  assert.doesNotMatch(list, /<DraftReview/);
  assert.match(
    list,
    /<ActionPanel>\s*<Action.Push\s+title="Open Full Detail"[\s\S]*?\{topicAction\(\)\}\s*\{review\}/,
  );
  assert.match(
    grammar,
    /<ReturnToSplitView \/>\s*\{topicAction\(pop\)\}\s*\{review\}/,
  );
  const reading = await readFile("src/ai/reading-review.tsx", "utf8");
  assert.match(
    reading,
    /title="Speak Original Text"[\s\S]*?<RelatedGrammarAction record=\{record\} \/>\s*<Action\s+title="Continue with AI"/,
  );
});
