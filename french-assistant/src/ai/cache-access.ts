import { createHash } from "node:crypto";
import { join } from "node:path";
import { open, stat, readdir } from "node:fs/promises";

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

export function cachePolicy(task: string) {
  return ["senses", "examples", "mnemonic", "collocations", "family"].includes(
    task,
  )
    ? { dir: "ai-" + task + "-cache", days: 90, limit: 400 }
    : { dir: "ai-cache", days: 7, limit: 30 };
}
export async function cacheStats(dir: string, days: number) {
  const now = Date.now();
  let count = 0,
    active = 0,
    bytes = 0;
  const names = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  for (let i = 0; i < names.length; i += 16) {
    await Promise.all(
      names.slice(i, i + 16).map(async (f) => {
        if (!/^[a-f0-9]{64}\.json$/.test(f)) return;
        const info = await stat(join(dir, f)).catch(() => undefined);
        if (!info?.isFile()) return;
        count++;
        bytes += info.size;
        if (now - info.mtimeMs < days * 86400000) active++;
      }),
    );
  }
  return { count, active, bytes };
}

// The examples instruction did not change when prompt-based keys were introduced.
// Reuse its prior key only for that exact prompt, including the old search flag.
export function generationKey(
  task: string,
  prompt: string,
  config: {
    connection?: string;
    cliPath?: string;
    provider: string;
    model: string;
  },
  input: string,
) {
  const digest = (s: string) => createHash("sha256").update(s).digest("hex");
  const previous =
    task === "examples" &&
    digest(prompt) ===
      "8acbd9acc82044b848e869811439c896804b3695c97c20ec50e211feca11b7f3";
  return digest(
    JSON.stringify([
      previous ? 12 : prompt,
      config.connection ?? "api",
      config.cliPath ?? "",
      config.provider,
      config.model,
      task,
      input,
      ...(previous ? [false] : []),
    ]),
  );
}
