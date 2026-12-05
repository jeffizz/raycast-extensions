import { Action, ActionPanel, Alert, Detail, confirmAlert } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { report } from "../runtime";
import { readUsage, resetUsage } from "./usage";
import { usageReport } from "./usage-markdown";

export function AIUsage() {
  const { data, error, isLoading, revalidate } = usePromise(readUsage);
  return (
    <Detail
      isLoading={isLoading}
      navigationTitle="AI Token Usage"
      markdown={
        data ? usageReport(data) : error ? "Could Not Load AI Token Usage." : ""
      }
      actions={
        <ActionPanel>
          <Action title="Refresh" onAction={revalidate} />
          <Action
            title="Reset Usage Statistics"
            style={Action.Style.Destructive}
            onAction={async () => {
              if (
                !(await confirmAlert({
                  title: "Reset Usage Statistics?",
                  message:
                    "Clear all current token and call counts and start a new tracking period. Vocabulary, chats, and analysis history are not affected.",
                  primaryAction: {
                    title: "Reset Statistics",
                    style: Alert.ActionStyle.Destructive,
                  },
                }))
              )
                return;
              try {
                await resetUsage();
                await revalidate();
              } catch (cause) {
                await report(cause);
              }
            }}
          />
        </ActionPanel>
      }
    />
  );
}
