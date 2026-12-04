import {
  canonical,
  emptyLibrary,
  now,
  uid,
  type Sense,
  type Word,
} from "../core/model";
import { sql, sqlite, type Store } from "../core/sqlite";
import {
  candidateMatch,
  existingForSense,
  sameSenseHeadword,
} from "./duplicates";
import { familyMatchKey } from "./family";
import { readingQuoteKey, type ReadingAnalysis } from "./reading-analysis";
import { saveAI } from "./save";

export type ReadingWord = ReadingAnalysis["vocabulary"][number];
export type ReadingCollocation = ReadingAnalysis["collocations"][number];
export type ReadingExample = { french: string; translation: string };
export type ReadingSource = {
  provider: string;
  model: string;
  generatedAt: string;
};
export const READING_WORD_BYTES = 1024 * 1024;
const MATCH_LIMIT = 80;
type Match = {
  id: string;
  word: string;
  archived: boolean;
  senses: Pick<Sense, "id" | "pos" | "zh" | "en">[];
};
const sameWord = (a: string, b: string) =>
  familyMatchKey(a) === familyMatchKey(b) || sameSenseHeadword(a, b);

function caseGlob(value: string) {
  return Array.from(value, (c) => {
    const upper = c.toLocaleUpperCase("fr");
    return upper !== c && Array.from(upper).length === 1 ? `[${c}${upper}]` : c;
  }).join("");
}

