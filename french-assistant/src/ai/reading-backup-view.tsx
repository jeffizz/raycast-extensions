import { renderText } from "./collection-text";
import { listRemoteTexts, readRemoteText } from "./reading-backup";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkCollectionDimensions } from "./reading-image-import";
import { cleanupSavedImages } from "./reading-runtime";
import {
  Action,
  ActionPanel,
  Detail,
  Icon,
  List,
  Alert,
  confirmAlert,
  showToast,
  Toast,
} from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RemoteFile } from "../core/backup";
import { md } from "../core/presentation";
import { report, webdavConfig } from "../runtime";
import {
  ANALYSIS_BACKUP_PAGE_SIZE,
  listRemoteReadings,
  listRemoteImages,
  remoteImage,
  backupSize,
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
        `Saved: ${new Date(data.record.at).toLocaleString()} · ${data.turns.length} chat turns · ${data.record.grammarDrafts?.length ?? 0} grammar drafts`,
        file.modified
          ? `Remote update: ${new Date(file.modified).toLocaleString()}`
          : "",
        file.size === undefined ? "" : `File size: ${backupSize(file.size)}`,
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

function RemoteImage({ file }: { file: RemoteFile }) {
  const [revision, retry] = useState(0);
  const [markdown, setMarkdown] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const job = new AbortController();
    let directory: string | undefined;
    async function load() {
      setFailed(false);
      const bytes = await remoteImage(webdavConfig(), file.name, job.signal);
      job.signal.throwIfAborted();
      directory = await mkdtemp(join(tmpdir(), "analysis-preview-"));
      const path = join(directory, file.name);
      await writeFile(path, bytes, { mode: 0o600 });
      await checkCollectionDimensions(path, job.signal);
      job.signal.throwIfAborted();
      setMarkdown(
        [
          `![Collection image](<${pathToFileURL(path).href}>)`,
          backupSize(bytes.length),
          file.modified
            ? `Updated ${new Date(file.modified).toLocaleString()}`
            : "",
          file.name,
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
    }
    const done = load().catch(() => {
      if (!job.signal.aborted) setFailed(true);
    });
    return () => {
      job.abort();
      void done
        .then(() =>
          directory
            ? rm(directory, { recursive: true, force: true })
            : undefined,
        )
        .catch(() => {});
    };
  }, [file.name, file.modified, revision]);
  return (
    <Detail
      navigationTitle="Remote Collection Image"
      isLoading={!markdown && !failed}
      markdown={
        failed ? "Could not load or verify this image." : (markdown ?? "")
      }
      actions={
        failed ? (
          <ActionPanel>
            <Action title="Retry" onAction={() => retry((n) => n + 1)} />
          </ActionPanel>
        ) : undefined
      }
    />
  );
}

const windowSize = 5 * ANALYSIS_BACKUP_PAGE_SIZE;
type Row = Awaited<ReturnType<typeof remoteAnalysisTitles>>[number];

function AnalysisBackupList({
  refresh,
  images,
  toggle,
}: {
  refresh: () => void;
  images: boolean;
  toggle: () => void;
}) {
  const abortable = useRef<AbortController>(null);
  const {
    data: files,
    error,
    isLoading,
  } = usePromise(
    () =>
      (images ? listRemoteImages : listRemoteReadings)(
        webdavConfig(),
        abortable.current?.signal,
      ),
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
        const batch = images
          ? files
              .slice(offset, offset + ANALYSIS_BACKUP_PAGE_SIZE)
              .map(({ name }) => ({
                name,
                title: name.endsWith(".webp")
                  ? "WebP"
                  : name.endsWith(".png")
                    ? "PNG"
                    : "JPEG",
              }))
          : await remoteAnalysisTitles(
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
    [files, images],
  );
  useEffect(() => {
    void load(0);
  }, [load]);
  async function cleanup() {
    const toast = await showToast({
      style: Toast.Style.Animated,
      title: "Checking WebDAV Image References",
    });
    try {
      const count = await cleanupSavedImages(async (count, size) => {
        await toast.hide();
        return confirmAlert({
          title: "Delete Unreferenced Images?",
          message: `Permanently delete ${count} unreferenced WebDAV image(s) (${backupSize(size)})? Local files will be kept. Avoid uploading images from another device during cleanup.`,
          primaryAction: {
            title: "Delete Images",
            style: Alert.ActionStyle.Destructive,
          },
        });
      });
      if (count !== undefined)
        await showToast({
          style: Toast.Style.Success,
          title: count
            ? `Deleted ${count} WebDAV image(s)`
            : "No Unreferenced Images",
        });
    } catch (error) {
      await report(error);
    } finally {
      await toast.hide();
      refresh();
    }
  }
  const total = files?.length ?? 0;
  const end = result.start + result.rows.length;
  const actions = (
    <ActionPanel.Section>
      <Action
        title={
          images ? "Browse Analysis Backups" : "Browse Collection Image Backups"
        }
        icon={images ? Icon.Document : Icon.Image}
        onAction={toggle}
      />
      <Action.Push
        title="Browse Collection Text Backups"
        target={<TextBackups />}
      />
      {result.start > 0 && (
        <Action
          title="Show Newer Backups"
          icon={Icon.ArrowUp}
          onAction={() => load(Math.max(0, result.start - windowSize))}
        />
      )}
      <Action
        title="Refresh Remote Backups"
        icon={Icon.ArrowClockwise}
        onAction={refresh}
      />
      {images && (
        <Action
          title="Delete Unreferenced Images"
          icon={Icon.Trash}
          style={Action.Style.Destructive}
          onAction={cleanup}
        />
      )}
    </ActionPanel.Section>
  );
  return (
    <List
      navigationTitle={`Remote ${images ? "Collection Images" : "Analysis Backups"} · ${total}`}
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
            ? "Could Not List Backups"
            : total
              ? "Load Backups"
              : images
                ? "No Remote Collection Images"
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
            title={
              images
                ? `${title} · ${name.slice(0, 12)}`
                : (title ?? "Could Not Read Analysis Backup")
            }
            icon={images ? Icon.Image : Icon.Document}
            accessories={[
              ...(file.modified && Number.isFinite(Date.parse(file.modified))
                ? [{ date: new Date(file.modified), tooltip: "Last Modified" }]
                : []),
              { text: backupSize(file.size), tooltip: name },
            ]}
            actions={
              <ActionPanel>
                <Action.Push
                  title={
                    images
                      ? "Preview Collection Image"
                      : "Preview Analysis Backup"
                  }
                  target={
                    images ? (
                      <RemoteImage file={file} />
                    ) : (
                      <RemoteReading file={file} />
                    )
                  }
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
  const [images, setImages] = useState(false);
  const [revision, setRevision] = useState(0);
  return (
    <AnalysisBackupList
      key={String(images) + revision}
      images={images}
      toggle={() => setImages((value) => !value)}
      refresh={() => setRevision((value) => value + 1)}
    />
  );
}

function TextBackups() {
  const [page, setPage] = useState(0);
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading, revalidate } = usePromise(
    () => listRemoteTexts(webdavConfig(), abortable.current?.signal),
    [],
    { abortable },
  );
  const actions = (
    <>
      <Action
        title="Refresh Remote Backups"
        onAction={() => {
          setPage(0);
          void revalidate();
        }}
      />
      {page > 0 && (
        <Action title="Previous Page" onAction={() => setPage(page - 1)} />
      )}
      {(data?.length ?? 0) > (page + 1) * 20 && (
        <Action title="Next Page" onAction={() => setPage(page + 1)} />
      )}
    </>
  );
  return (
    <List navigationTitle="Collection Text Backups" isLoading={isLoading}>
      <List.EmptyView
        title={error ? "Could Not List Backups" : "No Text Backups"}
        actions={<ActionPanel>{actions}</ActionPanel>}
      />
      {data?.slice(page * 20, page * 20 + 20).map((file) => (
        <List.Item
          key={file.name}
          title={file.title}
          accessories={[{ text: backupSize(file.size) }]}
          actions={
            <ActionPanel>
              <Action.Push
                title="Preview Text"
                target={<RemoteText file={file} />}
              />
              {actions}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
function RemoteText({ file }: { file: RemoteFile }) {
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading } = usePromise(
    (name: string) =>
      readRemoteText(webdavConfig(), name, abortable.current?.signal),
    [file.name],
    { abortable },
  );
  return (
    <Detail
      navigationTitle="Collection Text Backup"
      isLoading={isLoading}
      markdown={
        data
          ? renderText(data.document).markdown
          : error
            ? "Could not verify text backup."
            : ""
      }
    />
  );
}
