import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRecentCache } from "../src/ai/cache-access";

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
