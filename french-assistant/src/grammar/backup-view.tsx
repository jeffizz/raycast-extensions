import {
  Action,
  ActionPanel,
  confirmAlert,
  List,
  showToast,
  Toast,
} from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useRef, useState } from "react";
import { report, webdavConfig } from "../runtime";
import {
  backupGrammarNow,
  listGrammarBackups,
  restoreGrammarBackup,
} from "./backup";

const pageSize = 20;
export function RemoteGrammarBackups() {
  const [page, setPage] = useState(0);
  const busy = useRef(false);
  const abortable = useRef<AbortController | undefined>(undefined);
  const { data, error, isLoading, revalidate } = usePromise(
    () => listGrammarBackups(webdavConfig(), abortable.current?.signal),
    [],
    { abortable },
  );
  async function run(restore: boolean) {
    if (busy.current) return;
    busy.current = true;
    try {
      if (
        restore &&
        !(await confirmAlert({
          title: "Restore Grammar Library?",
          message:
            "Download and verify the latest grammar backup and its source images. Restore only into an empty local grammar library.",
          primaryAction: { title: "Restore Grammar Library" },
        }))
      )
        return;
      const toast = await showToast({
        style: Toast.Style.Animated,
        title: restore
          ? "Restoring Grammar Library"
          : "Backing Up Grammar Library",
      });
      try {
        const result = restore
          ? await restoreGrammarBackup(webdavConfig())
          : await backupGrammarNow();
        toast.style = Toast.Style.Success;
        toast.title = restore
          ? "Grammar Library Restored"
          : result
            ? "Grammar Backup Published"
            : "No Grammar Backup Changes";
        if (restore) toast.message = `Restored ${result} source images.`;
        setPage(0);
        await revalidate();
      } catch (error) {
        toast.style = Toast.Style.Failure;
        toast.title = "Grammar Backup Operation Failed";
        toast.message = error instanceof Error ? error.message : String(error);
      }
    } catch (error) {
      await report(error);
    } finally {
      busy.current = false;
    }
  }
  const files = data ?? [];
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(files.length / pageSize) - 1),
  );
  const actions = (
    <ActionPanel>
      <Action
        title="Refresh Remote Backups"
        onAction={() => {
          setPage(0);
          void revalidate();
        }}
      />
      <Action title="Backup Grammar Library Now" onAction={() => run(false)} />
      {files.some((file) => file.name === "latest.json") && (
        <Action title="Restore Grammar Library" onAction={() => run(true)} />
      )}
      {current > 0 && (
        <Action title="Previous Page" onAction={() => setPage(current - 1)} />
      )}
      {(current + 1) * pageSize < files.length && (
        <Action title="Next Page" onAction={() => setPage(current + 1)} />
      )}
    </ActionPanel>
  );
  return (
    <List
      navigationTitle={`Remote Grammar Backups · ${files.length}`}
      isLoading={isLoading}
      actions={actions}
    >
      <List.EmptyView
        title={
          error ? "Could Not List Grammar Backups" : "No Remote Grammar Backups"
        }
        description={error?.message}
        actions={actions}
      />
      <List.Section title={`Page ${current + 1}`}>
        {files
          .slice(current * pageSize, (current + 1) * pageSize)
          .map((file) => (
            <List.Item
              key={file.name}
              title={
                file.name === "latest.json"
                  ? "Latest Backup Index"
                  : file.name.endsWith(".sqlite")
                    ? "Grammar Database Snapshot"
                    : "Source Image"
              }
              subtitle={file.name}
              accessories={[
                {
                  text:
                    file.size === undefined
                      ? "Size unavailable"
                      : file.size.toLocaleString("en-CA") + " bytes",
                },
              ]}
              actions={actions}
            />
          ))}
      </List.Section>
    </List>
  );
}
