import { environment, getSelectedText, showHUD } from "@raycast/api";
import {
  cleanNounInput,
  linkedNouns,
  lookupNoun,
  speechPlanForSelection,
  stripArticle,
} from "./nouns/lexicon";
import { playFrenchSpeechItems } from "./tts";

export default async function Command() {
  let text: string;
  try {
    text = (await getSelectedText()).trim();
  } catch {
    await showHUD("Select a French noun first");
    return;
  }
  const cleaned = cleanNounInput(text);
  if (cleaned === null) {
    await showHUD("Unmatched parentheses. Select the noun again");
    return;
  }
  text = cleaned;
  const term = stripArticle(text);
  if (
    !term ||
    term.length > 60 ||
    !/^[\p{L}\p{M}]+(?:['-][\p{L}\p{M}]+)*$/u.test(term)
  ) {
    await showHUD("Select one French noun or article phrase");
    return;
  }
  try {
    const matches = await lookupNoun(environment.assetsPath, text);
    if (!matches.length) {
      await showHUD("Noun not found in the offline lexicon");
      return;
    }
    const related = await linkedNouns(environment.assetsPath, matches);
    const { phrases, ambiguous } = speechPlanForSelection(
      matches,
      text,
      related,
    );
    if (!phrases.length) {
      await showHUD("No reliable article phrase. Try Noun Lookup");
      return;
    }
    await showHUD(phrases.join(" / ") + (ambiguous ? " (ambiguous)" : ""));
    await playFrenchSpeechItems(phrases);
  } catch (error) {
    await showHUD(
      `Playback failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
