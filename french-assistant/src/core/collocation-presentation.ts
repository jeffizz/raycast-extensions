import { md, translationValues, type LanguageMode } from "./presentation";

export const inlineExampleId = (id: string) => `example:${id}`;

// The inline preview is physically below the active row. Selecting it from
// above advances to the next real row, even across a word section boundary.
export function collocationSelection(
  ids: readonly string[],
  expandedId: string | undefined,
  incomingId: string | null,
) {
  if (expandedId && incomingId === inlineExampleId(expandedId)) {
    const index = ids.indexOf(expandedId);
    return index >= 0 ? (ids[index + 1] ?? expandedId) : undefined;
  }
  return incomingId && ids.includes(incomingId) ? incomingId : undefined;
}

const oneLine = (text: string) => text.trim().replace(/\s+/g, " ");

export function inlineCollocationExample(french: string, translation: string) {
  return {
    title: oneLine(french),
    subtitle: oneLine(translation) || undefined,
  };
}

type DetailContent = {
  word: string;
  zh: string;
  en: string;
  pattern: string;
  french: string;
  translation: string;
};
export function collocationDetailMarkdown(
  row: DetailContent,
  language?: LanguageMode,
) {
  return [
    `## ${md(row.pattern)}`,
    ...translationValues(row, language).filter(Boolean).map(md),
    row.word && "Related Headword · " + md(row.word),
    row.french && "---",
    md(oneLine(row.french)),
    md(oneLine(row.translation)),
  ]
    .filter(Boolean)
    .join("\n\n");
}
