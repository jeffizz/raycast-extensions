import { taskScopes, type Target } from "./model-scopes";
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
  | "catalog"
  | "basic"
  | "word-chat"
  | "multiple-choice"
  | "analysis"
  | "grammar";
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
      CREATE TABLE IF NOT EXISTS successful_models(
        day INTEGER, scope TEXT, provider TEXT, model TEXT, calls INTEGER, last_used INTEGER,
        PRIMARY KEY(day,scope,provider,model));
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
    DELETE FROM successful_models;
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
      : task === "multiple-choice" || task === "catalog"
        ? task
        : task === "reading" ||
            task === "reading-chat" ||
            task === "collection-text" ||
            task === "collection-image"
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

export async function rememberSuccess(
  task: Task,
  provider: string,
  model: string,
) {
  if (task === "catalog") return;
  await init();
  const now = Date.now(),
    day = Math.floor(now / 86400000);
  await sqlite(
    path,
    `BEGIN IMMEDIATE;
 DELETE FROM successful_models WHERE day<=${day - 30};
 INSERT INTO successful_models VALUES(${day},${sql(taskScopes[task])},${sql(provider)},${sql(model)},1,${now})
 ON CONFLICT(day,scope,provider,model) DO UPDATE SET calls=calls+1,last_used=excluded.last_used;
 COMMIT;`,
  );
}
export async function recentModels(
  target: Target,
  provider: string,
): Promise<string[]> {
  await init();
  const raw = await sqlite(
    path,
    `SELECT model FROM successful_models WHERE provider=${sql(provider)} AND day>${Math.floor(Date.now() / 86400000) - 30}
 ${target === "global" ? "" : "AND scope=" + sql(target)} GROUP BY model ORDER BY sum(calls) DESC,max(last_used) DESC LIMIT 12`,
    true,
    "json",
  );
  return (JSON.parse(raw || "[]") as { model: string }[]).map(
    (row) => row.model,
  );
}
