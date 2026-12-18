import { getTaskConfig } from "./model-preferences";
import { environment } from "@raycast/api";
import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  choiceHintLimit,
  choicePool,
  mergeChoiceHints,
  choiceSense,
  choiceSpellingSimilarity,
  type SenseChoice,
} from "../core/reinforcement";
import { modeIncludes } from "../core/practice-settings";
import type { Store } from "../core/sqlite";
import { generate } from "./client";
import { choiceCandidateLimit } from "./core";

const directory = () => join(environment.supportPath, "ai-choice-picks");
const maxCacheEntries = 256;
const pickTTL = 30 * 86400000;
const hintTTL = 90 * 86400000;
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
let preparing = false;

export async function readChoiceMaterial(
  store: Store,
  libraryId: string,
  id: string,
  english: boolean,
  useAI: boolean,
  signal?: AbortSignal,
) {
  const lib = await store.loadWordContent(id).catch((error) => {
    if (error instanceof Error && error.message === "Word no longer exists.")
      return;
    throw error;
  });
  signal?.throwIfAborted();
  if (!lib || lib.libraryId !== libraryId) return;
  const word = lib.words[0];
  if (
    word.archived ||
    !word.practice ||
    !modeIncludes(lib, "meaning", id, undefined, word)
  )
    return;
  const sense = choiceSense(word, english);
  if (!sense) return;

  const candidates: (Awaited<
    ReturnType<Store["loadChoiceCandidatePage"]>
  >[number] & { similarity: number })[] = [];
  let pool: SenseChoice[] = [];
  const size = useAI ? choiceCandidateLimit : 3;
  for (let page = 0; page < 3; page++) {
    const batch = await store.loadChoiceCandidatePage(
      libraryId,
      id,
      sense.pos,
      english,
      page,
    );
    signal?.throwIfAborted();
    for (const candidate of batch) {
      const similarity = choiceSpellingSimilarity(word.word, candidate.word);
      const rank =
        candidate.rank <= 1
          ? candidate.rank
          : similarity > 0.6
            ? 2
            : candidate.rank === 3
              ? 3
              : 4;
      candidates.push({ ...candidate, rank, similarity });
    }
    candidates.sort((a, b) => a.rank - b.rank || b.similarity - a.similarity);
    pool = choicePool(word, candidates, english, size);
    if (pool.length >= size || batch.length < 24) break;
  }
  if (pool.length < 3 && !useAI) return;
  return {
    store,
    libraryId,
    word,
    english,
    sense,
    pool,
    key: hash([2, libraryId, english, id]),
    target: hash([
      word.word,
      word.entryType ?? "word",
      word.senses.map(({ id, pos, zh, en }) => [id, pos, zh, en]),
    ]),
  };
}

type Material = NonNullable<Awaited<ReturnType<typeof readChoiceMaterial>>>;
type Hint = { wordId: string; senseId: string };
type PickRef = Hint & { content: string };
type Entry = { target: string; at: number; picks: PickRef[]; hints: Hint[] };
const signature = ({ word, senseId, en, zh }: SenseChoice) =>
  hash([word, senseId, en, zh]);

function isHint(value: unknown): value is Hint {
  if (!value || typeof value !== "object") return false;
  const { wordId, senseId } = value as Partial<Hint>;
  return [wordId, senseId].every(
    (id) => typeof id === "string" && id.length > 0 && id.length <= 128,
  );
}

async function readEntry(key: string): Promise<Entry | undefined> {
  try {
    const path = join(directory(), key + ".json");
    const info = await stat(path);
    if (info.size > 4096) return;
    const entry = JSON.parse(await readFile(path, "utf8")) as Entry;
    if (
      typeof entry?.target === "string" &&
      Number.isFinite(entry.at) &&
      Date.now() - entry.at < hintTTL &&
      Array.isArray(entry.picks) &&
      [0, 3].includes(entry.picks.length) &&
      entry.picks.every(
        (pick) => isHint(pick) && typeof pick.content === "string",
      ) &&
      Array.isArray(entry.hints) &&
      entry.hints.length <= choiceHintLimit &&
      entry.hints.every(isHint)
    )
      return entry;
  } catch {
    // Cache misses do not affect practice.
  }
}

async function validateReferences(material: Material, refs: readonly Hint[]) {
  const rows = await material.store.loadChoiceReferences(
    material.libraryId,
    "id",
    refs.map(({ wordId }) => wordId),
  );
  const ordered = refs.flatMap(({ wordId, senseId }) => {
    const row = rows.find((word) => word.id === wordId);
    return row &&
      !row.archived &&
      row.practice &&
      choiceSense(row, material.english)?.id === senseId
      ? [row]
      : [];
  });
  return choicePool(material.word, ordered, material.english);
}

