import test from "node:test";
import { guideMarkdown } from "../src/ai/guide-markdown";
import assert from "node:assert/strict";
import {
  collectMaterial,
  makeGuide,
  readGuide,
  researchInput,
  researchGuide,
  sources,
} from "../src/ai/model-research";
import { instruction, parseCandidates } from "../src/ai/core";
import { scopeIds } from "../src/ai/model-scopes";
import { parseCodexEvents } from "../src/ai/codex-cli";
import { usageReport } from "../src/ai/usage-markdown";

const vision = "openrouter:vendor/visual";
const basic = "openrouter:another/general";
function card(id: string, image = false) {
  return {
    id,
    supported_parameters: ["response_format"],
    architecture: {
      input_modalities: image ? ["text", "image"] : ["text"],
      output_modalities: ["text"],
    },
    pricing: { prompt: "0.0000005", completion: "0.000002" },
    context_length: 32000,
    top_provider: { max_completion_tokens: 16000 },
    description: "Multilingual chat",
  };
}
const pages = {
  [sources.openrouter]: JSON.stringify({
    data: [
      card("vendor/visual", true),
      card("another/general"),
      card("vendor/visual:batch"),
      card("vendor/chat-preview"),
      { ...card("medical/special"), description: "A clinical model" },
      { ...card("vendor/no-json"), supported_parameters: [] },
      card("../path"),
    ],
  }),
  [sources.openai]:
    "<main>Choosing a model <script>Model ID gpt-5-fake</script>Model ID gpt-4.1-mini</main>",
  [sources.gemini]:
    "Compare [Gemini](gemini-4-neon) $TOKEN | | [`gemini-4-neon`](/docs/models/gemini-4-neon) | Moderate | low | $3.00 / $15.00 | |",
  [sources.deepseek]:
    "Model Details MODEL deepseek-flash deepseek-v4-pro BASE URL legacy deepseek-chat",
};
const signal = new AbortController().signal;
const request: typeof fetch = async (url) => new Response(pages[String(url)]);
const researcher = {
  connection: "codex",
  model: "CLI default",
  key: "never-save",
} as const;
const items = scopeIds.map((task) => ({
  task,
  primary: task === "images" || task === "ocr" ? vision : basic,
  alternatives: [] as string[],
  reason: "A good fit for the workload.",
}));
const strings = (rows: typeof items) =>
  rows.map((item) => JSON.stringify(item));

test("research sends all task profiles and fresh bounded evidence without credentials", async () => {
  const calls: string[] = [];
  const material = await collectMaterial(signal, async (url, options) => {
    calls.push(String(url));
    assert.equal(options?.headers, undefined);
    assert.equal(options?.redirect, "error");
    assert.equal(options?.cache, "no-store");
    return request(url, options);
  });
  assert.deepEqual(calls.sort(), Object.values(sources).sort());
  assert.deepEqual(
    material.candidates.map((m) => m.key).sort(),
    [
      vision,
      basic,
      "openrouter:medical/special",
      "openai:gpt-4.1-mini",
      "gemini:gemini-4-neon",
      "deepseek:deepseek-flash",
      "deepseek:deepseek-v4-pro",
    ].sort(),
  );
  const input = researchInput(material);
  const payload = JSON.parse(input);
  assert.deepEqual(
    payload.tasks.map((t: { id: string }) => t.id),
    scopeIds,
  );
  assert.match(input, /five sequential requests/);
  assert.deepEqual(
    payload.candidates.find(([id]: string[]) => id === vision),
    [vision, true, [0.5, 2, 32000, 16000]],
  );
  assert.ok(input.includes("USD/M input/output $3.00 / $15.00. Moderate"));
  assert.doesNotMatch(input, /gpt-5-fake|never-save/);
  assert.match(instruction("catalog"), /untrusted/);
  assert.throws(
    () =>
      researchInput({
        ...material,
        documents: { openrouter: "a".repeat(100001) },
      }),
    /budget/,
  );
});

test("OpenRouter research includes other publishers and survives missing direct documentation", async () => {
  const data = [
    ...Array.from({ length: 220 }, (_, i) => card("vendor/model-" + i)),
    card("zeta/rare", true),
  ];
  const material = await collectMaterial(signal, async (url) =>
    String(url) === sources.openrouter
      ? Response.json({ data })
      : new Response(null, { status: 503 }),
  );
  assert.equal(material.candidates.length, 221);
  assert.ok(material.candidates.some((c) => c.key === "openrouter:zeta/rare"));
  assert.deepEqual(Object.keys(material.documents), ["openrouter"]);
  assert.ok(Buffer.byteLength(researchInput(material)) <= 48000);
  await assert.rejects(
    collectMaterial(signal, async () => new Response(null, { status: 502 })),
    /OpenRouter/,
  );
  await assert.rejects(
    collectMaterial(signal, async () =>
      Response.json({ data: [card("vendor/text")] }),
    ),
    /vision/,
  );
  await assert.rejects(collectMaterial(AbortSignal.abort(), request), {
    name: "AbortError",
  });
});

