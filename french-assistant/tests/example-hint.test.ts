import test from "node:test";
import assert from "node:assert/strict";
import { nextExampleHint } from "../src/core/example-hint";

test("example hints start with the first stored sentence for the selected sense and wrap", () => {
  const make = (id: string, senseId?: string) => ({
    id,
    senseId,
    french: id,
    translation: id,
  });
  const a = make("a1", "a");
  const b = make("a2", "a");
  const other = make("b1", "b");
  const word = { examples: [other, make("legacy"), a, b] };
  assert.equal(nextExampleHint(word, "a"), a);
  assert.equal(nextExampleHint(word, "a", a.id), b);
  assert.equal(nextExampleHint(word, "a", b.id), a);
  assert.equal(nextExampleHint(word, "a", "removed"), a);
  assert.equal(nextExampleHint(word, "b", other.id), other);
  assert.equal(nextExampleHint(word, "missing"), undefined);
});
