import { environment } from "@raycast/api";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { sql, sqlite } from "../core/sqlite";
import { normalizeUsage } from "./usage-normalization";
import type { Task } from "./core";

export type UsageTotals = {
  input: number;
  output: number;
  unknown: number;
  calls: number;
};
export type UsageLedger = Record<string, Record<string, UsageTotals>>;
export type UsageCategory =
  "basic" | "word-chat" | "multiple-choice" | "analysis" | "grammar";
export type UsageRow = UsageTotals & {
  category: UsageCategory;
  provider: string;
  model: string;
};
export type UsageSnapshot = { startedAt: string; rows: UsageRow[] };

const path = join(environment.supportPath, "ai-token-usage.sqlite");
let ready: Promise<void> | undefined;

function init() {
  return (ready ??= (async () => {
    await mkdir(environment.supportPath, { recursive: true, mode: 0o700 });
    await sqlite(
      path,
      `BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS usage_period(id INTEGER PRIMARY KEY CHECK(id=1), started_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage_totals(
        category TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
        input INTEGER NOT NULL, output INTEGER NOT NULL, unknown INTEGER NOT NULL, calls INTEGER NOT NULL,
        PRIMARY KEY(category, provider, model)
      );
      INSERT OR IGNORE INTO usage_period VALUES(1,${sql(new Date().toISOString())});
      COMMIT;`,
    );
    await chmod(path, 0o600);
  })().catch((error) => {
    ready = undefined;
    throw error;
  }));
}

export async function readUsage(): Promise<UsageSnapshot> {
  await init();
  const raw = await sqlite(
    path,
    `SELECT started_at AS startedAt,
      (SELECT json_group_array(json_object(
        'category',category,'provider',provider,'model',model,
        'input',input,'output',output,'unknown',unknown,'calls',calls
      )) FROM usage_totals) AS rows FROM usage_period WHERE id=1;`,
    true,
    "json",
    { maxBytes: 2_000_000 },
  );
  const [snapshot] = JSON.parse(raw) as { startedAt: string; rows: string }[];
  return {
    startedAt: snapshot.startedAt,
    rows: JSON.parse(snapshot.rows) as UsageRow[],
  };
}

export async function resetUsage() {
  await init();
  await sqlite(
    path,
    `BEGIN IMMEDIATE;
    DELETE FROM usage_totals;
    UPDATE usage_period SET started_at=${sql(new Date().toISOString())} WHERE id=1;
    COMMIT;`,
  );
}

export async function recordUsage(
  provider: string,
  model: string,
  raw: Record<string, unknown> = {},
  task: Task,
) {
  const category: UsageCategory =
    task === "chat"
      ? "word-chat"
      : task === "multiple-choice"
        ? task
        : task === "reading" ||
            task === "reading-chat" ||
            task === "collection-text" ||
            task === "collection-image" ||
            task === "collocation-example"
          ? "analysis"
          : task === "reading-grammar" ||
              task === "library-grammar" ||
              task === "topic-grammar" ||
              task === "image-grammar" ||
              task === "grammar-placement" ||
              task === "grammar-taxonomy" ||
              task === "grammar-revision"
            ? "grammar"
            : "basic";
  const usage = normalizeUsage(raw);
  await init();
  await sqlite(
    path,
    `INSERT INTO usage_totals VALUES(
    ${sql(category)},${sql(provider)},${sql(model)},${usage.input ?? 0},${usage.output ?? 0},
    ${Number(usage.input === undefined || usage.output === undefined)},1
  ) ON CONFLICT(category,provider,model) DO UPDATE SET
    input=input+excluded.input, output=output+excluded.output,
    unknown=unknown+excluded.unknown, calls=calls+1;`,
  );
}
