import { validateText } from "./text-safety";

export const CLIPBOARD_DISABLED_MESSAGE =
  "Clipboard input is off; enable Clipboard Input in French Vocabulary preferences";

/**
 * Clipboard text is untrusted by default: other apps may place passwords or
 * private data there. Strict privacy checks are therefore always applied,
 * regardless of the Local Privacy Checks preference.
 */
export function validateClipboardText(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === "") {
    throw new Error("Clipboard has no plain text; nothing was sent");
  }
  return validateText(replaceLineBreaksWithSpaces(raw), true);
}

/**
 * Replace each CR, LF or CRLF with a single space and collapse the resulting
 * runs of spaces. Tabs are kept, so tab-separated cells still format as a
 * conjugation table.
 */
export function replaceLineBreaksWithSpaces(raw: string): string {
  return raw.replace(/\r\n|\r|\n/g, " ").replace(/ {2,}/g, " ");
}
