import { speakTexts } from "../speech";
import { execFile } from "child_process";
import { promisify } from "util";
import { existsSync } from "fs";

const execFileAsync = promisify(execFile);

export async function playLocalAudio(localPath: string): Promise<void> {
  if (!existsSync(localPath)) {
    throw new Error(`Local audio missing: ${localPath}`);
  }
  await execFileAsync("/usr/bin/afplay", [localPath]);
}

/** Match the frdic conjugation example: a question mark and a literal tab separate items. */
export function formatFrenchSpeechItems(items: string[]): string {
  const phrases = items.map((item) => item.trim()).filter(Boolean);
  if (phrases.some((item) => /[\t\r\n]/.test(item)))
    throw new Error("Speech phrases cannot contain tabs or newlines");
  return phrases.join("?\t");
}

export async function playFrenchSpeechItems(items: string[]): Promise<void> {
  const text = formatFrenchSpeechItems(items);
  if (!text) throw new Error("No text to speak");
  await playFrenchSpeech(text);
}

export async function playFrenchSpeech(text: string): Promise<void> {
  await speakTexts([text]);
}
