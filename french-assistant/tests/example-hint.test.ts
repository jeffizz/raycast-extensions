import test from "node:test";
import assert from "node:assert/strict";
import { exampleHint } from "../src/core/example-hint";
import type { Word } from "../src/core/model";

test("example hints prefer the earliest sense with saved content", () => {
  const first = { id: "a" } as Word["senses"][number];
  const second = { id: "b" } as Word["senses"][number];
  const make = (id: string, senseId?: string) => ({
    id,
    senseId,
    french: id,
    translation: id,
  });
  const a = make("a1", "a");
  const b = make("a2", "a");
  const other = make("b1", "b");
  const legacy = make("old");
  const senses = [first, second];
  assert.equal(
    exampleHint({ senses, examples: [other, legacy, a, b] }, () => 0.9),
    b,
  );
  assert.equal(exampleHint({ senses, examples: [legacy, other] }), other);
  assert.equal(exampleHint({ senses, examples: [legacy] }), legacy);
  assert.equal(exampleHint({ senses, examples: [] }), undefined);
});
