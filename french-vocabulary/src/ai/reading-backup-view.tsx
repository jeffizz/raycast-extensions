import { Action, ActionPanel, Detail, Icon, List } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useState } from "react";
import { md } from "../core/presentation";
import { webdavConfig } from "../runtime";
import { listRemoteReadings, readRemoteReading } from "./reading-backup";

function RemoteReading({ name }: { name: string }) {
  const { data, error, isLoading, revalidate } = usePromise(
    (file: string) => readRemoteReading(webdavConfig(), file),
    [name],
  );
  const content = data
    ? [
        md(data.record.text),
        md(data.record.analysis.translation),
        `Saved: ${new Date(data.record.at).toLocaleString()} · ${data.turns.length} chat turns`,
      ].join("\n\n")
    : error
      ? "Could not read this backup."
      : "";
  return (
    <Detail
      navigationTitle="Remote Analysis Backup"
      markdown={content}
      isLoading={isLoading}
      actions={
        error ? (
          <ActionPanel>
            <Action title="Retry" onAction={() => revalidate()} />
          </ActionPanel>
        ) : undefined
      }
    />
  );
}

const pageSize = 40;
export function RemoteReadingBackups() {
  const { data, error, isLoading, revalidate } = usePromise(() =>
    listRemoteReadings(webdavConfig()),
  );
  const [page, setPage] = useState(0);
  const total = data?.length ?? 0;
  const current = Math.min(page, Math.max(0, Math.ceil(total / pageSize) - 1));
  const actions = (
    <ActionPanel.Section>
      {current > 0 && (
        <Action
          title="Previous Page"
          icon={Icon.ArrowLeft}
          onAction={() => setPage(current - 1)}
        />
      )}
      {(current + 1) * pageSize < total && (
        <Action
          title="Next Page"
          icon={Icon.ArrowRight}
          onAction={() => setPage(current + 1)}
        />
      )}
      <Action
        title="Refresh Remote Backups"
        icon={Icon.ArrowClockwise}
        onAction={() => revalidate()}
      />
    </ActionPanel.Section>
  );
  return (
    <List
      navigationTitle={`Remote Analysis Backups · ${total}`}
      isLoading={isLoading}
      filtering={false}
      actions={<ActionPanel>{actions}</ActionPanel>}
    >
      <List.EmptyView
        title={
          error
            ? "Could Not List Analysis Backups"
            : "No Remote Analysis Backups"
        }
        actions={<ActionPanel>{actions}</ActionPanel>}
      />
      {data?.slice(current * pageSize, (current + 1) * pageSize).map((file) => (
        <List.Item
          key={file.name}
          title={
            file.modified
              ? new Date(file.modified).toLocaleString()
              : "Analysis Backup"
          }
          subtitle={file.name.slice(0, 12)}
          accessories={
            file.size === undefined
              ? undefined
              : [{ text: `${(file.size / 1024).toFixed(1)} KB` }]
          }
          actions={
            <ActionPanel>
              <Action.Push
                title="Preview Analysis Backup"
                target={<RemoteReading name={file.name} />}
              />
              {actions}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
