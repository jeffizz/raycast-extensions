import type { Example, Word } from "./model";

export function nextExampleHint(
  word: Pick<Word, "examples">,
  senseId: string,
  previousId?: string,
): Example | undefined {
  let first: Example | undefined;
  let returnNext = false;
  for (const example of word.examples) {
    if (example.senseId !== senseId) continue;
    first ??= example;
    if (previousId === undefined || returnNext) return example;
    if (example.id === previousId) returnNext = true;
  }
  return first;
}
