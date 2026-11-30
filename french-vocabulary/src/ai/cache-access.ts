import { open } from "node:fs/promises";

export async function readRecentCache<T>(
  path: string,
  maxIdleMs: number,
  touch = true,
): Promise<T | undefined> {
  try {
    const file = await open(path, "r");
    try {
      const { mtimeMs } = await file.stat();
      if (Date.now() - mtimeMs >= maxIdleMs) return;
      const entry = JSON.parse(await file.readFile("utf8")) as T;
      if (touch) {
        const now = new Date();
        // A failed timestamp refresh must not turn a cache hit into an AI request.
        await file.utimes(now, now).catch(() => {});
      }
      return entry;
    } finally {
      await file.close();
    }
  } catch {
    // Missing, unreadable and invalid files are cache misses.
  }
}
