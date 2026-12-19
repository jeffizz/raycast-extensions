import { Action, ActionPanel, Detail, environment } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { join } from "node:path";
import { cacheStats, cachePolicy } from "./cache-access";
const names = {
  senses: "Senses",
  examples: "Examples",
  mnemonic: "Mnemonic",
  collocations: "Expressions",
  family: "Word Family",
  comparison: "Comparison",
};
async function summary() {
  const rows = [
    "# AI Generation Cache",
    "| Tool | Files / Limit | Active | Disk |",
    "| --- | --- | --- | --- |",
  ];
  let total = 0;
  for (const [key, label] of Object.entries(names)) {
    const policy = cachePolicy(key);
    const stats = await cacheStats(
      join(environment.supportPath, policy.dir),
      policy.days,
    );
    total += stats.bytes;
    rows.push(
      "| " +
        label +
        " | " +
        stats.count +
        " / " +
        policy.limit +
        " | " +
        stats.active +
        " | " +
        Math.ceil(stats.bytes / 1024) +
        " KB |",
    );
  }
  return (
    rows.join("\n") +
    "\n\n**Total** · " +
    (total / 1048576).toFixed(2) +
    " MB\n\nActive files were accessed within 90 days (7 for comparisons). Counts include older prompt versions. Files are pruned on writes. Saved vocabulary is independent."
  );
}
export function CacheStatistics() {
  const { data, error, isLoading, revalidate } = usePromise(summary);
  return (
    <Detail
      navigationTitle="AI Generation Cache"
      markdown={
        error
          ? "Unable to read cache statistics."
          : (data ?? "Reading file sizes…")
      }
      isLoading={isLoading}
      actions={
        <ActionPanel>
          <Action title="Refresh Statistics" onAction={revalidate} />
        </ActionPanel>
      }
    />
  );
}
