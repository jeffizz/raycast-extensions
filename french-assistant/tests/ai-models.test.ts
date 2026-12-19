import { aiTitle } from "../src/ai/core";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseModels,
  recommendations,
  markNew,
  shortlist,
  modelAssessment,
} from "../src/ai/model-catalog";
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

test("shortlists use capability metadata, task, recency and deduplication", () => {
  const m = (id: string) => ({ id, name: id });
  assert.equal(modelAssessment(m("gemini-unknown")).recommended, false);
  for (const id of [
    "gpt-4o-mini-tts",
    "openai/gpt-image-1",
    "embedding",
    "gpt-realtime",
    "audio-mini",
  ])
    assert.ok(modelAssessment(m(id)).blocked, id);
  const names = [
    "gemini-helium",
    "gemini-3.5-flash-lite",
    "gemini-4-neon",
    "gemini-4-neon-preview",
    "gpt-4o-mini-2025-01-01",
    "gpt-image-1",
  ];
  const options = names.map(m);
  assert.equal(
    shortlist(options, "choices", undefined, []).suggested[0].id,
    names[1],
  );
  assert.equal(
    shortlist(options, "grammar", undefined, []).suggested[0].id,
    names[2],
  );
  const previous = options.slice(0, 2);
  const now = 100000000;
  const next = markNew(options, previous, now);
  assert.equal(
    markNew(options, [], now).some((v) => v.discovered),
    false,
  );
  const result = shortlist(next, "reading", names[0], [names[1]], now);
  assert.deepEqual(result.popular, [next[1]]);
  assert.deepEqual(result.fresh, [next[2]]);
  assert.deepEqual(result.suggested, []);
  assert.equal(
    markNew(options, next, now + 31 * 86400000).some((v) => v.discovered),
    false,
  );
  const [vision, text] = parseModels("openrouter", {
    data: [
      {
        id: "a",
        architecture: {
          input_modalities: ["text", "image"],
          output_modalities: ["text"],
        },
        supported_parameters: ["response_format"],
      },
      {
        id: "b",
        architecture: {
          input_modalities: ["text"],
          output_modalities: ["text"],
        },
      },
    ],
  });
  assert.ok(modelAssessment(vision, "ocr").recommended);
  assert.ok(modelAssessment(text, "images").blocked);
  assert.deepEqual(
    shortlist([text, vision], "ocr", undefined, ["b"]).suggested,
    [vision],
  );
});

test("guide picks the best available profile and requires vision evidence", async () => {
  const { guidePick } = await import("../src/ai/model-catalog");
  const list = [
    "gpt-4.1-mini",
    "gpt-4.1",
    "gpt-5-pro",
    "gpt-5-pro-preview",
  ].map((id) => ({ id, name: id }));
  assert.equal(guidePick(list, "choices", "openai"), "gpt-4.1-mini");
  assert.equal(guidePick(list, "grammar", "openai"), "gpt-5-pro");
  assert.equal(guidePick(list, "reading", "openai"), "gpt-4.1");
  assert.equal(guidePick(list.slice(2), "images", "openai"), "");
});
