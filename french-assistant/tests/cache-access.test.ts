import { generationKey } from "../src/ai/cache-access";
import { instruction } from "../src/ai/core";
import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readRecentCache,
  cacheStats,
  cachePolicy,
} from "../src/ai/cache-access";

test("cache hits refresh eviction time without rewriting or reviving expired entries", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "fv-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "entry.json");
  const entry = { at: 1, result: "saved" };
  await writeFile(path, JSON.stringify(entry));
  const old = new Date(Date.now() - 60_000);
  await utimes(path, old, old);
  const before = (await stat(path)).mtimeMs;
  assert.deepEqual(await readRecentCache(path, 120_000, false), entry);
  assert.equal((await stat(path)).mtimeMs, before);
  assert.deepEqual(await readRecentCache(path, 120_000), entry);
  assert.ok((await stat(path)).mtimeMs > before);
  await utimes(path, old, old);
  assert.equal(await readRecentCache(path, 30_000), undefined);
  assert.equal((await stat(path)).mtimeMs, before);
});

test("cache statistics count only generation files without touching them", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cache-stats-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "b".repeat(64) + ".json");
  await writeFile(path, "{}");
  await writeFile(join(dir, "other.json"), "ignored");
  const old = new Date(Date.now() - 8 * 86400000);
  await utimes(path, old, old);
  assert.deepEqual(await cacheStats(dir, cachePolicy("comparison").days), {
    count: 1,
    active: 0,
    bytes: 2,
  });
  assert.equal((await cacheStats(dir, cachePolicy("senses").days)).active, 1);
  assert.equal((await cacheStats(dir, 7)).active, 0);
});

test("prompt edits invalidate generation keys without losing unchanged examples", () => {
  const cfg = { provider: "gemini", model: "demo" };
  const key = (prompt: string) =>
    generationKey("examples", prompt, cfg, "word");
  const actual = key(instruction("examples"));
  assert.equal(
    actual,
    createHash("sha256")
      .update(
        JSON.stringify([
          12,
          "api",
          "",
          "gemini",
          "demo",
          "examples",
          "word",
          false,
        ]),
      )
      .digest("hex"),
  );
  assert.notEqual(actual, key(instruction("examples") + " updated"));
  assert.notEqual(
    actual,
    generationKey(
      "examples",
      instruction("examples"),
      { ...cfg, model: "other" },
      "word",
    ),
  );
});