async function validatedPicks(material: Material, entry?: Entry) {
  if (
    !entry ||
    entry.target !== material.target ||
    Date.now() - entry.at >= pickTTL
  )
    return;
  if (!entry.picks.length) return [];
  const pool = await validateReferences(material, entry.picks);
  if (
    pool.length === 3 &&
    pool.every((option, i) => signature(option) === entry.picks[i].content)
  )
    return pool;
}

export async function preparedChoices(material: Material) {
  const picks = await validatedPicks(material, await readEntry(material.key));
  if (picks?.length !== 3) return;
  const now = new Date();
  // Touch eviction metadata only; the original preparation time still governs expiry.
  await utimes(join(directory(), material.key + ".json"), now, now).catch(
    () => {},
  );
  return picks;
}

async function resolveHints(
  material: Material,
  names: string[],
  pool: SenseChoice[],
) {
  const rows = await material.store.loadChoiceReferences(
    material.libraryId,
    "word",
    names,
  );
  const existing = new Set(pool.map(({ wordId }) => wordId));
  const words = names.flatMap((name) => {
    const matches = rows.filter(({ word }) => word === name);
    return matches.length === 1 &&
      !matches[0].archived &&
      matches[0].practice &&
      !existing.has(matches[0].id)
      ? matches
      : [];
  });
  return choicePool(material.word, words, material.english, 2).map(
    ({ wordId, senseId }) => ({ wordId, senseId }),
  );
}

export async function prepareChoice(
  readMaterial: () => Promise<Material | undefined>,
  canRequest: () => boolean,
  signal: AbortSignal,
) {
  if (preparing || signal.aborted) return;
  preparing = true;
  try {
    const material = await readMaterial();
    if (!material) return;
    const old = await readEntry(material.key);
    if (await validatedPicks(material, old)) return;
    const hints = old?.hints.length
      ? await validateReferences(material, old.hints)
      : [];
    const pool = choicePool(
      material.word,
      [...hints, ...material.pool].map(({ wordId, word, senseId, zh, en }) => ({
        id: wordId,
        word,
        senses: [{ ...material.sense, id: senseId, zh, en }],
      })),
      material.english,
      choiceCandidateLimit,
    );
    const { word, sense, english } = material;
    const encode = () =>
      JSON.stringify({
        word: word.word,
        pos: sense.pos,
        correct: english ? sense.en : sense.zh,
        meanings: word.senses.map(({ pos, zh, en }) => [pos, zh, en]),
        candidates: pool.map(({ word, zh, en }, index) => [
          index + 1,
          word,
          zh,
          en,
        ]),
      });
    let input = encode();
    while (pool.length > 3 && Buffer.byteLength(input, "utf8") > 2400) {
      pool.pop();
      input = encode();
    }
    if (pool.length < 3 || Buffer.byteLength(input, "utf8") > 2400) return;
    const config = await getTaskConfig("multiple-choice");
    signal.throwIfAborted();
    if (!canRequest()) return;
    const {
      items: [item],
    } = await generate(config, "multiple-choice", input, signal);
    const indices = JSON.parse(item.text ?? "[]") as number[];
    if (indices.some((index) => !pool[index - 1])) return;
    const picks = indices.map((index) => {
      const option = pool[index - 1];
      return {
        wordId: option.wordId,
        senseId: option.senseId,
        content: signature(option),
      };
    });
    signal.throwIfAborted();
    const newHints = await resolveHints(material, item.suggestions ?? [], pool);
    signal.throwIfAborted();
    const keptHints = mergeChoiceHints(
      newHints,
      hints.map(({ wordId, senseId }) => ({ wordId, senseId })),
    );
    const entry: Entry = {
      target: material.target,
      at: Date.now(),
      picks,
      hints: keptHints,
    };
    const dir = directory();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(join(dir, material.key + ".json"), JSON.stringify(entry), {
      mode: 0o600,
    });
    const files = [];
    for (const name of await readdir(dir)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const path = join(dir, name);
      const info = await stat(path).catch(() => undefined);
      if (info) files.push({ path, time: info.mtimeMs });
    }
    files.sort((a, b) => b.time - a.time);
    for (const [index, file] of files.entries())
      if (index >= maxCacheEntries || Date.now() - file.time >= hintTTL)
        await rm(file.path, { force: true });
  } finally {
    preparing = false;
  }
}
