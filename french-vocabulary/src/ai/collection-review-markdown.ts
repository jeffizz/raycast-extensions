import { md } from "../core/presentation";
import { readingQuoteMatch } from "./reading-analysis";
import type { CollectionContent } from "./reading-history";

export function collectionReviewMarkdown(
  kind: CollectionContent,
  rows: readonly { title: string; gloss: string; quotes?: readonly string[] }[],
) {
  if (!rows.length) return "No items in this collection.";
  const escape = (text: string) => md(text.replace(/&/g, "&amp;"));
  if (kind === "texts") {
    const paragraph = (text: string) =>
      escape(text).replace(/\r\n?|\n/g, "  \n");
    const highlight = (text: string, quotes: readonly string[]) => {
      const spans = quotes
        .flatMap((quote) => {
          const match = readingQuoteMatch(text, quote);
          return match?.[0]
            ? [{ start: match.index, end: match.index + match[0].length }]
            : [];
        })
        .sort((a, b) => a.start - b.start || b.end - a.end);
      const ranges: typeof spans = [];
      for (const span of spans) {
        const previous = ranges.at(-1);
        if (previous && span.start < previous.end)
          previous.end = Math.max(previous.end, span.end);
        else ranges.push(span);
      }
      let cursor = 0;
      let result = "";
      for (const { start, end } of ranges) {
        result +=
          paragraph(text.slice(cursor, start)) +
          "**" +
          paragraph(text.slice(start, end)) +
          "**";
        cursor = end;
      }
      return result + paragraph(text.slice(cursor));
    };
    return rows
      .map(({ title, gloss, quotes }) =>
        [highlight(title, quotes ?? []), paragraph(gloss)]
          .filter(Boolean)
          .join("\n\n"),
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
