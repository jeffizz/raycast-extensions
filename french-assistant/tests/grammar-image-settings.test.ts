import assert from "node:assert/strict";
import test from "node:test";
import type { AIConfig } from "../src/ai/client";
import {
  imageParameters,
  imagePreferences,
  thinkingChoices,
} from "../src/grammar/image-settings";
import { parseDocument, renderDocument } from "../src/grammar/document";

test("image settings map to provider-specific options without sending incompatible Gemini modes", () => {
  const config: AIConfig = {
    provider: "gemini",
    model: "models/gemini-4-hydrogen",
    key: "",
  };
  assert.deepEqual(imageParameters(config, imagePreferences(config)), {
    maxOutputTokens: 8000,
  });
  assert.deepEqual(
    imageParameters(config, imagePreferences(config, { thinking: "low" })),
    { maxOutputTokens: 8000, thinkingConfig: { thinkingLevel: "LOW" } },
  );
  assert.ok(!thinkingChoices(config).includes("minimal"));
  const deepseek: AIConfig = {
    provider: "deepseek",
    model: "deepseek-flash",
    key: "",
  };
  assert.deepEqual(thinkingChoices(deepseek), [
    "disabled",
    "low",
    "high",
    "max",
  ]);
  assert.equal(
    imagePreferences(deepseek, { thinking: "enabled" }).thinking,
    "high",
  );
  assert.deepEqual(
    imageParameters(deepseek, imagePreferences(deepseek, { thinking: "low" })),
    {
      max_tokens: 8000,
      thinking: { type: "enabled" },
      reasoning_effort: "low",
    },
  );
  assert.throws(() => imagePreferences(config, { maxTokens: 0 }));
  assert.deepEqual(
    imageParameters(
      { ...config, provider: "openai" },
      { maxTokens: 9000, thinking: "low" },
    ),
    { max_completion_tokens: 9000, reasoning_effort: "low" },
  );
  assert.deepEqual(
    imageParameters(
      { ...config, provider: "openrouter" },
      { maxTokens: 9000, thinking: "low" },
    ),
    { max_tokens: 9000, reasoning: { effort: "low" } },
  );
  assert.deepEqual(
    imageParameters(
      { ...config, connection: "codex" },
      { maxTokens: 9000, thinking: "medium" },
    ),
    { model_reasoning_effort: "medium" },
  );
});

test("example tables line-break notes and independently hide notes or translations", () => {
  const example = {
    fr: "J’y vais.",
    zh: "我去那里。",
    note: "指出 | 位置 <tag>",
  };
  const doc = parseDocument({
    version: 1,
    blocks: [
      {
        kind: "rule",
        examples: [example],
        table: { headers: ["Form"], rows: [[example]] },
      },
    ],
  });
  const escape = (s: string) => s.replace(/</g, "&lt;");
  const both = renderDocument(doc, true, {
    escape,
    notes: true,
    translations: true,
  });
  assert.ok(
    both.includes("| J’y vais. | 我去那里。<br>（指出 \\| 位置 &lt;tag>） |"),
  );
  assert.ok(
    both.includes("| J’y vais.<br>我去那里。<br>（指出 \\| 位置 &lt;tag>） |"),
  );
  assert.doesNotMatch(
    renderDocument(doc, true, { escape, notes: false, translations: true }),
    /指出/,
  );
  const notesOnly = renderDocument(doc, false, {
    escape,
    notes: true,
    translations: false,
  });
  assert.ok(notesOnly.includes("| Example | Note |"));
  assert.ok(notesOnly.includes("| J’y vais. | 指出 \\| 位置 &lt;tag> |"));
  assert.ok(notesOnly.includes("| J’y vais.<br>（指出 \\| 位置 &lt;tag>） |"));
  assert.doesNotMatch(notesOnly, /我去那里|Translation/);
  assert.doesNotMatch(both, /\*\*Examples\*\*/);
  assert.match(notesOnly, /## Examples/);
  const originalOnly = renderDocument(doc, true, {
    escape,
    notes: false,
    translations: false,
  });
  assert.ok(originalOnly.includes("| Example |\n| --- |\n| J’y vais. |"));
  assert.doesNotMatch(originalOnly, /指出|我去那里/);
});
