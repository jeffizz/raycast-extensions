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
  cleanLegacyGrammarSnapshots,
  deleteGrammarBackupIndex,
  listGrammarBackups,
  restoreGrammarBackup,
} from "./backup";

const pageSize = 20;

function backupSize(bytes: number | undefined) {
  if (bytes === undefined) return "Size unavailable";
  const kb = bytes / 1000;
  const mb = kb > 1000;
  return (
    (mb ? kb / 1000 : kb).toLocaleString("en-CA", {
      maximumFractionDigits: 2,
    }) + (mb ? " MB" : " KB")
  );
}
export function RemoteGrammarBackups() {
  const [page, setPage] = useState(0);
  const [images, setImages] = useState(false);
  const busy = useRef(false);
  const abortable = useRef<AbortController | undefined>(undefined);
  const { data, error, isLoading, revalidate } = usePromise(
    () => listGrammarBackups(webdavConfig(), abortable.current?.signal),
    [],
    { abortable },
  );
  async function run(restore: boolean, snapshot?: string) {
    if (busy.current) return;
    busy.current = true;
    try {
      if (
        restore &&
        !(await confirmAlert({
          title: "Restore Grammar Library?",
          message: snapshot
            ? "Restore this full snapshot without subsequent increments into an empty grammar library."
            : "Download and verify the latest grammar backup and its source images. Restore only into an empty local grammar library.",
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
          ? await restoreGrammarBackup(webdavConfig(), snapshot)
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
  const files = (data ?? []).filter(
    (file) => (file.kind === "image") === images,
  );
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(files.length / pageSize) - 1),
  );
  const actions = (snapshot?: string) => (
    <ActionPanel>
      <Action
        title={images ? "Browse SQLite and Increments" : "Browse Source Images"}
        onAction={() => {
          setPage(0);
          setImages(!images);
        }}
      />
      {snapshot && (
        <Action
          title="Restore This Full Snapshot"
          onAction={() => run(true, snapshot)}
        />
      )}
      {data?.some((file) => file.kind === "unindexed") && (
        <Action
          title="Delete Unindexed SQLite Backups"
          style={Action.Style.Destructive}
          onAction={async () => {
            if (busy.current) return;
            busy.current = true;
            try {
              if (
                !(await confirmAlert({
                  title: "Delete Unindexed SQLite Backups?",
                  message:
                    "Delete verified unindexed grammar snapshots older than the active full backup. The current chain, retained snapshots, images, and local notes are not deleted.",
                  primaryAction: { title: "Delete Old Snapshots" },
                }))
              )
                return;
              const result = await cleanLegacyGrammarSnapshots(webdavConfig());
              await revalidate();
              await showToast({
                title: "Grammar Backup Cleanup Complete",
                message: `Deleted: ${result.removed}. Skipped: ${result.skipped}.`,
              });
            } catch (error) {
              await report(error);
            } finally {
              busy.current = false;
            }
          }}
        />
      )}
      <Action
        title="Refresh Remote Backups"
        onAction={() => {
          setPage(0);
          void revalidate();
        }}
      />
      <Action title="Backup Grammar Library Now" onAction={() => run(false)} />
      {data?.some((file) => file.name === "latest.json") && (
        <Action title="Restore Grammar Library" onAction={() => run(true)} />
      )}
      {data?.some((file) => file.name === "latest.json") && (
        <Action
          title="Delete Remote Grammar Backup Index"
          style={Action.Style.Destructive}
          onAction={async () => {
            if (busy.current) return;
            busy.current = true;
            try {
              if (
                !(await confirmAlert({
                  title: "Delete Remote Grammar Backup Index?",
                  message:
                    "Remove the latest restore point from WebDAV. Local notes and remote database and image files will stay. Automatic backup may publish a new restore point later.",
                  primaryAction: { title: "Delete Backup Index" },
                }))
              )
                return;
              await deleteGrammarBackupIndex(webdavConfig());
              await revalidate();
              await showToast({
                style: Toast.Style.Success,
                title: "Grammar Backup Index Deleted",
              });
            } catch (error) {
              await report(error);
            } finally {
              busy.current = false;
            }
          }}
        />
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
      navigationTitle={`${images ? "Grammar Source Images" : "Grammar SQLite and Increments"} · ${files.length}`}
      isLoading={isLoading}
      actions={actions()}
    >
      <List.EmptyView
        title={
          error ? "Could Not List Grammar Backups" : "No Remote Grammar Backups"
        }
        description={error?.message}
        actions={actions()}
      />
      <List.Section title={`Page ${current + 1}`}>
        {files
          .slice(current * pageSize, (current + 1) * pageSize)
          .map((file) => (
            <List.Item
              key={file.name}
              title={
                {
                  index: "Latest Backup Index",
                  baseline: "Active SQLite Baseline",
                  retained: "Retained SQLite Snapshot",
                  unindexed: "Unindexed SQLite Snapshot",
                  increment: "SQLite Increment",
                  image: "Source Image",
                }[file.kind] ?? file.name
              }
              subtitle={file.name}
              accessories={[
                {
                  text: backupSize(file.size),
                },
              ]}
              actions={actions(
                file.kind === "retained" ? file.name : undefined,
              )}
            />
          ))}
      </List.Section>
    </List>
  );
}
