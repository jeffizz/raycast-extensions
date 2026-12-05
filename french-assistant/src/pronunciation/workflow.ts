import { setTimeout as delay } from "node:timers/promises";
import {
  translationToastContent,
  translationToastDuration,
} from "./translation-toast";
import { Clipboard, showToast, Toast } from "@raycast/api";
import { translateNouns } from "../basics/nouns/deepl";
import { speakTexts } from "../speech";
import { getPreferences } from "./preferences";
import { characterCount, validateText } from "./text-safety";

export async function speakAndMaybeTranslate(
  spoken: string,
  original: string,
  language: "fr" | "en",
) {
  const prefs = getPreferences();
  const text = validateText(original, prefs.strictPrivacyChecks !== false);
  const key = prefs.deepLApiKey?.trim();
  if (!spoken.trim()) throw Error("No pronounceable text found.");
  const audio = speakTexts([spoken], {
    language,
    elevenOnly: characterCount(text) > 175,
  });
  if (!key) return audio;
  const translation = async () => {
    try {
      const [result] = await translateNouns(
        [text],
        key,
        prefs.deepLApiPlan ?? "free",
        undefined,
        language,
      );
      const translated = result?.trim();
      if (!translated) throw Error("DeepL returned empty text.");
      const duration = translationToastDuration(
        prefs.translationToastDurationSeconds,
      );
      const toast = await showToast({
        style:
          duration === undefined ? Toast.Style.Success : Toast.Style.Animated,
        ...translationToastContent(translated),
        primaryAction: {
          title: "Copy",
          onAction: () => Clipboard.copy(translated),
        },
      });
      if (duration !== undefined) {
        await delay(duration * 1000);
        await toast.hide();
      }
    } catch {
      await showToast({
        style: Toast.Style.Failure,
        title: "DeepL Translation Failed",
        message: "Check the DeepL API key, plan, quota, or connection.",
      });
    }
  };
  const [played] = await Promise.allSettled([audio, translation()]);
  if (played.status === "rejected") throw played.reason;
}
