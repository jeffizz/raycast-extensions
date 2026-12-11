import { Action, ActionPanel, Detail, useNavigation } from "@raycast/api";
import { useRef, useState } from "react";
import { usePromise } from "@raycast/utils";
import type { Example, Word } from "../core/model";
import { uid } from "../core/model";
import { exampleCell, highlightExample } from "../core/example-markdown";
import { studyMnemonicMarkdown } from "../core/mnemonic-markdown";
import { md } from "../core/presentation";
import { autoBackup, report, store } from "../runtime";
import { speakTexts } from "../speech";
import { generate, getConfig } from "./client";
import {
  candidateMatch,
  generationInput,
  sameSenseHeadword,
} from "./duplicates";
import type { Candidate } from "./core";

export async function saveFirstExamples(
  libraryId: string,
  word: Word,
  senseId: string,
  items: Candidate[],
  scope: "word" | "sense" = "word",
) {
  const seen = new Set<string>();
  const examples: Example[] = [];
  for (const { french, translation } of items) {
    if (!french?.trim() || !translation?.trim()) continue;
    const key = french.trim().normalize("NFC").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    examples.push({ id: uid(), senseId, french, translation });
  }
  if (!examples.length) throw Error("No usable examples were returned.");
  const latest = await store.loadWordContent(word.id);
  if (latest.libraryId !== libraryId) throw Error("The library changed.");
  const hasExamples = (current: Word) =>
    current.examples.some(
      (example) => scope === "word" || example.senseId === senseId,
    );
  if (hasExamples(latest.words[0])) return latest.words[0];
  const originalSense = word.senses.find(({ id }) => id === senseId);
  let savedExamples = latest.words[0].examples;
  await store.updateWord(
    word.id,
    (current) => {
      if (
        hasExamples(current) ||
        current.word !== word.word ||
        JSON.stringify(current.senses.find(({ id }) => id === senseId)) !==
          JSON.stringify(originalSense)
      )
        throw Error("The word changed. Try again.");
      current.examples.push(...examples);
      savedExamples = current.examples;
    },
    libraryId,
  );
  void autoBackup();
  return { ...latest.words[0], examples: savedExamples };
}

export async function loadStudyExamples(
  wordId: string,
  libraryId: string,
  signal: AbortSignal,
  selectedSenseId?: string,
  generateIfEmpty = true,
  scope: "word" | "sense" = "word",
) {
  const snapshot = await store.loadWordContent(wordId);
  if (snapshot.libraryId !== libraryId) throw Error("The library changed.");
  const word = snapshot.words[0];
  const sense =
    selectedSenseId && scope === "sense"
      ? word.senses.find(({ id }) => id === selectedSenseId)
      : studySense(word, selectedSenseId);
  if (
    !sense ||
    !generateIfEmpty ||
    word.examples.some(
      (example) => scope === "word" || example.senseId === sense.id,
    )
  )
    return word;
  const config = await getConfig();
  signal.throwIfAborted();
  const result = await generate(
    config,
    "examples",
    generationInput(word.word, word, "examples", sense.id),
    signal,
  );
  signal.throwIfAborted();
  return saveFirstExamples(libraryId, word, sense.id, result.items, scope);
}

const studySense = (word: Word, senseId?: string) =>
  word.senses.find(({ id }) => id === senseId) ?? word.senses[0];
const noteTasks = ["mnemonic", "collocations", "family"] as const;
type NoteTask = (typeof noteTasks)[number];
const noteLabels = {
  mnemonic: "Mnemonic",
  collocations: "Collocations",
  family: "Word Family",
};

function noteInput(word: Word, task: NoteTask, selectedSenseId?: string) {
  const sense = studySense(word, selectedSenseId);
  return task === "family"
    ? JSON.stringify({
        word: word.word,
        senses: sense ? [{ pos: sense.pos, zh: sense.zh, en: sense.en }] : [],
      })
    : generationInput(word.word, word, task, sense?.id ?? "");
}

