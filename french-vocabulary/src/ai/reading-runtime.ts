import { confirmAlert, environment } from "@raycast/api";
import { generate, getConfig } from "./client";
import { providers } from "./core";
import { inspectReadingInput } from "./reading-analysis";
import { preferences, webdavConfig } from "../runtime";
import { backupReadings } from "./reading-backup";
import { ReadingHistory } from "./reading-history";

export const readingHistory = new ReadingHistory(environment.supportPath);

export async function requestReadingAnalysis(
  text: string,
  signal: AbortSignal,
) {
  const input = inspectReadingInput(text);
  if (!input.sentences) throw Error(input.error);
  const config = await getConfig();
  const provider =
    config.connection === "codex" ? "Codex CLI" : providers[config.provider];
  if (
    input.warning &&
    !(await confirmAlert({
      title: "Send Possible Personal Information?",
      message: `The text may contain personal contact or account information. Review it before sending to ${provider}.`,
      primaryAction: { title: "Send Text" },
    }))
  )
    return;
  signal.throwIfAborted();
  const result = await generate(
    config,
    "reading",
    JSON.stringify({ text, sentences: input.sentences }),
    signal,
  );
  signal.throwIfAborted();
  const analysis = result.items[0]?.reading;
  if (!analysis) throw Error("The AI did not return a valid reading analysis.");
  return {
    id: "",
    at: result.generatedAt ?? new Date().toISOString(),
    text,
    analysis,
    provider,
    model: config.model,
  };
}

const pending = new Set<string>();
let sweep = false;
let uploading = false;

function enabled() {
  const prefs = preferences();
  return prefs.autoBackup && !!prefs.webdavUrl;
}

export async function autoBackupReading(id?: string) {
  if (!enabled() || id === "") return;
  if (id === undefined) sweep = true;
  else if (pending.size < 500) pending.add(id);
  else sweep = true;
  if (uploading) return;
  uploading = true;
  try {
    while (enabled() && (sweep || pending.size)) {
      const ids = sweep ? undefined : [...pending];
      sweep = false;
      pending.clear();
      await backupReadings(readingHistory, webdavConfig(), ids);
    }
  } finally {
    uploading = false;
    pending.clear();
    sweep = false;
  }
}
