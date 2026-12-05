import { md } from "../core/presentation";
import type { CollectionContent } from "./reading-history";
import { formatReadingIPA, type ReadingAnalysis } from "./reading-analysis";

export function collectionReviewMarkdown(
  kind: CollectionContent,
  rows: readonly {
    title: string;
    gloss: string;
    candidate?:
      | ReadingAnalysis["vocabulary"][number]
      | ReadingAnalysis["collocations"][number]
      | null;
  }[],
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
  if (kind === "vocabulary") {
    return [
      "| Vocabulary | Part of Speech | IPA | Chinese | English | Why It Matters |",
      "| --- | --- | --- | --- | --- | --- |",
      ...rows.map(({ title, gloss, candidate }) => {
        const sense = candidate && "pos" in candidate ? candidate : undefined;
        return `| ${[title, sense?.pos, sense?.ipa ? formatReadingIPA(sense.ipa) : "", sense?.zh ?? gloss, sense?.en, sense?.reason].map((field) => cell(field ?? "")).join(" | ")} |`;
      }),
    ].join("\n");
  }
  return [
    "| Collocation | Meaning |",
    "| --- | --- |",
    ...rows.map(({ title, gloss }) => `| ${cell(title)} | ${cell(gloss)} |`),
  ].join("\n");
}