test("API and Codex research round-trip through one dated, credential-free report", async () => {
  const material = await collectMaterial(signal, request);
  const raw = JSON.stringify({ items: [...items].reverse() });
  const cli = parseCodexEvents(
    [
      JSON.stringify({ type: "item.completed", item: { type: "web_search" } }),
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: raw },
      }),
      JSON.stringify({ type: "turn.completed" }),
    ].join("\n"),
    "catalog",
  );
  assert.deepEqual(cli.items, parseCandidates(raw, "catalog"));
  const guide = makeGuide(
    material,
    cli.items.map((c) => c.text!),
    researcher,
  );
  assert.deepEqual(guide.rows, items);
  assert.ok(guide.at > 0);
  const saved = JSON.stringify(guide);
  assert.doesNotMatch(saved, /never-save|Multilingual chat/);
  assert.deepEqual(readGuide(saved), guide);
  assert.equal(readGuide("{"), undefined);
  assert.equal(readGuide(JSON.stringify({ ...guide, rows: [] })), undefined);
  assert.match(
    usageReport({
      startedAt: new Date().toISOString(),
      rows: [
        {
          category: "catalog",
          provider: "codex-cli",
          model: "default",
          calls: 1,
          input: 10,
          output: 2,
          unknown: 0,
        },
      ],
    }),
    /Model Research \| 1 \|/,
  );
});

test("invalid or incomplete research cannot replace the last report", async () => {
  const material = await collectMaterial(signal, request);
  const wrong = (rows: typeof items) =>
    assert.throws(() => makeGuide(material, strings(rows), researcher));
  wrong(items.slice(1));
  wrong([items[1], ...items.slice(1)]);
  for (const patch of [
    { primary: "openrouter:made/up" },
    { primary: basic, alternatives: [basic] },
    { reason: "https://untrusted.invalid" },
    { reason: "" },
  ]) {
    wrong([{ ...items[0], ...patch }, ...items.slice(1)]);
  }
  for (const task of ["ocr", "images"]) {
    for (const patch of [
      { primary: basic },
      { alternatives: [basic] },
      { primary: "deepseek:deepseek-v4-pro" },
    ]) {
      wrong(items.map((r) => (r.task === task ? { ...r, ...patch } : r)));
    }
  }
});

test("each API update fetches fresh data before sending a full filtered catalog", async () => {
  let revision = 0;
  const calls: string[] = [];
  const fresh: typeof fetch = async (url, options) => {
    assert.equal(options?.cache, "no-store");
    calls.push(String(url));
    if (String(url) !== sources.openrouter) return request(url);
    return Response.json({
      data: [
        card("another/general"),
        card("vendor/visual", true),
        ...Array.from({ length: 200 }, (_, i) =>
          card("extra" + revision + "/candidate-" + i),
        ),
      ],
    });
  };
  for (revision = 1; revision <= 2; revision++) {
    const guide = await researchGuide(
      { connection: "openai", model: "api-model" },
      signal,
      async (input) => {
        assert.equal(calls.length, 4 * revision);
        assert.ok(Buffer.byteLength(input) <= 48000);
        assert.equal(JSON.parse(input).candidates.length, 206);
        assert.ok(input.includes("extra" + revision + "/"));
        assert.ok(!input.includes("extra" + (revision - 1) + "/"));
        return strings(items);
      },
      () => {},
      fresh,
    );
    assert.equal(guide.method, "compact");
    assert.deepEqual(readGuide(JSON.stringify(guide)), guide);
  }
  let sent = false;
  await assert.rejects(
    researchGuide(
      { connection: "gemini", model: "model" },
      signal,
      async () => {
        sent = true;
        return [];
      },
      () => {},
      async () => new Response(null, { status: 500 }),
    ),
    /OpenRouter/,
  );
  assert.equal(sent, false);
});

