import hList from "./h-aspire.json";
import rawBook from "./verbs.json";
import type { VerbBook } from "./model";

export const book = rawBook as VerbBook;
export const hAspire = new Set<string>(hList);

// The dictionary numbers homographs. Prefer the everyday conjugation for
// plain input while retaining the original keys for existing saved lists.
const defaults: Record<string, string> = {
  partir: "partir_2",
  sortir: "sortir_1",
  repartir: "repartir_1",
  ressortir: "ressortir_1",
};
for (const [name, key] of Object.entries(defaults)) {
  book.verbs[name] = book.verbs[key];
  Object.defineProperty(book.verbs, key, { enumerable: false });
}

export function canonicalVerb(name: string) {
  const base = name.replace(/_\d+$/, "");
  return defaults[base] === name ? base : name;
}
