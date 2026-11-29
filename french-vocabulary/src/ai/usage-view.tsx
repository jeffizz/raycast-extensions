import { Action, ActionPanel, Detail } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { readUsage } from "./usage";
import { usageMarkdown } from "./usage-markdown";

export function AIUsage() {
  const { data, isLoading, revalidate } = usePromise(async () => ({
    all: await readUsage(),
    quiz: await readUsage(true),
  }));
  return (
    <Detail
      isLoading={isLoading}
      navigationTitle="AI Token Usage"
      markdown={
        usageMarkdown(data?.all ?? {}) +
        "\n\n---\n\n## Multiple Choice · Included in Overall Usage\n\n" +
        usageMarkdown(data?.quiz ?? {}).replace(/^# [^\n]+\n+/, "")
      }
      actions={
        <ActionPanel>
          <Action title="Refresh" onAction={revalidate} />
        </ActionPanel>
      }
    />
  );
}
