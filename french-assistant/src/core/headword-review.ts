import { familyMatchKey } from "../ai/family";
import { canonical, type Word } from "./model";

export type Headword = Pick<Word, "id" | "word" | "archived">;

export const spellingKey = (word: string) =>
  canonical(word).toLocaleLowerCase("fr").replace(/\s+/gu, "");

export const duplicateKey = (word: string) => spellingKey(familyMatchKey(word));

export function normalizedPronominalSpelling(
  word: Pick<Word, "word" | "senses">,
) {
  if (
    !word.senses.some(({ pos }) =>
      /^(?:v(?:\.|\s|$)|verb(?:e)?\b)/i.test(pos.trim()),
    )
  )
    return;
  return pronominalAnnotation(word.word)?.target;
}

export function pronominalAnnotation(word: string) {
  const match = canonical(word).match(
    /^([\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*)\s*[（(]\s*(se|s')\s*[）)]$/iu,
  );
  if (!match) return;
  const [, base, marker] = match;
  return {
    base,
    target: marker.toLowerCase() === "se" ? "se " + base : "s'" + base,
  };
}

export function spellingConflicts(
  words: readonly Headword[],
  id: string,
  target: string,
) {
  const key = spellingKey(target);
  return words.filter(
    (word) => word.id !== id && spellingKey(word.word) === key,
  );
}

const annotation = (word: string) =>
  canonical(word)
    .toLocaleLowerCase("fr")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/，/g, ",")
    .replace(/\s*\(\s*/g, "(")
    .replace(/\s*\)/g, ")")
    .replace(/\s*,\s*/g, ",");

function reviewKeys(word: string) {
  const text = annotation(word);
  const base = duplicateKey(text);
  const aliases = [base];
  const forms = text.match(
    /^([\p{L}\p{M}]+)((?:\([\p{L}\p{M}]+\))*)(?:,([\p{L}\p{M},]+))?$/u,
  );
  if (!forms || (!forms[2] && !forms[3]) || base !== forms[1]) return aliases;
  const [, head, parens, comma] = forms;
  for (const form of [
    ...Array.from(parens.matchAll(/\(([^)]+)\)/g), (match) => match[1]),
    ...(comma?.split(",") ?? []),
  ]) {
    const expanded = /^(e|es|s)$/.test(form)
      ? head + form
      : /f$/.test(head) && /^ves?$/.test(form)
        ? head.slice(0, -1) + form
        : /l$/.test(head) && /^les?$/.test(form)
          ? head + form
          : /er$/.test(head) && /^ères?$/.test(form)
            ? head.slice(0, -2) + form
            : form;
    aliases.push(spellingKey(expanded));
  }
  return aliases;
}

const constructionBase = (word: string) =>
  annotation(word).match(
    /^((?:se |s')?[\p{L}\p{M}-]+)\((?:à|de|d'|avec|dans|en|pour|sur|par|contre|sans|sous)(?=[\s+)]|$)[^()]*\)$/u,
  )?.[1];

export type ReviewGroup = {
  key: string;
  entries: Headword[];
  reason: string;
  pronominal?: { base: string; target: string };
};

export function pronominalReviewGroups(
  words: readonly Headword[],
): ReviewGroup[] {
  const exact = new Map<string, Headword[]>();
  const annotated = new Map<
    string,
    { forms: { base: string; target: string }; entries: Headword[] }
  >();
  for (const word of words) {
    const key = spellingKey(word.word);
    const matches = exact.get(key);
    if (matches) matches.push(word);
    else exact.set(key, [word]);
    const forms = pronominalAnnotation(word.word);
    if (!forms) continue;
    const targetKey = spellingKey(forms.target);
    const group = annotated.get(targetKey);
    if (group) group.entries.push(word);
    else annotated.set(targetKey, { forms, entries: [word] });
  }
  return Array.from(annotated)
    .flatMap(([key, { forms, entries }]) => {
      if (!entries.some(({ archived }) => !archived)) return [];
      return [
        {
          key,
          reason: "Pronominal Spelling",
          pronominal: forms,
          entries: [
            ...entries.filter(({ archived }) => !archived),
            ...(exact.get(key) ?? []),
            ...(exact.get(spellingKey(forms.base)) ?? []),
            ...entries.filter(({ archived }) => archived),
          ],
        },
      ];
    })
    .sort((a, b) =>
      a.pronominal.target.localeCompare(b.pronominal.target, "fr"),
    );
}

export function ignoredDuplicateKey(
  libraryId: string,
  entries: readonly Headword[],
) {
  return JSON.stringify([
    libraryId,
    entries
      .map(({ id, word }) => [id, word])
      .sort((a, b) => a[0].localeCompare(b[0])),
  ]);
}

export function potentialDuplicateGroups(
  words: readonly Headword[],
): ReviewGroup[] {
  const active = words.filter((word) => !word.archived);
  const parents = active.map((_, i) => i);
  const root = (index: number) => {
    while (index !== parents[index]) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  };
  const byAlias = new Map<string, number>();
  const byExact = new Map<string, Headword[]>();
  const keys = active.map(({ word }) => reviewKeys(word));
  const append = <K>(map: Map<K, Headword[]>, key: K, word: Headword) => {
    const bucket = map.get(key);
    if (bucket) bucket.push(word);
    else map.set(key, [word]);
  };
  for (const [i, word] of active.entries()) {
    append(byExact, spellingKey(word.word), word);
    for (const key of keys[i]) {
      const previous = byAlias.get(key);
      if (previous === undefined) byAlias.set(key, i);
      else parents[root(i)] = root(previous);
    }
  }
  const buckets = new Map<number, Headword[]>();
  for (const [i, word] of active.entries()) append(buckets, root(i), word);
  const groups: ReviewGroup[] = [];
  for (const [i, entries] of buckets) {
    if (entries.length < 2) continue;
    groups.push({
      key: keys[i][0],
      entries,
      reason: entries.every(
        ({ word }) => spellingKey(word) === spellingKey(entries[0].word),
      )
        ? "Same Spelling"
        : "Known Spelling Variant",
    });
  }
  // A bare lemma may match several constructions; do not use it to join those constructions together.
  for (const [key, entries] of byExact) {
    const lemma = constructionBase(entries[0].word);
    const bare = lemma ? byExact.get(spellingKey(lemma)) : undefined;
    if (bare)
      groups.push({
        key: "construction:" + key,
        entries: [...bare, ...entries],
        reason: "Construction Annotation",
      });
  }
  return groups.sort((a, b) =>
    a.entries[0].word.localeCompare(b.entries[0].word, "fr"),
  );
}

export function sensesToCopy(source: Word, target: Word) {
  const key = (sense: Word["senses"][number]) =>
    JSON.stringify([
      sense.pos,
      sense.zh,
      sense.en,
      sense.ipa,
      sense.gender,
      sense.plural,
      sense.onset,
    ]);
  const seen = new Set(target.senses.map(key));
  return source.senses.filter((sense) => {
    const value = key(sense);
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}
