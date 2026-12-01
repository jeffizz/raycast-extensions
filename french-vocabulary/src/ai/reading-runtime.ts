import { environment } from "@raycast/api";
import { preferences, webdavConfig } from "../runtime";
import { backupReadings } from "./reading-backup";
import { ReadingHistory } from "./reading-history";

export const readingHistory = new ReadingHistory(environment.supportPath);

const pending = new Set<string>();
let uploading = false;

export async function autoBackupReading(id: string) {
  if (!id || !preferences().autoBackup || !preferences().webdavUrl) return;
  if (pending.size < 500) pending.add(id);
  if (uploading) return;
  uploading = true;
  try {
    for (const next of pending) {
      pending.delete(next);
      if (preferences().autoBackup && preferences().webdavUrl)
        await backupReadings(readingHistory, webdavConfig(), [next]);
    }
  } finally {
    uploading = false;
    pending.clear();
  }
}
