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
  const used = new Set(saved.map(patternKey));
  const result: ExpressionDraft[] = [];
  for (const c of candidates) {
    if (saved.length + result.length >= 5) break;
    const key = patternKey(c.pattern);
    if (!key || used.has(key)) continue;
    used.add(key);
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
  const head = reverse ? word.word : word.relatedHeadword;
  if (!head) return [];
  await store.init();
  const category = reverse ? "IS" : "IS NOT";
  const rows = JSON.parse(
    (await sqlite(
      store.path,
      `SELECT ${summary} FROM words w
 WHERE ${includeArchived ? "1" : "w.archived=0"} AND w.data ->> '$.entryType' ${category} 'expression'
 AND (${reverse ? "w.data ->> '$.relatedHeadword'" : "w.word"}) GLOB ${sql(glob(head))}
 AND EXISTS(SELECT 1 FROM meta WHERE key='header' AND value ->> '$.libraryId'=${sql(libraryId)})
 ORDER BY w.updated_at DESC,w.id LIMIT ${reverse ? 5 : 2}`,
      true,
      "json",
      { signal, maxBytes: 200000 },
    )) || "[]",
  ) as Summary[];
  return reverse || rows.length === 1 ? rows : [];
}

export async function setRelatedHeadword(
  store: Store,
  word: Word,
  libraryId: string,
  head: string,
) {
  const value = canonical(head);
  if (value && !validHeadword(value))
    throw Error("Enter a French dictionary headword or leave it blank.");
  await store.updateWord(
    word.id,
    (current) => {
      if (
        current.entryType !== "expression" ||
        current.relatedHeadword !== word.relatedHeadword ||
        current.word !== word.word
      )
        throw Error("Expression changed. Reopen the editor.");
      if (value) current.relatedHeadword = value;
      else delete current.relatedHeadword;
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
    (!expression &&
      (await studyLinks(store, word, libraryId, undefined, true)).length)
  )
    throw Error(
      "This entry is linked. Clear the related headword on its expressions before converting.",
    );
  await store.updateWord(
    word.id,
    (current) => {
      if (
        current.word !== word.word ||
        current.entryType !== word.entryType ||
        current.relatedHeadword
      )
        throw Error("Entry changed. Refresh and retry.");
      if (expression) delete current.entryType;
      else current.entryType = "expression";
    },
    libraryId,
    header.revision,
  );
}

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
  const variants = patterns.map((p) => {
    const tokens = patternKey(p).split(/(\bqch\b|\bqn\b|\binf\b|…|\s+)/u);
    return tokens
      .map((t) => (/^(qch|qn|inf|…|\s+)$/.test(t) ? "*" : glob(t)))
      .join("")
      .replace(/\*+/g, "*");
  });
  const raw = await sqlite(
    store.path,
    `SELECT value ->> '$.libraryId' AS libraryId,value ->> '$.revision' AS revision,
 (SELECT json_group_array(json(row)) FROM (
 SELECT json_object('id',w.id,'word',w.word,'archived',w.archived,'expression',w.data ->> '$.entryType' IS 'expression','zh',w.data ->> '$.senses[0].zh','en',w.data ->> '$.senses[0].en') AS row
 FROM words w WHERE ${variants.map((v) => `w.word GLOB ${sql(v)}`).join(" OR ")} LIMIT 81)) AS matches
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
    throw Error(
      "Too many possible matches. Review a more specific expression.",
    );
  return {
    revision: row.revision as number,
    matches: patterns.map((p) =>
      matches
        .filter((m) => patternKey(m.word) === patternKey(p))
        .sort(
          (a, b) =>
            Number(spellingKey(b.word) === spellingKey(p)) -
            Number(spellingKey(a.word) === spellingKey(p)),
        ),
    ),
  };
}
