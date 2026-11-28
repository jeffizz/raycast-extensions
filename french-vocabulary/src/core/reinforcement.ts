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
function normalized(value: string) {
  return searchKey(value).replace(/[\p{P}\p{Z}\s]/gu, "");
}
function meanings(word: Word, english: boolean) {
  return word.senses
    .flatMap((s) => (english ? s.en : s.zh).split(/[;；\n]/))
    .map(normalized)
    .filter(Boolean);
}
function overlaps(a: string[], b: string[]) {
  return a.some((x) =>
    b.some((y) => x === y || x.includes(y) || y.includes(x)),
  );
}
export function reinforcementChoices(
  lib: Library,
  word: Word,
  english: boolean,
  random = Math.random,
): Choice[] | undefined {
  const sense = word.senses.find((s) => (english ? s.en : s.zh).trim());
  if (!sense) return;
  const text = (w: Word) =>
    w.senses.find((s) => (english ? s.en : s.zh).trim());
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
    .filter(
      (w) =>
        w.id !== word.id &&
        !w.archived &&
        w.practice &&
        text(w)?.pos === sense.pos,
    )
    .map((w) => ({
      w,
      rank: linked.has(w.id) ? 0 : peers.has(w.id) ? 1 : 2,
      tie: random(),
    }))
    .sort((a, b) => a.rank - b.rank || a.tie - b.tie);
  const selected = [word];
  const selectedMeanings = [meanings(word, english)];
  for (const { w } of candidates) {
    const candidateMeanings = meanings(w, english);
    if (selectedMeanings.some((other) => overlaps(other, candidateMeanings)))
      continue;
    selected.push(w);
    selectedMeanings.push(candidateMeanings);
    if (selected.length === 4) break;
  }
  if (selected.length !== 4) return;
  const result = selected.map((w) => ({
    wordId: w.id,
    word: w.word,
    meaning: english ? text(w)!.en : text(w)!.zh,
  }));
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
