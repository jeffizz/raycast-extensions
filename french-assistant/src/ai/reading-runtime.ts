import { getTaskConfig } from "./model-preferences";
import {
  confirmAlert,
  environment,
  LocalStorage,
  showToast,
  Toast,
} from "@raycast/api";
import { generate, type AIConfig } from "./client";
import { providers } from "./core";
import { inspectReadingInput } from "./reading-analysis";
import { preferences, webdavConfig } from "../runtime";
import {
  backupReadings,
  deleteTextBackup,
  textFile,
  deleteReadingBackup,
  removeCollectionImage,
  cleanRemoteImages,
} from "./reading-backup";
import { ReadingHistory } from "./reading-history";

export const readingHistory = new ReadingHistory(environment.supportPath);

export async function requestReadingAnalysis(
  text: string,
  signal: AbortSignal,
  override?: AIConfig,
) {
  const input = inspectReadingInput(text);
  if (!input.sentences) throw Error(input.error);
  const config = override ?? (await getTaskConfig("reading"));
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
let uploading: Promise<void> | undefined;
let deleting = false;
let notified = false;

export function removeSavedImage(id: string, file: string, files: string[]) {
  return duringDeletion(() =>
    removeCollectionImage(
      readingHistory,
      preferences().webdavUrl ? webdavConfig() : undefined,
      id,
      file,
      files,
    ),
  );
}

export function cleanupSavedImages(
  confirm: Parameters<typeof cleanRemoteImages>[1],
) {
  return duringDeletion(() => cleanRemoteImages(webdavConfig(), confirm));
}

async function duringDeletion<T>(run: () => Promise<T>) {
  if (deleting) throw Error("A deletion is already in progress.");
  deleting = true;
  try {
    await uploading?.catch(() => {});
    return await run();
  } finally {
    deleting = false;
    if (sweep || pending.size) void autoBackupReading().catch(() => {});
  }
}

export function deleteSavedReading(id: string) {
  return duringDeletion(async () => {
    const record = await readingHistory.read(id);
    if (!record.temporary && preferences().webdavUrl)
      await deleteReadingBackup(readingHistory, webdavConfig(), record);
    await readingHistory.deleteAnalysis(id);
    pending.delete(id);
  });
}

function enabled() {
  const prefs = preferences();
  return prefs.autoBackup && !!prefs.webdavUrl;
}

export async function autoBackupReading(id?: string) {
  if (!enabled() || id === "") return;
  if (id === undefined) sweep = true;
  else if (pending.size < 500) pending.add(id);
  else sweep = true;
  if (uploading || deleting) return;
  uploading = drainBackups();
  try {
    await uploading;
  } finally {
    uploading = undefined;
  }
}

async function migrateDrafts() {
  const key = "analysis-drafts-migrated-v1";
  if (await LocalStorage.getItem<boolean>(key)) return;
  await readingHistory.migrateDrafts((key) =>
    LocalStorage.getItem<string>(key),
  );
  await LocalStorage.setItem(key, true);
}
async function drainBackups() {
  try {
    while (!deleting && enabled() && (sweep || pending.size)) {
      const ids = sweep ? undefined : [...pending];
      sweep = false;
      pending.clear();
      if (!ids) await migrateDrafts().catch(() => {});
      const result = await backupReadings(readingHistory, webdavConfig(), ids);
      if (result.failed && !notified) {
        notified = true;
        await showToast({
          style: Toast.Style.Failure,
          title: "Analysis Backup Incomplete",
          message:
            "Some changes could not be backed up. Local data was kept. Check WebDAV and remote conflicts.",
        });
      }
      if (!ids && !result.failed) notified = false;
    }
  } finally {
    if (!deleting) {
      pending.clear();
      sweep = false;
    }
  }
}

export function removeCollectionText(id: string, revision: string) {
  return duringDeletion(async () => {
    if ((await readingHistory.library.read(id))?.revision !== revision)
      throw Error("Text changed. Please reopen.");
    if (preferences().webdavUrl)
      await deleteTextBackup(readingHistory, webdavConfig(), id);
    await readingHistory.library.remove(id, revision, textFile(id));
  });
}
