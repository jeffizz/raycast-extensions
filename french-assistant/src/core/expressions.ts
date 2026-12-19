import {
  canonical,
  EXPRESSION_POS,
  inferSense,
  newWord,
  uid,
  validHeadword,
  type ContentSource,
  type Word,
} from "./model";
import { sql, sqlite, type Store } from "./sqlite";

export type ExpressionDraft = {
  pattern: string;
  meaning: string;
  en?: string;
  headword?: string;
  sourceHeadword?: string;
  usage?: string;
  french?: string;
  translation?: string;
};
export const spellingKey = (v: string) => canonical(v).toLocaleLowerCase("fr");
// A suggestion key only. Never use it to merge or rewrite stored spelling.
export const patternKey = (v: string) =>
  spellingKey(v)
    .replace(/\bquelque chose\b/g, "qch")
    .replace(/\bquelqu'un\b/g, "qn")
    .replace(/\b(?:faire qch|infinitif)\b/g, "inf")
    .replace(/\s*\+\s*/g, " ")
    .replace(/(?:subj|ind)\.?$|\.{3}$|…$/g, "…")
    .trim();

// Expand explicit alternatives only for review. A shared verb alone is insufficient.
function patternForms(pattern: string) {
  const key = patternKey(pattern);
  if (!key.includes("/")) return [key];
  const [first, ...others] = key.split(/\s*\/\s*/);
  const plus = pattern.lastIndexOf("+", pattern.indexOf("/"));
  const anchor =
    plus > 0
      ? patternKey(pattern.slice(0, plus))
      : (first.match(/^(.+) (?:qch|qn|adj\.?|lieu|inf)$/)?.[1] ?? "");
  return [
    first,
    ...others
      .filter(Boolean)
      .map((part) =>
        anchor && !part.startsWith(anchor + " ") ? anchor + " " + part : part,
      ),
  ].filter(Boolean);
}

export function expressionsOverlap(a: string, b: string) {
  const forms = patternForms(a);
  return patternForms(b).some((form) => forms.includes(form));
}

export function expressionHeads(word: Word) {
  return [
    ...new Set(
      [word.relatedHeadword, word.sourceHeadword].filter(
        (h): h is string => !!h,
      ),
    ),
  ];
}
export function sourceLink(core: string | undefined, origin: string) {
  const head = canonical(origin);
  return validHeadword(head) && spellingKey(head) !== spellingKey(core ?? "")
    ? head
    : undefined;
}
export function expressionEntry(item: ExpressionDraft, source: ContentSource) {
  const pattern = canonical(item.pattern);
  if (!pattern || pattern.length > 160 || !item.meaning.trim())
    throw Error("Check the expression and meaning.");
  if (!!item.french?.trim() !== !!item.translation?.trim())
    throw Error("An example needs French and Chinese text.");
  const sense = {
    id: uid(),
    pos: EXPRESSION_POS,
    ipa: "",
    zh: item.meaning.trim(),
    en: item.en?.trim() ?? "",
    source,
    ...inferSense(EXPRESSION_POS),
  };
  const word = newWord(pattern, sense);
  word.entryType = "expression";
  word.notes = item.usage?.trim() ?? "";
  const head = canonical(item.headword ?? "");
  if (head && validHeadword(head)) word.relatedHeadword = head;
  const origin = sourceLink(word.relatedHeadword, item.sourceHeadword ?? "");
  if (origin) word.sourceHeadword = origin;
  if (item.french?.trim() && item.translation?.trim())
    word.examples.push({
      id: uid(),
      senseId: sense.id,
      french: item.french.trim(),
      translation: item.translation.trim(),
    });
  return word;
}
export function selectExpressionExamples(
  drafts: Word[],
  values: Record<string, unknown>,
) {
  return drafts.map((draft) => ({
    ...draft,
    examples: draft.examples.filter((example) => values[example.id] === true),
  }));
}

export function supplementExpressions(
  saved: string[],
  candidates: ExpressionDraft[],
) {
  const used = new Set(saved.flatMap(patternForms));
  const result: ExpressionDraft[] = [];
  for (const c of candidates) {
    if (saved.length + result.length >= 5) break;
    const forms = patternForms(c.pattern);
    if (!forms.length || forms.some((key) => !key || used.has(key))) continue;
    forms.forEach((key) => used.add(key));
    result.push(c);
  }
  return result;
}

// SQLite's built-in NOCASE handles ASCII only. Preserve accents and literal punctuation.
function glob(value: string) {
  return Array.from(spellingKey(value), (c) => {
    if ("*?[".includes(c)) return "[" + c + "]";
    if (c === "'") return "['‘’]";
    return c.toUpperCase() === c ? c : "[" + c + c.toUpperCase() + "]";
  }).join("");
}
type Summary = {
  id: string;
  word: string;
  zh: string;
  en: string;
  archived: number;
  expression: number;
  relatedHeadword?: string;
};
const summary = `w.id,w.word,w.archived, (w.data ->> '$.entryType' IS 'expression') AS expression,
w.data ->> '$.relatedHeadword' AS relatedHeadword, w.data ->> '$.senses[0].zh' AS zh,w.data ->> '$.senses[0].en' AS en`;
export async function studyLinks(
  store: Store,
  word: Word,
  libraryId: string,
  signal?: AbortSignal,
  includeArchived = false,
) {
  const reverse = word.entryType !== "expression";
  const heads = reverse ? [word.word] : expressionHeads(word);
  if (!heads.length) return [];
  await store.init();
  // Resolve ambiguity per spelling. A missing or ambiguous link must not hide the other.
  const lookups = heads.map((head, i) => {
    const target = sql(glob(head));
    const match = reverse
      ? "((w.data ->> '$.relatedHeadword') GLOB " +
        target +
        " OR (w.data ->> '$.sourceHeadword') GLOB " +
        target +
        ")"
      : "w.word GLOB " + target;
    return `SELECT * FROM (SELECT ${summary}, ${i} AS slot FROM words w
 WHERE ${includeArchived ? "1" : "w.archived=0"} AND w.data ->> '$.entryType' ${reverse ? "IS" : "IS NOT"} 'expression'
 AND ${match} AND EXISTS(SELECT 1 FROM meta WHERE key='header' AND value ->> '$.libraryId'=${sql(libraryId)})
 ORDER BY w.updated_at DESC,w.id LIMIT ${reverse ? 5 : 2})`;
  });
  const rows = JSON.parse(
    (await sqlite(store.path, lookups.join(" UNION ALL "), true, "json", {
      signal,
      maxBytes: 200000,
    })) || "[]",
  ) as (Summary & { slot: number })[];
  if (reverse) return rows;
  return heads.flatMap((_, i) => {
    const hits = rows.filter((r) => r.slot === i);
    return hits.length === 1 ? hits : [];
  });
}

export async function setRelatedHeadword(
  store: Store,
  word: Word,
  libraryId: string,
  head: string,
  origin = word.sourceHeadword ?? "",
) {
  const value = canonical(head);
  const other = canonical(origin);
  if (other && !sourceLink(value, other))
    throw Error("Enter a distinct source headword or leave it blank.");
  if (value && !validHeadword(value))
    throw Error("Enter a French dictionary headword or leave it blank.");
  await store.updateWord(
    word.id,
    (current) => {
      if (
        current.entryType !== "expression" ||
        current.relatedHeadword !== word.relatedHeadword ||
        current.sourceHeadword !== word.sourceHeadword ||
        current.word !== word.word
      )
        throw Error("Expression changed. Reopen the editor.");
      if (value) current.relatedHeadword = value;
      else delete current.relatedHeadword;
      if (other) current.sourceHeadword = other;
      else delete current.sourceHeadword;
    },
    libraryId,
  );
}
export async function changeEntryType(
  store: Store,
  word: Word,
  libraryId: string,
) {
  const header = await store.libraryStamp();
  if (!header || header.libraryId !== libraryId)
    throw Error("Library changed.");
  const expression = word.entryType === "expression";
  if (
    word.relatedHeadword ||
    word.sourceHeadword ||
    (!expression &&
      (await studyLinks(store, word, libraryId, undefined, true)).length)
  )
    throw Error(
      "This entry is linked. Clear both headword fields on its expressions before converting.",
    );
  await store.updateWord(
    word.id,
    (current) => {
      if (
        current.word !== word.word ||
        current.entryType !== word.entryType ||
        current.relatedHeadword ||
        current.sourceHeadword
      )
        throw Error("Entry changed. Refresh and retry.");
      if (expression) delete current.entryType;
      else current.entryType = "expression";
    },
    libraryId,
    header.revision,
  );
}

export class ExpressionMatchLimit extends Error {}

// Fetch only plausible spelling variants. The header and matches share a read snapshot.
export async function expressionMatches(
  store: Store,
  patterns: string[],
  libraryId: string,
  signal?: AbortSignal,
) {
  if (!patterns.length || patterns.length > 8)
    throw Error("Invalid expression count.");
  await store.init();
  const variants = new Set<string>();
  const alternatives = new Set<string>();
  for (const p of patterns) {
    for (const form of patternForms(p)) {
      const tokens = form.split(/(\bqch\b|\bqn\b|\binf\b|…|\s+)/u);
      const variant = tokens
        .map((t) => (/^(qch|qn|inf|…|\s+)$/.test(t) ? "*" : glob(t)))
        .join("")
        .replace(/\*+/g, "*");
      if (variant === "*") {
        variants.add(glob(form));
        if (form === "inf") variants.add(glob("faire qch"));
        continue;
      }
      variants.add(variant);
      alternatives.add(variant + "*/*");
      alternatives.add("*/*" + variant);
      const anchor = form.match(/^(.+) (?:qch|qn|adj\.?|lieu|inf)$/)?.[1];
      if (anchor) alternatives.add(glob(anchor) + "*/*");
    }
    const plus = p.lastIndexOf("+");
    if (plus > 0) alternatives.add(glob(p.slice(0, plus)) + "*/*");
  }
  if (!variants.size || variants.size + alternatives.size > 128)
    throw new ExpressionMatchLimit("Review a more specific expression.");
  const globClause = (values: Set<string>) =>
    [...values].map((v) => `w.word GLOB ${sql(v)}`).join(" OR ") || "0";
  const raw = await sqlite(
    store.path,
    `SELECT value ->> '$.libraryId' AS libraryId,value ->> '$.revision' AS revision,
 (SELECT json_group_array(json(row)) FROM (
 SELECT json_object('id',w.id,'word',w.word,'archived',w.archived,'expression',w.data ->> '$.entryType' IS 'expression','zh',w.data ->> '$.senses[0].zh','en',w.data ->> '$.senses[0].en') AS row
 FROM words w WHERE ${globClause(variants)}
    OR (instr(w.word,'/')>0 AND (${globClause(alternatives)})) LIMIT 81)) AS matches
 FROM meta WHERE key='header'`,
    true,
    "json",
    { signal, maxBytes: 1000000 },
  );
  const [row] = JSON.parse(raw);
  if (row.libraryId !== libraryId)
    throw Error("Library changed. Refresh and retry.");
  const matches = JSON.parse(row.matches) as Summary[];
  if (matches.length > 80)
    throw new ExpressionMatchLimit(
      "Too many possible matches. Review a more specific expression.",
    );
  return {
    revision: row.revision as number,
    matches: patterns.map((p) =>
      matches
        .filter((m) => expressionsOverlap(m.word, p))
        .sort(
          (a, b) =>
            Number(spellingKey(b.word) === spellingKey(p)) -
            Number(spellingKey(a.word) === spellingKey(p)),
        ),
    ),
  };
}
