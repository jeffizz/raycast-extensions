import { Alert, confirmAlert, environment, showHUD } from "@raycast/api";
import { opendir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { stopSpeech } from "../speech";

export async function clearPronunciationCache() {
  if (
    !(await confirmAlert({
      title: "Clear Audio Cache?",
      message:
        "Remove cached Frdic and ElevenLabs audio shared by vocabulary and Pronounce. Future playback may use API credits. Vocabulary, settings, and backups are unchanged.",
      primaryAction: {
        title: "Clear Cache",
        style: Alert.ActionStyle.Destructive,
      },
    }))
  )
    return;
  stopSpeech();
  const path = join(environment.supportPath, "speech-cache");
  let deleted = 0,
    failed = 0;
  try {
    for await (const entry of await opendir(path)) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.mp3$/.test(entry.name)) continue;
      try {
        await unlink(join(path, entry.name));
        deleted++;
      } catch {
        failed++;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await showHUD(
    failed
      ? `Cleared ${deleted} audio files; ${failed} failed`
      : `Cleared ${deleted} cached audio files`,
  );
}
