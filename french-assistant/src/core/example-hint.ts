import type { Word } from "./model";

export function exampleHint(
  word: Pick<Word, "senses" | "examples">,
  random = Math.random,
) {
  for (const { id } of word.senses) {
    const pool = word.examples.filter((example) => example.senseId === id);
    if (pool.length) return pool[Math.floor(random() * pool.length)];
  }
  const unassigned = word.examples.filter((example) => !example.senseId);
  return unassigned[Math.floor(random() * unassigned.length)];
}