async function localNotes(
  word: Word,
  libraryId: string,
  selectedSenseId?: string,
) {
  const activeSense = studySense(word, selectedSenseId)?.id;
  const notes: Partial<Record<NoteTask, string>> = {};
  if (word.mnemonic?.trim())
    notes.mnemonic = studyMnemonicMarkdown(word.mnemonic);
  const collocations = word.collocationEntries?.filter(
    ({ senseId }) => !senseId || senseId === activeSense,
  );
  if (collocations?.length)
    notes.collocations = collocations
      .map(({ pattern, meaning }) => "- " + md(pattern) + " · " + md(meaning))
      .join("\n");
  else if (word.collocations?.trim())
    notes.collocations = md(word.collocations);
  const links = (word.familyLinks ?? [])
    .filter(({ senseId }) => senseId === activeSense)
    .slice(0, 12);
  // Read only a bounded number of linked words, never the vocabulary index.
  for (const link of links) {
    const target = await store
      .loadWordContent(link.targetWordId)
      .catch(() => undefined);
    const member =
      target?.libraryId === libraryId ? target.words[0] : undefined;
    if (!member || member.archived) continue;
    notes.family =
      (notes.family ? notes.family + "\n" : "") +
      "- " +
      md(member.word) +
      " · " +
      md(link.description);
  }
  return notes;
}

async function readNote(
  word: Word,
  task: NoteTask,
  signal: AbortSignal,
  cacheOnly: boolean,
  selectedSenseId?: string,
) {
  const config = await getConfig();
  signal.throwIfAborted();
  const result = await generate(
    config,
    task,
    noteInput(word, task, selectedSenseId),
    signal,
    false,
    cacheOnly,
  );
  if (task === "mnemonic")
    return result.items
      .map(({ text }) => studyMnemonicMarkdown(text ?? ""))
      .filter(Boolean)
      .join("\n");
  return result.items
    .map(
      (item) =>
        "- " +
        [item.headword, item.pattern, item.meaning, item.zh, item.text]
          .filter((value): value is string => !!value)
          .map(md)
          .join(" · "),
    )
    .join("\n");
}

const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

