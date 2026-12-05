import { Clipboard, showHUD } from "@raycast/api";
import { formatConjugation, stripBoundaryParentheses } from "./conjugation";
import { speakAndMaybeTranslate } from "./workflow";
import {
  CLIPBOARD_DISABLED_MESSAGE,
  validateClipboardText,
} from "./clipboard-input";
import { getPreferences } from "../tts/preferences";

export default async function Command() {
  try {
    // Check the persisted opt-in before touching the clipboard at all.
    if (getPreferences().clipboardInputEnabled !== true) {
      throw new Error(CLIPBOARD_DISABLED_MESSAGE);
    }
    const raw = validateClipboardText(await Clipboard.readText());
    const text = stripBoundaryParentheses(raw);
    await speakAndMaybeTranslate(formatConjugation(text) ?? text, text, "fr");
  } catch (error) {
    await showHUD(
      error instanceof Error ? error.message : "Unable to read clipboard text",
    );
  }
}
