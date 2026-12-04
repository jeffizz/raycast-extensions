import { showToast, Toast } from "@raycast/api";
import { speakTexts } from "../speech";

export async function playSpeech(parts: string[], label: string) {
  const toast = await showToast({
    style: Toast.Style.Animated,
    title: "Pronouncing " + label,
  });
  try {
    await speakTexts(parts, { language: "fr" });
    await toast.hide();
  } catch (error) {
    toast.style = Toast.Style.Failure;
    toast.title = "Pronunciation Failed";
    toast.message =
      error instanceof Error ? error.message : "Audio could not be played.";
  }
}
