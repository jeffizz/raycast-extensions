import { LocalStorage } from "@raycast/api";
import { normalizeUsage } from "./usage-normalization";

export type UsageTotals = {
  input: number;
  output: number;
  unknown: number;
  calls: number;
};
export type UsageLedger = Record<string, Record<string, UsageTotals>>;
const key = "ai-token-usage-v1";
const quizKey = "ai-multiple-choice-token-usage-v1";
let pending: Promise<unknown> = Promise.resolve();

export async function readUsage(multipleChoice = false): Promise<UsageLedger> {
  return JSON.parse(
    (await LocalStorage.getItem<string>(multipleChoice ? quizKey : key)) ??
      "{}",
  );
}

export function recordUsage(
  provider: string,
  model: string,
  raw: Record<string, unknown> = {},
  multipleChoice = false,
) {
  const operation = pending
    .catch(() => {})
    .then(async () => {
      const usage = normalizeUsage(raw);
      for (const separate of multipleChoice ? [false, true] : [false]) {
        const ledger = await readUsage(separate);
        const group = (ledger[provider] ??= {});
        const total = (group[model] ??= {
          input: 0,
          output: 0,
          unknown: 0,
          calls: 0,
        });
        total.input += usage.input ?? 0;
        total.output += usage.output ?? 0;
        total.calls++;
        if (usage.input === undefined || usage.output === undefined)
          total.unknown++;
        await LocalStorage.setItem(
          separate ? quizKey : key,
          JSON.stringify(ledger),
        );
      }
    });
  pending = operation;
  return operation;
}
