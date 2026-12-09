import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GrammarStore } from "../src/grammar/store";
import {
  applyGrammarIncrement,
  grammarDigest,
  makeGrammarIncrement,
} from "../src/grammar/backup-increment";

test("grammar increments replay a chain across edits, growth and truncation", () => {
  const base = randomBytes(256 * 1024);
  const edited = Buffer.concat([base, randomBytes(300)]);
  edited[4500] ^= 255;
  const final = Buffer.from(edited.subarray(0, 71777));
  final[15000] ^= 255;
  const first = makeGrammarIncrement(base, edited);
  const second = makeGrammarIncrement(edited, final);
  assert.ok(first.length < base.length / 16);
  assert.ok(second.length < final.length / 8);
  const head = applyGrammarIncrement(base, first, grammarDigest(edited));
  assert.deepEqual(
    applyGrammarIncrement(head, second, grammarDigest(final)),
    final,
  );
  assert.throws(
    () => applyGrammarIncrement(base, second, grammarDigest(final)),
    /expected database/,
  );
  assert.throws(() =>
    applyGrammarIncrement(head, second.subarray(0, 8), grammarDigest(final)),
  );
});

test("a reconstructed SQLite snapshot restores edits, deletions, and reading links", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "grammar-increment-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = new GrammarStore(join(root, "original"));
  const restored = new GrammarStore(join(root, "restored"));
  const category = await original.saveCategory("Pronouns", null);
  const draft = {
    title: "Pronouns",
    aliases: "",
    categories: [category],
    image: "",
    source: "",
    tags: ["A1"],
    document: {
      version: 1 as const,
      blocks: [{ kind: "rule" as const, text: "A grammar rule." }],
    },
  };
  const id = await original.saveEntry(draft);
  const removed = await original.saveEntry({ ...draft, title: "Old note" });
  const before = join(root, "before.sqlite");
  const after = join(root, "after.sqlite");
  await original.exportBackup(before);
  await original.saveEntry({ ...draft, title: "Updated note" }, id);
  await original.deleteEntry(removed);
  await original.bindReading("example-link", id);
  await original.exportBackup(after);
  const base = await readFile(before);
  const expected = await readFile(after);
  const head = applyGrammarIncrement(
    base,
    makeGrammarIncrement(base, expected),
    grammarDigest(expected),
  );
  const replay = join(root, "replay.sqlite");
  await writeFile(replay, head);
  await restored.restoreBackup(replay);
  assert.deepEqual(await restored.entry(id), await original.entry(id));
  assert.deepEqual(
    await restored.readingLinks(["example-link"]),
    await original.readingLinks(["example-link"]),
  );
  await assert.rejects(restored.entry(removed), /not found/);
});