export function StudyWord({
  wordId,
  libraryId,
  selectedSenseId,
  renderWordActions,
  backTitle = "Back to Practice",
}: {
  backTitle?: string;
  wordId: string;
  libraryId: string;
  selectedSenseId?: string;
  renderWordActions: (
    word: Word,
    senseId: string | undefined,
    refresh: () => Promise<void>,
  ) => React.ReactElement;
}) {
  const { pop } = useNavigation();
  const abortable = useRef<AbortController | null>(null);
  const allowInitialGeneration = useRef(true);
  const {
    data: word,
    isLoading,
    error,
    revalidate,
  } = usePromise(
    (id: string, lib: string) =>
      loadStudyExamples(
        id,
        lib,
        abortable.current!.signal,
        selectedSenseId,
        allowInitialGeneration.current,
      ),
    [wordId, libraryId],
    { abortable },
  );
  const notesAbort = useRef<AbortController | null>(null);
  const [fetched, setFetched] = useState<Partial<Record<NoteTask, string>>>({});
  const [preview, setPreview] = useState<Example[]>([]);
  const [senseCandidates, setSenseCandidates] = useState<Candidate[]>([]);
  const { data: loadedNotes, isLoading: notesLoading } = usePromise(
    async (word: Word | undefined) => {
      if (!word) return {};
      const signal = notesAbort.current!.signal;
      const result = await localNotes(word, libraryId, selectedSenseId);
      if (signal.aborted) return result;
      setFetched(result);
      const cacheOnly = !allowInitialGeneration.current;
      const sense = studySense(word, selectedSenseId);
      const failures: string[] = [];
      if (
        sense &&
        word.examples.length &&
        !word.examples.some((example) => example.senseId === sense.id)
      ) {
        try {
          const response = await generate(
            await getConfig(),
            "examples",
            generationInput(word.word, word, "examples", sense.id),
            signal,
            false,
            cacheOnly,
          );
          if (!signal.aborted)
            setPreview(
              response.items.flatMap((item, index) =>
                item.french && item.translation
                  ? [
                      {
                        id: "preview-" + index,
                        senseId: sense.id,
                        french: item.french,
                        translation: item.translation,
                      },
                    ]
                  : [],
              ),
            );
        } catch {
          failures.push("Examples");
        }
      }
      for (const task of noteTasks) {
        if (signal.aborted) break;
        if (result[task]) continue;
        try {
          const text = await readNote(
            word,
            task,
            signal,
            cacheOnly,
            selectedSenseId,
          );
          if (!signal.aborted && text)
            setFetched((previous) => ({ ...previous, [task]: text }));
        } catch {
          failures.push(noteLabels[task]);
        }
      }
      if (!signal.aborted) {
        try {
          const response = await generate(
            await getConfig(),
            "senses",
            generationInput(word.word, word, "senses", sense?.id ?? ""),
            signal,
            false,
            cacheOnly,
          );
          if (!signal.aborted) setSenseCandidates(response.items);
        } catch {
          failures.push("Other Senses");
        }
      }
      if (!signal.aborted && !cacheOnly && failures.length)
        await report(Error("Could not fetch: " + failures.join(", ")));
      return result;
    },
    [word],
    { execute: !!word, abortable: notesAbort },
  );

  const sense = word && studySense(word, selectedSenseId);
  const savedExamples =
    word?.examples.filter((example) => example.senseId === sense?.id) ?? [];
  const examples = savedExamples.length ? savedExamples : preview;
  const refresh = async () => {
    allowInitialGeneration.current = false;
    notesAbort.current?.abort();
    setPreview([]);
    setFetched({});
    setSenseCandidates([]);
    await revalidate();
  };
  const rows = examples.map((example, i) => {
    return (
      "| " +
      (i + 1) +
      " | " +
      highlightExample(example.french, word?.word ?? "") +
      " | " +
      exampleCell(example.translation) +
      " |"
    );
  });
  const table = [
    "| # | French | Chinese |",
    "| --- | --- | --- |",
    ...rows,
  ].join("\n");

  const senseLine = ({ pos, zh, en }: Pick<Candidate, "pos" | "zh" | "en">) =>
    "- " +
    [pos, zh, en]
      .filter((value): value is string => !!value?.trim())
      .map(md)
      .join(" · ");
  const otherSenses = word?.senses.filter(({ id }) => id !== sense?.id) ?? [];
  const newSenses = word
    ? senseCandidates.filter(
        (candidate) =>
          (!candidate.headword ||
            sameSenseHeadword(candidate.headword, word.word)) &&
          candidateMatch(candidate, word, "senses")?.status !== "equivalent",
      )
    : [];
  const otherSensesMarkdown = [
    "### Other Senses",
    otherSenses.length
      ? "**Saved**\n\n" + otherSenses.map(senseLine).join("\n")
      : "",
    newSenses.length
      ? "**AI Candidates · Not Saved**\n\n" +
        newSenses.map(senseLine).join("\n")
      : "",
    !otherSenses.length && !newSenses.length ? "No other senses to show." : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return (
    <Detail
      navigationTitle="Study This Word"
      isLoading={isLoading || notesLoading}
      markdown={
        error
          ? md(error.message)
          : !word
            ? ""
            : [
                [
                  "**" + md(word.word) + "**",
                  sense?.pos && md(sense.pos),
                  sense?.zh && md(sense.zh),
                  sense?.en && md(sense.en),
                ]
                  .filter(Boolean)
                  .join(" · "),
                examples.length
                  ? savedExamples.length
                    ? table
                    : "AI examples · Not saved\n\n" + table
                  : "No saved examples for this sense.",
                fetched.mnemonic,
                ...noteTasks
                  .filter((task) => task !== "mnemonic")
                  .map((task) =>
                    fetched[task]
                      ? "### " + noteLabels[task] + "\n\n" + fetched[task]
                      : "",
                  ),
                loadedNotes && !notesLoading ? otherSensesMarkdown : "",
              ]
                .filter(Boolean)
                .join("\n\n")
      }
      actions={
        <ActionPanel>
          {examples.map(({ id, french }, i) => (
            <Action
              key={id}
              title={"Speak Example " + (i + 1)}
              shortcut={
                i < digits.length
                  ? { modifiers: ["cmd"], key: digits[i] }
                  : undefined
              }
              onAction={() => speakTexts([french]).catch(report)}
            />
          ))}
          {word && renderWordActions(word, sense?.id, refresh)}
          <Action title={backTitle} onAction={pop} />
          {error && (
            <Action title="Retry" onAction={() => revalidate().catch(report)} />
          )}
        </ActionPanel>
      }
    />
  );
}
