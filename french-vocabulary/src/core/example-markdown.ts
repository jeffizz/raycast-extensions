import { md } from "./presentation";

const escapePattern = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const apostrophes = (text: string) => text.replace(/[’‘]/g, "'");
export const exampleCell = (text: string) =>
  md(text.replace(/\s+/g, " ")).replace(/\\?\|/g, "&#124;");

export function highlightExample(sentence: string, headword: string) {
  const text = sentence.normalize("NFC").replace(/\s+/g, " ");
  const head = apostrophes(headword.normalize("NFC").trim());
  const pronominal = head.match(/^([\p{L}\p{M}-]+)\s*\((se|s')\)$/iu);
  const annotated = head.match(
    /^([\p{L}\p{M}-]+)(?:\s*\((e|es|s)\)|(,\s*(?:e|es|s)))$/iu,
  );
  const suffix = annotated?.[2] ?? annotated?.[3]?.slice(1).trim();
  const lemma = head.replace(/\s+\([^()]+\)$/u, "");
  const variants = pronominal
    ? [
        pronominal[2].toLowerCase() === "se"
          ? "se " + pronominal[1]
          : "s'" + pronominal[1],
      ]
    : annotated && suffix
      ? [annotated[1] + suffix, annotated[1]]
      : [lemma];
  if (!variants[0]) return exampleCell(text);
  const pattern = variants
    .map((value) => escapePattern(value).replace(/'/g, "['’‘]"))
    .join("|");
  const matches = text.matchAll(
    new RegExp(
      "(?<![\\p{L}\\p{M}\\p{N}])(?:" + pattern + ")(?![\\p{L}\\p{M}\\p{N}])",
      "giu",
    ),
  );
  let cursor = 0;
  let result = "";
  for (const match of matches) {
    result +=
      exampleCell(text.slice(cursor, match.index)) +
      "**" +
      exampleCell(match[0]) +
      "**";
    cursor = match.index + match[0].length;
  }
  return result + exampleCell(text.slice(cursor));
}
