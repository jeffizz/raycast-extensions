import { md } from "./presentation";

const literal = (text: string) => md(text.replace(/&/g, "&amp;"));

// Keep the list structure under our control; allow only inline emphasis.
export function studyMnemonicMarkdown(text: string): string {
  const cues: string[][] = [];
  let cue: string[] | undefined;
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (!line) {
      cue = undefined;
      continue;
    }
    const bullet = /^[-*+•]\s+/u;
    if (!cue || bullet.test(line)) {
      cue = [];
      cues.push(cue);
    }
    cue.push(line.replace(bullet, ""));
  }
  return cues
    .map(
      (lines) =>
        "- " +
        lines
          .map((line) => {
            const emphasis =
              /(?<![\\*])(\*{1,2})(?![\s*])([^*\n]+?)(?<![\s\\])\1(?!\*)/gu;
            let result = "";
            let offset = 0;
            for (const match of line.matchAll(emphasis)) {
              const index = match.index;
              result += literal(line.slice(offset, index));
              result += match[1] + literal(match[2]) + match[1];
              offset = index + match[0].length;
            }
            return result + literal(line.slice(offset));
          })
          .join("  \n  "),
    )
    .join("\n");
}
