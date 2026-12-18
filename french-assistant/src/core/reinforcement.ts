import { Library, searchKey, Word } from "./model";

export type ReinforcementTask = {
  wordId: string;
  remaining: number;
  delay: number;
};
export type ReinforcementState = {
  libraryId: string;
  tasks: ReinforcementTask[];
  gap: number;
};
type LegacyState = Omit<ReinforcementState, "tasks"> & {
  tasks: { wordId: string; others: string[] }[];
};
export type MultipleChoiceSettings = { again: number; hard: number };
export const defaultMultipleChoiceSettings: MultipleChoiceSettings = {
  again: 2,
  hard: 1,
};
export type Choice = { wordId: string; word: string; meaning: string };
export const choiceHintLimit = 5;

export function mergeChoiceHints<T extends { wordId: string }>(
  fresh: readonly T[],
  retained: readonly T[],
) {
  const hints = new Map<string, T>();
  for (const hint of [...fresh, ...retained]) {
    if (!hints.has(hint.wordId)) hints.set(hint.wordId, hint);
    if (hints.size === choiceHintLimit) break;
  }
  return [...hints.values()];
}

export function reinforcementState(
  lib: Pick<Library, "libraryId">,
  saved?: ReinforcementState | LegacyState,
): ReinforcementState {
  if (saved?.libraryId !== lib.libraryId)
    return { libraryId: lib.libraryId, tasks: [], gap: 3 };
  return {
    ...saved,
    tasks: saved.tasks.map((task) =>
      "others" in task
        ? {
            wordId: task.wordId,
            remaining: 1,
            delay: Math.max(0, 5 - task.others.length),
          }
        : task,
    ),
  };
}

const sampleDelay = (random: () => number) => 2 + Math.floor(random() * 6);

export function reinforceAfterRecall(
  state: ReinforcementState,
  wordId: string,
  count: number | undefined,
  random = Math.random,
): ReinforcementState {
  const due: ReinforcementTask[] = [];
  const waiting: ReinforcementTask[] = [];
  for (const task of state.tasks) {
    if (count !== undefined && task.wordId === wordId) continue;
    const delay = Math.max(0, task.delay - 1);
    (delay === 0 ? due : waiting).push({ ...task, delay });
  }
  if (count)
    waiting.push({ wordId, remaining: count, delay: sampleDelay(random) });
  return {
    ...state,
    gap: Math.min(3, state.gap + 1),
    tasks: [...due, ...waiting],
  };
}

export function eligibleReinforcements(state: ReinforcementState) {
  return state.gap >= 3 ? state.tasks.filter(({ delay }) => delay === 0) : [];
}

export function reinforceAfterChoice(
  state: ReinforcementState,
  wordId: string,
  random = Math.random,
): ReinforcementState {
  const current = state.tasks.find((task) => task.wordId === wordId);
  const tasks = state.tasks.filter((task) => task.wordId !== wordId);
  if (current && current.remaining > 1)
    tasks.push({
      wordId,
      remaining: current.remaining - 1,
      delay: sampleDelay(random),
    });
  return { ...state, tasks, gap: 0 };
}
type ChoiceWord = Pick<Word, "id" | "word" | "senses" | "entryType">;
export type SenseChoice = Choice & { senseId: string; en: string; zh: string };
const glosses = (text: string) =>
  text
    .split(/[;；,，/、\n]/)
    .map((value) => searchKey(value).replace(/[\p{P}\p{Z}\s]/gu, ""))
    .filter(Boolean);
const overlaps = (a: string[], b: string[]) =>
  a.some((x) => b.some((y) => x === y || x.includes(y) || y.includes(x)));
const matches = (a: Pick<Word["senses"][number], "en" | "zh">, b: typeof a) =>
  overlaps(glosses(a.zh), glosses(b.zh)) ||
  overlaps(glosses(a.en), glosses(b.en));

export const choiceSense = (word: ChoiceWord, english: boolean) =>
  word.senses.find((sense) => (english ? sense.en : sense.zh).trim());

export function choiceSpellingSimilarity(left: string, right: string) {
  const a = [...searchKey(left).replace(/[^\p{L}]/gu, "")];
  const b = [...searchKey(right).replace(/[^\p{L}]/gu, "")];
  const length = Math.max(a.length, b.length);
  if (!Math.min(a.length, b.length) || length > 64) return 0;
  let previous = b.map((_, i) => i + 1);
  previous.unshift(0);
  for (const [i, char] of a.entries()) {
    const current = [i + 1];
    for (const [j, other] of b.entries())
      current.push(
        Math.min(
          current[j] + 1,
          previous[j + 1] + 1,
          previous[j] + Number(char !== other),
        ),
      );
    previous = current;
  }
  const distance = previous[b.length];
  return Math.min(a.length, b.length) <= 4 && distance > 1
    ? 0
    : (length - distance) / length;
}

export function choicePool(
  target: ChoiceWord,
  candidates: Iterable<ChoiceWord>,
  english: boolean,
  limit = 8,
) {
  const sense = choiceSense(target, english);
  if (!sense) return [];
  const pool: SenseChoice[] = [];
  const selected: Word["senses"] = [];
  for (const candidate of candidates) {
    if (
      candidate.id === target.id ||
      searchKey(candidate.word) === searchKey(target.word)
    )
      continue;
    const option = choiceSense(candidate, english);
    if (
      !option ||
      (candidate.entryType ?? "word") !== (target.entryType ?? "word") ||
      (target.entryType !== "expression" && option.pos !== sense.pos) ||
      target.senses.some((other) => matches(other, option)) ||
      selected.some((other) => matches(other, option))
    )
      continue;
    selected.push(option);
    pool.push({
      wordId: candidate.id,
      word: candidate.word,
      senseId: option.id,
      en: option.en,
      zh: option.zh,
      meaning: english ? option.en : option.zh,
    });
    if (pool.length >= limit) break;
  }
  return pool;
}

export function choicesFromPool(
  word: ChoiceWord,
  pool: readonly SenseChoice[],
  english: boolean,
  random = Math.random,
) {
  const sense = choiceSense(word, english);
  if (!sense || pool.length < 3) return;
  const choices: Choice[] = [
    {
      wordId: word.id,
      word: word.word,
      meaning: english ? sense.en : sense.zh,
    },
    ...pool
      .slice(0, 3)
      .map(({ wordId, word, meaning }) => ({ wordId, word, meaning })),
  ];
  for (let i = choices.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [choices[i], choices[j]] = [choices[j], choices[i]];
  }
  return choices;
}

export function reinforcementChoices(
  lib: Library,
  word: Word,
  english: boolean,
  random = Math.random,
) {
  const linked = new Set(
    lib.groups
      .filter((g) => g.wordIds.includes(word.id))
      .flatMap((g) => g.wordIds),
  );
  const peers = new Set(
    (lib.settings?.collections ?? [])
      .filter((c) => c.wordIds.includes(word.id))
      .flatMap((c) => c.wordIds),
  );
  const candidates = lib.words
    .filter((w) => !w.archived && w.practice)
    .map((w) => ({
      w,
      rank: linked.has(w.id) ? 0 : peers.has(w.id) ? 1 : 2,
      tie: random(),
    }))
    .sort((a, b) => a.rank - b.rank || a.tie - b.tie)
    .map(({ w }) => w);
  return choicesFromPool(
    word,
    choicePool(word, candidates, english, 3),
    english,
    random,
  );
}