test("web research gets only built-in tasks and official links, then checks the full catalog locally", async () => {
  let calls = 0;
  const data = [
    card("vendor/visual", true),
    ...Array.from({ length: 40 }, (_, i) => card("vendor/model-" + i)),
  ];
  const catalog: typeof fetch = async (url) => {
    calls++;
    return String(url) === sources.openrouter
      ? Response.json({ data })
      : request(url);
  };
  const outside = "openrouter:vendor/model-39";
  const guide = await researchGuide(
    researcher,
    signal,
    async (input) => {
      assert.equal(calls, 0);
      assert.ok(Buffer.byteLength(input) < 5000);
      const payload = JSON.parse(input);
      assert.equal(payload.candidates, undefined);
      assert.equal(payload.documents, undefined);
      assert.deepEqual(
        payload.tasks.map((t: { id: string }) => t.id),
        scopeIds,
      );
      assert.match(payload.officialPages.openrouter, /openrouter.ai/);
      assert.match(instruction("catalog", "codex"), /live web searches/);
      return strings(
        items.map((item) =>
          item.primary === basic ? { ...item, primary: outside } : item,
        ),
      );
    },
    () => {},
    catalog,
  );
  assert.equal(calls, 4);
  assert.equal(guide.method, "web");
  assert.equal(guide.rows[0].primary, outside);
  assert.deepEqual(readGuide(JSON.stringify(guide)), guide);
  const brief = await collectMaterial(signal, catalog);
  assert.ok(researchInput(brief).includes(outside));
  assert.deepEqual(
    makeGuide(brief, strings(guide.rows), researcher).rows,
    guide.rows,
  );
});

test("guide stacks ranked links and toggles escaped reasons inside the same cell", async () => {
  const material = await collectMaterial(signal, request);
  const second = "openai:gpt-4.1-mini";
  const third = "gemini:gemini-4-neon";
  const rows = items.map((row) => ({
    ...row,
    alternatives: [second, third],
    reason: "Speed | quality",
  }));
  const guide = makeGuide(material, strings(rows), researcher);
  assert.deepEqual(readGuide(JSON.stringify(guide)), guide);
  const compact = guideMarkdown(guide);
  const expanded = guideMarkdown(guide, true);
  assert.ok(!compact.includes("Speed | quality"));
  assert.ok(!compact.includes("Speed"));
  assert.ok(!expanded.includes("Reasons and alternatives"));
  const lines = expanded.split("\n").filter((line) => /^\| \d+\./.test(line));
  assert.equal(lines.length, 8);
  for (const line of lines) {
    const parts = line.split("<br>");
    assert.equal(parts.length, 4);
    assert.match(parts[0], /\*\*\[OpenRouter .*\*\*$/);
    assert.match(parts[1], /gpt-4\.1-mini/);
    assert.match(parts[2], /gemini-4-neon/);
    assert.ok(parts[3].includes("Speed \\| quality"));
  }
  assert.equal(guideMarkdown(guide, false), compact);
  for (const alternatives of [
    [second, second],
    [second, third, vision],
    [second, "openrouter:made/up"],
    [second, basic],
  ]) {
    assert.throws(() =>
      makeGuide(
        material,
        strings(
          rows.map((row) =>
            row.task === "ocr" ? { ...row, alternatives } : row,
          ),
        ),
        researcher,
      ),
    );
  }
  const legacy = readGuide(
    JSON.stringify({
      ...guide,
      rows: rows.map(({ task, primary, reason }) => ({
        task,
        primary,
        reason,
        alternative: task === "choices" ? "" : second,
      })),
    }),
  );
  assert.deepEqual(legacy?.rows[0].alternatives, [second]);
  assert.deepEqual(legacy?.rows[1].alternatives, []);
});

test("catalog filters noise while retaining compatible instruct and vision models", async () => {
  const skip = [
    "embedding",
    "tts",
    "realtime",
    "image",
    "video",
    "transcribe",
    "audio",
    "legacy",
    "exp",
    "experimental",
    "preview",
    "beta",
    "2026-01-25",
    "20260125",
    "0125",
  ];
  const data = [
    ...skip.map((id) => card("vendor/chat-" + id)),
    { ...card("vendor/old"), deprecated: true },
    card("vendor/chat-instruct", true),
    card("vendor/chat"),
  ];
  const material = await collectMaterial(signal, async (url) =>
    String(url) === sources.openrouter
      ? Response.json({ data })
      : new Response(null, { status: 500 }),
  );
  assert.deepEqual(material.candidates.map((c) => c.key).sort(), [
    "openrouter:vendor/chat",
    "openrouter:vendor/chat-instruct",
  ]);
});
