import { environment } from "@raycast/api";
import { preferences, webdavConfig } from "../runtime";
import { backupReadings } from "./reading-backup";
import { ReadingHistory } from "./reading-history";

export const readingHistory = new ReadingHistory(environment.supportPath);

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
