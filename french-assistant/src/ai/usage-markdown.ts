import type {
  UsageCategory,
  UsageLedger,
  UsageRow,
  UsageSnapshot,
  UsageTotals,
} from "./usage";

const cell = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "&#124;")
    .replace(/[\r\n]+/g, " ")
    .replace(/[*_`\\[\]]/g, (c) => "&#" + c.charCodeAt(0) + ";");
const number = (value: number) => value.toLocaleString("en-CA");
const row = (name: string, totals: UsageTotals) =>
  "| " +
  cell(name) +
  " | " +
  [totals.input, totals.output, totals.calls, totals.unknown]
    .map(number)
    .join(" | ") +
  " |";
const header =
  "| Model | Input Tokens | Output Tokens | Calls | Unknown Usage |\n| --- | ---: | ---: | ---: | ---: |";

function channelMarkdown(ledger: UsageLedger): string {
  const sections = Object.entries(ledger).map(([provider, models]) => {
    const total = Object.values(models).reduce(
      (a, b) => ({
        input: a.input + b.input,
        output: a.output + b.output,
        calls: a.calls + b.calls,
        unknown: a.unknown + b.unknown,
      }),
      { input: 0, output: 0, calls: 0, unknown: 0 },
    );
    return (
      "## " +
      cell(provider) +
      "\n\n" +
      header +
      "\n" +
      row("Provider Total", total) +
      "\n" +
      Object.entries(models)
        .map(([model, usage]) => row(model, usage))
        .join("\n")
    );
  });
  return sections.length ? sections.join("\n\n") : "No usage recorded.";
}

const note =
  "Local cache hits are excluded. Unknown Usage counts calls with missing token information; totals include only reported tokens. These statistics are not a bill or subscription balance.";

export function usageMarkdown(ledger: UsageLedger): string {
  return "# AI Token Usage\n\n" + channelMarkdown(ledger) + "\n\n" + note;
}

const categories = [
  ["basic", "Basic"],
  ["word-chat", "Word Chat"],
  ["multiple-choice", "Multiple Choice"],
  ["analysis", "Analysis"],
  ["grammar", "Grammar"],
  ["catalog", "Model Research"],
] as const;

const empty = (): UsageTotals => ({
  input: 0,
  output: 0,
  calls: 0,
  unknown: 0,
});
function add(target: UsageTotals, source: UsageTotals) {
  for (const key of ["input", "output", "calls", "unknown"] as const)
    target[key] += source[key];
  return target;
}

function group(rows: UsageRow[]) {
  const ledger: UsageLedger = Object.create(null);
  for (const { provider, model, ...totals } of rows) {
    const models = (ledger[provider] ??= Object.create(null));
    add((models[model] ??= empty()), totals);
  }
  return ledger;
}

export function usageDays(start: Date, today: Date) {
  const localDay = (date: Date) =>
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.max(1, 1 + (localDay(today) - localDay(start)) / 86_400_000);
}

export function usageReport(snapshot: UsageSnapshot, today = new Date()) {
  const { rows } = snapshot;
  const total = rows.reduce(add, empty());
  const byCategory = new Map<UsageCategory, UsageRow[]>();
  for (const [category] of categories)
    byCategory.set(
      category,
      rows.filter((row) => row.category === category),
    );
  const share = (count: number, sum: number) =>
    sum
      ? (count / sum).toLocaleString("en-CA", {
          style: "percent",
          maximumFractionDigits: 2,
        })
      : "—";
  const summary = (name: string, totals: UsageTotals) =>
    "| " +
    [
      name,
      ...(["calls", "input", "output"] as const).flatMap((key) => [
        number(totals[key]),
        share(totals[key], total[key]),
      ]),
      number(totals.unknown),
    ].join(" | ") +
    " |";
  const start = new Date(snapshot.startedAt);
  const date = start.toLocaleDateString("en-CA", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  const days = usageDays(start, today);
  return [
    "# AI Token Usage",
    `**Tracking Since:** ${date} · **${number(days)} ${days === 1 ? "day" : "days"}** (including today)`,
    [
      "| Category | Calls | Call Share | Input Tokens | Input Share | Output Tokens | Output Share | Unknown Usage |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      summary("Overall", total),
      ...categories.map(([id, label]) =>
        summary(label, byCategory.get(id)!.reduce(add, empty())),
      ),
    ].join("\n"),
    note,
    ...([["overall", "Overall"], ...categories] as const)
      .filter(([id]) => id !== "basic")
      .map(
        ([id, label]) =>
          "## " +
          label +
          "\n\n" +
          channelMarkdown(
            group(id === "overall" ? rows : (byCategory.get(id) ?? [])),
          ).replace(/^## /gm, "### "),
      ),
  ].join("\n\n");
}
