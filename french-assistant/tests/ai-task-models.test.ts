import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import {
  pickerConnections,
  scopeIds,
  scopes,
  taskScopes,
  selectionOf,
} from "../src/ai/model-scopes";
import type { AIConfig } from "../src/ai/client";

// Exercise the real storage boundary with an isolated Raycast LocalStorage per test.
const bundled = buildSync({
  stdin: {
    contents:
      'export * from "./src/ai/usage"; export * from "./src/ai/models"; export * from "./src/ai/model-preferences"; export {getConfig,getAPIConfig,getCodexConfig} from "./src/ai/client";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: "node",
  write: false,
  format: "cjs",
  external: ["@raycast/api"],
}).outputFiles[0].text;
function setup(supportPath = "/unused") {
  const values = new Map<string, string>();
  const LocalStorage = {
    getItem: async (key: string) => values.get(key),
    setItem: async (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: async (key: string) => {
      values.delete(key);
    },
  };
  const load = createRequire(import.meta.url);
  const mod = { exports: {} };
  new Function("module", "require", bundled)(mod, (id: string) =>
    id === "@raycast/api"
      ? { LocalStorage, environment: { supportPath } }
      : load(id),
  );
  return {
    values,
    ...(mod.exports as typeof import("../src/ai/model-preferences") &
      typeof import("../src/ai/client") &
      typeof import("../src/ai/usage") &
      typeof import("../src/ai/models")),
  };
}
const api: AIConfig = {
  connection: "api",
  provider: "gemini",
  key: "example-secret",
  model: "first",
};
const another: AIConfig = {
  ...api,
  provider: "openai",
  model: "second",
  key: "other-secret",
};

test("each of the eight task groups selects only its own model and can go back to following the global choice", async () => {
  const m = setup();
  await m.saveAPIConnection(api, true);
  assert.equal(scopeIds.length, 8);
  for (const scope of scopeIds) {
    await m.preferences.save(scope, { connection: "gemini", model: scope });
    const models = await m.displayModels();
    assert.equal(models[scope].status, "Custom");
    assert.ok(!JSON.stringify(models).includes("secret"));
    for (const [task, id] of Object.entries(taskScopes)) {
      const result = await m.getTaskConfig(task as keyof typeof taskScopes);
      assert.equal(result.model, id === scope ? scope : "first");
    }
    await m.preferences.save(scope);
    assert.equal((await m.displayModels())[scope].status, "Default");
    assert.equal((await m.getScopeConfig(scope)).model, "first");
  }
});
test("a pinned model identical to the default stays pinned after switching globals and changing credentials", async () => {
  const m = setup();
  await m.saveAPIConnection(api, true);
  await m.preferences.save("reading", selectionOf(api));
  await m.saveAPIConnection(another, false);
  assert.deepEqual(await m.getConfig(), api);
  await m.activate(another);
  await m.saveAPIConnection(
    { ...api, model: "provider preference", key: "rotated" },
    false,
  );
  assert.deepEqual(await m.getTaskConfig("reading-chat"), {
    ...api,
    key: "rotated",
  });
  assert.deepEqual(await m.getTaskConfig("chat"), another);
  assert.equal((await m.displayModels()).reading.status, "Custom");
  assert.deepEqual(
    JSON.parse(m.values.get(scopes.reading[2])!),
    selectionOf(api),
  );
  await m.saveAPIConnection({ ...another, key: "new", model: "unused" }, false);
  assert.deepEqual(await m.getConfig(), { ...another, key: "new" });
});
test("existing text and grammar selections resolve without a configured global model, with isolated parameter keys", async () => {
  const m = setup();
  await m.saveAPIConnection(api, false);
  const before = await m.displayModels();
  assert.equal(before.global.status, "Not Configured");
  for (const [id, key] of [
    ["translation", "collection-text-model"],
    ["ocr", "collection-image-model"],
    ["related", "reading-grammar-model-v1"],
    ["images", "grammar-image-model-v1"],
  ] as const) {
    m.values.set(key, JSON.stringify({ connection: "gemini", model: id }));
    assert.equal((await m.getScopeConfig(id)).model, id);
  }
  const params = { maxTokens: 2048, thinking: "default" };
  m.values.set(m.parameterKey("images", api), JSON.stringify(params));
  assert.deepEqual(await m.loadParameters("images", api), params);
  assert.notDeepEqual(await m.loadParameters("related", api), params);
  assert.notEqual(
    m.parameterKey("images", another),
    m.parameterKey("images", api),
  );
});
test("missing keys, invalid overrides and incompatible vision settings never fall through to another provider", async () => {
  const m = setup();
  await m.saveAPIConnection(api, true);
  await m.preferences.save("choices", selectionOf(another));
  await assert.rejects(m.getTaskConfig("multiple-choice"), /unavailable/);
  assert.equal((await m.displayModels()).choices.status, "Unavailable");
  m.values.set(scopes.reading[2], "{}");
  await assert.rejects(m.getTaskConfig("reading"), /Invalid/);
  await m.saveAPIConnection({ ...another, provider: "deepseek" }, true);
  await assert.rejects(m.getScopeConfig("images"), /vision/);
  await assert.rejects(m.getTaskConfig("collection-image"), /vision/);
  assert.equal((await m.getTaskConfig("collection-text")).provider, "deepseek");
});
test("CLI configuration, active CLI model, API retry and task overrides stay independent", async () => {
  const m = setup();
  m.values.set("vocabulary-ai-config-v1", JSON.stringify(api));
  await m.saveCLIConnection("/example", "configured", false);
  assert.deepEqual(await m.getConfig(), api);
  await m.saveCLIConnection("/example", "configured", true);
  await m.preferences.save("related", { connection: "codex", model: "custom" });
  await m.saveCLIConnection("/new", "changed", false);
  assert.equal((await m.getConfig()).model, "configured");
  assert.equal((await m.getCodexConfig()).model, "changed");
  const pinned = await m.getTaskConfig("topic-grammar");
  assert.equal(pinned.model, "custom");
  assert.equal(pinned.cliPath, "/new");
  assert.deepEqual(await m.getAPIConfig(), api);
  await m.activate(api);
  assert.equal((await m.getTaskConfig("reading-grammar")).model, "custom");
  assert.deepEqual(await m.getTaskConfig("library-grammar"), api);
});

test("the picker starts on the effective provider and exact model for every entry point without changing preferences", async () => {
  const m = setup();
  await m.saveCLIConnection("/test/cli", "configured-cli", true);
  await m.saveAPIConnection(another, false);
  await m.saveAPIConnection(api, false);
  const custom = { connection: "gemini", model: "task-model" } as const;
  for (const scope of scopeIds) {
    await m.preferences.save(scope, custom);
    const before = [...m.values];
    const { configs, initial } = await m.loadPicker(scope);
    assert.deepEqual(initial, custom);
    assert.deepEqual(pickerConnections(configs, initial?.connection), [
      "gemini",
      "openai",
      "codex",
    ]);
    assert.deepEqual([...m.values], before);
    await m.preferences.save(scope);
    assert.deepEqual((await m.loadPicker(scope)).initial, {
      connection: "codex",
      model: "configured-cli",
    });
  }
  await m.activate({ ...api, model: "global-model" });
  const global = { connection: "gemini", model: "global-model" };
  assert.deepEqual((await m.loadPicker("global")).initial, global);
  assert.deepEqual((await m.loadPicker("reading")).initial, global);
  await m.preferences.save("reading", {
    connection: "codex",
    model: "task-cli",
  });
  assert.deepEqual((await m.loadPicker("reading")).initial, {
    connection: "codex",
    model: "task-cli",
  });
  assert.deepEqual((await m.loadPicker("translation")).initial, global);
});
test("a missing provider key keeps the pinned choice visible and manual switching puts the new connection first", async () => {
  const m = setup();
  await m.saveAPIConnection(api, true);
  await m.preferences.save("reading", selectionOf(another));
  const { configs, initial } = await m.loadPicker("reading");
  assert.deepEqual(initial, selectionOf(another));
  assert.equal(pickerConnections(configs, initial?.connection)[0], "openai");
  assert.equal(pickerConnections(configs, "gemini")[0], "gemini");
  assert.equal(pickerConnections(configs, "codex")[0], "codex");
  await assert.rejects(m.getTaskConfig("reading"), /unavailable/);
});

test("per-task successful model counts exclude failed usage and reset locally", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "model-recent-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const m = setup(root);
  for (const name of ["a", "b", "a"])
    await m.rememberSuccess("senses", "gemini", name);
  await m.rememberSuccess("reading", "gemini", "c");
  await m.recordUsage("gemini", "failed", {}, "senses");
  assert.deepEqual(await m.recentModels("vocabulary", "gemini"), ["a", "b"]);
  assert.deepEqual(await m.recentModels("reading", "gemini"), ["c"]);
  assert.deepEqual(await m.recentModels("reading", "openai"), []);
  await m.resetUsage();
  assert.deepEqual(await m.recentModels("vocabulary", "gemini"), []);
});
test("catalog refresh uses saved data for a week and retains it after failure", async (t) => {
  const m = setup();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return calls === 1
      ? Response.json({ data: [{ id: "gpt-4.1-mini" }] })
      : new Response(null, { status: 503 });
  });
  const load = () =>
    m.refreshIfStale("openai", "fixture-key", new AbortController().signal);
  assert.equal((await load())?.length, 1);
  assert.equal(await load(), undefined);
  assert.equal(calls, 1);
  m.values.delete(m.modelCacheKey("openai") + "-date");
  await assert.rejects(load());
  assert.equal((await m.cachedModels("openai"))[0].id, "gpt-4.1-mini");
  assert.ok(!JSON.stringify([...m.values]).includes("fixture-key"));
});
