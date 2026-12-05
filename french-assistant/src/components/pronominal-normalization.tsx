import { Action, confirmAlert, Icon } from "@raycast/api";
import { useRef } from "react";
import {
  normalizedPronominalSpelling,
  spellingConflicts,
} from "../core/headword-review";
import type { Word } from "../core/model";
import { autoBackup, report, store } from "../runtime";

export async function confirmPronominalRename(word: Word, libraryId: string) {
  const target = normalizedPronominalSpelling(word);
  if (!target || word.archived) throw Error("This entry cannot be normalized.");
  if (
    !(await confirmAlert({
      title: "Normalize Pronominal Spelling?",
      message:
        word.word +
        " → " +
        target +
        "\n\nThis keeps the same word ID, senses, and learning history.",
      primaryAction: { title: "Rename Word" },
    }))
  )
    return false;
  const snapshot = await store.loadHeadwords();
  if (snapshot.libraryId !== libraryId)
    throw Error("Library changed. Reopen pronominal review.");
  const conflicts = spellingConflicts(snapshot.words, word.id, target);
  if (conflicts.length)
    throw Error(
      "The target spelling already exists" +
        (conflicts.some((entry) => entry.archived)
          ? ", including in Archive"
          : "") +
        ". Scan again to compare.",
    );
  await store.updateWord(
    word.id,
    (current) => {
      if (
        current.archived ||
        current.word !== word.word ||
        normalizedPronominalSpelling(current) !== target
      )
        throw Error("Entry changed. Scan again.");
      current.word = target;
    },
    libraryId,
    snapshot.revision,
  );
  return target;
}

export function NormalizePronominalSpellingAction({
  word,
  libraryId,
  onRenamed,
}: {
  word: Word;
  libraryId: string;
  onRenamed: (spelling: string) => void | Promise<void>;
}) {
  const pending = useRef(false);
  if (word.archived || !normalizedPronominalSpelling(word)) return null;
  return (
    <Action
      title="Normalize Pronominal Spelling"
      icon={Icon.Pencil}
      onAction={async () => {
        if (pending.current) return;
        pending.current = true;
        try {
          const spelling = await confirmPronominalRename(word, libraryId);
          if (!spelling) return;
          void autoBackup();
          await onRenamed(spelling);
        } catch (error) {
          await report(error);
        } finally {
          pending.current = false;
        }
      }}
    />
  );
}
