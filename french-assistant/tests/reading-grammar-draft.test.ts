import assert from "node:assert/strict";
import test from "node:test";
import { instruction, parseCandidates } from "../src/ai/core";
import { readingInstruction } from "../src/ai/reading-analysis";
import { parseGrammarDraft } from "../src/grammar/draft-model";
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
