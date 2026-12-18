import { aiTitle } from "../src/ai/core";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseModels, recommendations } from "../src/ai/model-catalog";
test("model discovery normalizes IDs and filters non-generation Gemini models", () => {
  assert.deepEqual(
    parseModels("gemini", {
      models: [
        {
          name: "models/gemini-new",
          displayName: "New",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/embedding",
          supportedGenerationMethods: ["embedContent"],
        },
      ],
    }),
    [{ id: "gemini-new", name: "New" }],
  );
  assert.deepEqual(
    parseModels("openai", {
      data: [{ id: "z" }, { id: "a" }, { id: "a" }, { id: 9 }],
    }),
    [
      { id: "a", name: "a" },
      { id: "z", name: "z" },
    ],
  );
  for (const provider of [
    "openai",
    "gemini",
    "deepseek",
    "openrouter",
  ] as const)
    assert.ok(recommendations[provider].includes("Not selected automatically"));
});
test("AI settings use a model picker instead of manual model IDs", () => {
  const settings = readFileSync(
    new URL("../src/ai/settings.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(settings.includes('model: initial?.model ?? ""'));
  assert.ok(settings.includes('title="Refresh Models"'));
  assert.ok(settings.includes('title="Choose Model"'));
  assert.ok(!settings.includes('<Form.TextField title="Model ID"'));
  assert.ok(settings.includes("<ModelPicker"));
});

test("action labels distinguish saved providers, Codex CLI and unselected models", () => {
  assert.equal(aiTitle("Generate", "gemini"), "Generate (Gemini)");
  assert.equal(aiTitle("Regenerate", "openai"), "Regenerate (OpenAI)");
  assert.equal(aiTitle("Regenerate", "codex-cli"), "Regenerate (Codex CLI)");
  assert.equal(aiTitle("Generate", "codex"), "Generate (Codex CLI)");
  assert.equal(aiTitle("Generate", "openrouter"), "Generate (OpenRouter)");
  assert.equal(aiTitle("Generate", "deepseek"), "Generate (DeepSeek)");
  assert.equal(aiTitle("Choose Model"), "Choose Model");
});
