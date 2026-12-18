import { EXPRESSION_POS } from "./model";
import type { Mode, Sense, Word } from "./model";
import type { LanguageMode } from "./presentation";
import { translationValues } from "./presentation";
import { checkAnswer } from "./learning";

export function optionalMeaningSpelling(
  answer: string,
  expected: string,
  revealed: boolean,
) {
  if (!revealed || !answer.trim() || checkAnswer(answer, expected).correct)
    return undefined;
  return { expected, answer };
}
export function practiceLayoutKey(mode: Mode) {
  return mode === "copy"
    ? "copy-spelling-list-layout"
    : `practice-list-layout-${mode}`;
}
export function supportsDelayedPronunciation(mode: Mode) {
  return mode === "copy" || mode === "spelling" || mode === "meaning";
}
export function practiceListRow(
  word: Word,
  sense: Sense,
  mode: Mode,
  position: number,
  current: number,
  revealed: boolean,
  language: LanguageMode | undefined,
) {
  const shown = position < current || (position === current && revealed);
  return {
    title: mode === "spelling" && !shown ? String(position + 1) : word.word,
    subtitle: [
      word.entryType === "expression" ? EXPRESSION_POS : sense.pos,
      ...(mode === "meaning" && !shown
        ? []
        : translationValues(sense, language)),
    ]
      .filter(Boolean)
      .join(" · ")
      .replace(/\s+/g, " ")
      .trim(),
  };
}

// Change the native selection together with the revealed row, keeping the
// logical ID stable for hints, study actions and session navigation.
export function meaningRevealRow(questionId: string, rowId: string) {
  const nativeId = JSON.stringify([questionId, "revealed", rowId]);
  return {
    questionId,
    selection(id: string | undefined) {
      return id === rowId ? nativeId : id;
    },
    logicalId(id: string) {
      return id === nativeId ? rowId : id;
    },
  };
}
