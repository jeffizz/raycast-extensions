import { md } from "./presentation";

const literal = (text: string) => md(text.replace(/&/g, "&amp;"));

// Keep the list structure under our control; allow only inline emphasis.
export function studyMnemonicMarkdown(text: string): string {
  return text
    .split(/\r\n?|\n/)
    .map((line) => line.trim().replace(/^[-*+•]\s+/u, ""))
    .filter(Boolean)
    .map((line) => {
      const emphasis =
        /(?<![\\*])(\*{1,2})(?![\s*])([^*\n]+?)(?<![\s\\])\1(?!\*)/gu;
      let result = "- ";
      let offset = 0;
      for (const match of line.matchAll(emphasis)) {
        const index = match.index;
        result += literal(line.slice(offset, index));
        result += match[1] + literal(match[2]) + match[1];
        offset = index + match[0].length;
      }
      return result + literal(line.slice(offset));
    })
    .join("\n");
}
