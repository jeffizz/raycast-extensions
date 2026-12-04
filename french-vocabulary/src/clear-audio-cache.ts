import { showHUD } from "@raycast/api";
import { clearPronunciationCache } from "./tts/clear-cache";

export default async function Command() {
  try {
    await clearPronunciationCache();
  } catch {
    await showHUD("Could Not Clear Audio Cache");
  }
}
