import { Action, ActionPanel, Detail, Icon, List } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RemoteFile } from "../core/backup";
import { md } from "../core/presentation";
import { report, webdavConfig } from "../runtime";
import {
  ANALYSIS_BACKUP_PAGE_SIZE,
  listRemoteReadings,
  readRemoteReading,
  remoteAnalysisTitles,
} from "./reading-backup";

function RemoteReading({ file }: { file: RemoteFile }) {
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading, revalidate } = usePromise(
    (name: string) =>
      readRemoteReading(webdavConfig(), name, abortable.current?.signal),
    [file.name],
    { abortable },
  );
  const content = data
    ? [
        md(data.record.text),
        md(data.record.analysis.translation),
        `Saved: ${new Date(data.record.at).toLocaleString()} · ${data.turns.length} chat turns`,
        file.modified
          ? `Remote update: ${new Date(file.modified).toLocaleString()}`
          : "",
        file.size === undefined
          ? ""
          : `File size: ${(file.size / 1024).toFixed(1)} KB`,
        `File: \`${file.name}\``,
      ]
        .filter(Boolean)
        .join("\n\n")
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

const windowSize = 5 * ANALYSIS_BACKUP_PAGE_SIZE;
type Row = Awaited<ReturnType<typeof remoteAnalysisTitles>>[number];

function AnalysisBackupList({ refresh }: { refresh: () => void }) {
  const abortable = useRef<AbortController>(null);
  const {
    data: files,
    error,
    isLoading,
  } = usePromise(
    () => listRemoteReadings(webdavConfig(), abortable.current?.signal),
    [],
    { abortable },
  );
  const [result, setResult] = useState<{ start: number; rows: Row[] }>({
    start: 0,
    rows: [],
  });
  const [loadingPage, setLoadingPage] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const load = useCallback(
    async (offset: number) => {
      if (!files || offset >= files.length || request.current) return;
      const controller = new AbortController();
      request.current = controller;
      setLoadingPage(true);
      try {
        const batch = await remoteAnalysisTitles(
          webdavConfig(),
          files,
          offset,
          controller.signal,
        );
        controller.signal.throwIfAborted();
        setResult((previous) => {
          const append =
            previous.rows.length < windowSize &&
            previous.start + previous.rows.length === offset;
          return append
            ? { start: previous.start, rows: [...previous.rows, ...batch] }
            : { start: offset, rows: batch };
        });
      } catch (error) {
        if (!controller.signal.aborted) await report(error);
      } finally {
        request.current = undefined;
        if (!controller.signal.aborted) setLoadingPage(false);
      }
    },
    [files],
  );
  useEffect(() => {
    void load(0);
  }, [load]);
  const total = files?.length ?? 0;
  const end = result.start + result.rows.length;
  const actions = (
    <ActionPanel.Section>
      {result.start > 0 && (
        <Action
          title="Show Newer Analysis Backups"
          icon={Icon.ArrowUp}
          onAction={() => load(Math.max(0, result.start - windowSize))}
        />
      )}
      <Action
        title="Refresh Remote Backups"
        icon={Icon.ArrowClockwise}
        onAction={refresh}
      />
    </ActionPanel.Section>
  );
  return (
    <List
      navigationTitle={`Remote Analysis Backups · ${total}`}
      isLoading={isLoading || loadingPage}
      filtering={false}
      pagination={{
        pageSize: ANALYSIS_BACKUP_PAGE_SIZE,
        hasMore: end < total,
        onLoadMore: () => void load(end),
      }}
      actions={<ActionPanel>{actions}</ActionPanel>}
    >
      <List.EmptyView
        title={
          error
            ? "Could Not List Analysis Backups"
            : total
              ? "Load Analysis Backups"
              : "No Remote Analysis Backups"
        }
        actions={<ActionPanel>{actions}</ActionPanel>}
      />
      {result.rows.map(({ name, title }, index) => {
        const file = files?.[result.start + index];
        if (!file) return null;
        return (
          <List.Item
            key={name}
            id={name}
            title={title ?? "Could Not Read Analysis Backup"}
            actions={
              <ActionPanel>
                <Action.Push
                  title="Preview Analysis Backup"
                  target={<RemoteReading file={file} />}
                />
                {actions}
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}

export function RemoteReadingBackups() {
  const [revision, setRevision] = useState(0);
  return (
    <AnalysisBackupList
      key={revision}
      refresh={() => setRevision((value) => value + 1)}
    />
  );
}
