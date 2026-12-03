import { md } from "../core/presentation";
import type { CollectionContent } from "./reading-history";

export function collectionReviewMarkdown(
  kind: CollectionContent,
  rows: readonly { title: string; gloss: string }[],
) {
  if (!rows.length) return "No items in this collection.";
  const escape = (text: string) => md(text.replace(/&/g, "&amp;"));
  if (kind === "texts") {
    const paragraph = (text: string) =>
      escape(text).replace(/\r\n?|\n/g, "  \n");
    return rows
      .map(({ title, gloss }) =>
        [paragraph(title), paragraph(gloss)].filter(Boolean).join("\n\n"),
      )
      .join("\n\n---\n\n");
  }
  const cell = (text: string) => escape(text).replace(/\s+/g, " ").trim();
  return [
    kind === "vocabulary"
      ? "| Vocabulary | Meaning |"
      : "| Collocation | Meaning |",
    "| --- | --- |",
    ...rows.map(({ title, gloss }) => `| ${cell(title)} | ${cell(gloss)} |`),
  ].join("\n");
}