export async function lookupReadingWords(
  store: Store,
  requested: string[],
  signal?: AbortSignal,
) {
  await store.init();
  const heads = [...new Set(requested)].slice(0, 14);
  const keys = new Set<string>();
  for (const head of heads) {
    const key = readingQuoteKey(head);
    keys.add(key);
    const reflexiveRoot = key.match(/^(?:se |s')(.+)$/u)?.[1];
    if (reflexiveRoot) keys.add(reflexiveRoot);
  }
  const spelling =
    "replace(replace(replace(replace(w.word,'’',char(39)),'‘',char(39)),'（','('),'，',',')";
  const conditions = Array.from(keys, (key) =>
    ["", "(*", " (*", ",*"]
      .map((suffix) => `${spelling} GLOB ${sql(caseGlob(key) + suffix)}`)
      .join(" OR "),
  );
  const raw = await sqlite(
    store.path,
    `
    SELECT
      (SELECT json_extract(value,'$.libraryId') FROM meta WHERE key='header') AS libraryId,
      (SELECT json_extract(value,'$.revision') FROM meta WHERE key='header') AS revision,
      (SELECT json_group_array(json_object('id',id,'word',word,'archived',archived,'senses',json(senses))) FROM (
        SELECT w.id,w.word,w.archived,
          CASE WHEN length(CAST(json_extract(w.data,'$.senses') AS BLOB))<=4096
          THEN json_extract(w.data,'$.senses') ELSE '[]' END AS senses
        FROM words w WHERE ${conditions.length ? conditions.join(" OR ") : "0"}
        LIMIT ${MATCH_LIMIT + 1}
      )) AS matches;`,
    true,
    "json",
    { signal, maxBytes: 1000000 },
  );
  const [value] = JSON.parse(raw) as [
    { libraryId: string; revision: number; matches: string },
  ];
  const matches = JSON.parse(value.matches) as (Omit<Match, "archived"> & {
    archived: number;
  })[];
  return {
    libraryId: value.libraryId,
    revision: value.revision,
    limited: matches.length > MATCH_LIMIT,
    byHeadword: new Map(
      heads.map((head) => [
        head,
        matches
          .slice(0, MATCH_LIMIT)
          .filter((m) => sameWord(m.word, head))
          .map((m): Match => ({ ...m, archived: !!m.archived })),
      ]),
    ),
  };
}

export const sameReadingSense = (
  item: ReadingWord,
  sense: Pick<Sense, "pos" | "zh" | "en">,
) =>
  (["pos", "zh", "en"] as const).every(
    (key) => readingQuoteKey(item[key]) === readingQuoteKey(sense[key]),
  );

export function readingWordStatus(
  item: ReadingWord,
  matches: Match[],
  limited: boolean,
) {
  const active = matches.filter((word) => !word.archived);
  if (
    active.some((word) =>
      word.senses.some((sense) => sameReadingSense(item, sense)),
    )
  )
    return "Saved Sense";
  if (active.length) return "Existing Word · Review Sense";
  if (matches.length) return "Archived Match";
  return limited ? "Match Limit Reached" : "New Word";
}

function addExample(word: Word, senseId: string, example: ReadingExample) {
  if (
    word.examples.some(
      (entry) =>
        entry.senseId === senseId &&
        readingQuoteKey(entry.french) === readingQuoteKey(example.french),
    )
  )
    throw Error("This sentence is already saved for that sense.");
  word.examples.push({ id: uid(), senseId, ...example });
}

export async function saveReadingVocabulary(
  store: Store,
  item: ReadingWord,
  source: ReadingSource,
  target: { snapshot: Word; libraryId: string; senseId?: string } | undefined,
  example?: ReadingExample,
  expectedLibraryId?: string,
  replaceSense = false,
  collectionIds: readonly string[] = [],
) {
  const spelling = canonical(item.headword);
  const options = {
    spelling,
    task: "senses" as const,
    items: [item],
    targets: [],
    ...source,
    separatePronominal: false,
  };
  if (!target) {
    const lookup = await lookupReadingWords(store, [spelling]);
    if (expectedLibraryId && lookup.libraryId !== expectedLibraryId)
      throw Error("Library changed. Reopen the review.");
    if (lookup.limited || lookup.byHeadword.get(spelling)?.length)
      throw Error(
        "A matching word may already exist. Refresh and review the library matches.",
      );
    const draft = emptyLibrary();
    saveAI(draft, options);
    const word = draft.words[0];
    if (example) addExample(word, word.senses[0].id, example);
    await store.insertWordContent(
      word,
      lookup.libraryId,
      lookup.revision,
      collectionIds,
    );
    return;
  }
  const { snapshot, libraryId, senseId } = target;
  await store.updateWord(
    snapshot.id,
    (word) => {
      if (word.archived || !sameWord(word.word, spelling))
        throw Error("The destination word changed.");
      if (senseId) {
        const before = snapshot.senses.find((s) => s.id === senseId);
        const current = word.senses.find((s) => s.id === senseId);
        if (!before || JSON.stringify(before) !== JSON.stringify(current))
          throw Error("The selected sense changed. Reopen the review.");
        if (replaceSense) {
          if (word.senses.some((sense) => sameReadingSense(item, sense)))
            throw Error("This sense is already saved.");
          const draft = emptyLibrary();
          draft.words = [word];
          saveAI(draft, { ...options, word: snapshot, targets: [senseId] });
        } else if (!example) {
          throw Error(
            "Choose whether to replace the sense or save an example.",
          );
        }
        if (example) addExample(word, senseId, example);
        return;
      }
      if (word.senses.some((s) => sameReadingSense(item, s)))
        throw Error("This sense is already saved.");
      const draft = emptyLibrary();
      draft.words = [word];
      saveAI(draft, { ...options, word: snapshot });
      if (example)
        addExample(word, word.senses[word.senses.length - 1].id, example);
    },
    libraryId,
    undefined,
    READING_WORD_BYTES,
  );
}

export function readingCollocationMatch(
  word: Word,
  item: ReadingCollocation,
  senseId: string,
) {
  const match = candidateMatch(item, word, "collocations", senseId);
  return match?.status === "equivalent"
    ? existingForSense(word.collocationEntries ?? [], senseId)[
        Number(match.ref)
      ]
    : undefined;
}

export async function saveReadingCollocation(
  store: Store,
  item: ReadingCollocation,
  source: ReadingSource,
  snapshot: Word,
  libraryId: string,
  senseId: string,
  example: ReadingExample,
  replaceId?: string,
) {
  if (!example.french.trim() || !example.translation.trim())
    throw Error(
      "A collocation requires a French example and its Chinese translation.",
    );
  await store.updateWord(
    snapshot.id,
    (word) => {
      const before = snapshot.senses.find((s) => s.id === senseId);
      if (
        !before ||
        word.archived ||
        !sameWord(word.word, item.headword) ||
        JSON.stringify(before) !==
          JSON.stringify(word.senses.find((s) => s.id === senseId))
      )
        throw Error("The destination sense changed. Reopen the review.");
      const equivalent = readingCollocationMatch(word, item, senseId);
      if (replaceId) {
        const old = snapshot.collocationEntries?.find(
          (entry) => entry.id === replaceId,
        );
        if (
          !old ||
          equivalent?.id !== replaceId ||
          JSON.stringify(old) !== JSON.stringify(equivalent)
        )
          throw Error("The saved collocation changed. Reopen the review.");
        Object.assign(equivalent, {
          ...example,
          senseId,
          meaning: item.meaning,
          preposition: item.preposition,
          source: {
            kind: "ai",
            provider: source.provider,
            model: source.model,
            at: source.generatedAt || now(),
          },
        });
        return;
      }
      if (equivalent)
        throw Error(
          "This collocation is already saved. Review it before updating.",
        );
      const draft = emptyLibrary();
      draft.words = [word];
      saveAI(draft, {
        word: snapshot,
        spelling: word.word,
        task: "collocations",
        items: [{ ...item, ...example }],
        targets: [],
        senseId,
        ...source,
      });
    },
    libraryId,
    undefined,
    READING_WORD_BYTES,
  );
}
