import {
  Action,
  ActionPanel,
  Detail,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { generate, getConfig } from "./ai/client";
import { providers } from "./ai/core";
import { inspectReadingInput, READING_MAX_BYTES } from "./ai/reading-analysis";
import type { ReadingRecord } from "./ai/reading-history";
import {
  autoBackupReading,
  readingHistory as history,
} from "./ai/reading-runtime";
import { ReadingResults } from "./ai/reading-review";
import { report } from "./runtime";

const summary = (value: string) => value.trim().replace(/\s+/g, " ");

function OpenReading({ id }: { id: string }) {
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading, revalidate } = usePromise(
    (id: string) => history.read(id, abortable.current?.signal),
    [id],
    { abortable },
  );
  if (data) return <ReadingResults record={data} />;
  return (
    <Detail
      navigationTitle="French Reading Analysis"
      isLoading={isLoading}
      markdown={error ? "This reading could not be opened." : ""}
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

export default function AnalyzeFrenchText() {
  const { push } = useNavigation();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    void autoBackupReading().catch(() => {});
    return () => request.current?.abort();
  }, []);
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<"recent" | "oldest">("recent");
  const [page, setPage] = useState(0);
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading, revalidate } = usePromise(
    (query: string, order: "recent" | "oldest", page: number) =>
      history.page(query, order, page, abortable.current?.signal),
    [query, order, page],
    { abortable },
  );
  const current =
    data?.query === query && data.page === page && data.order === order
      ? data
      : undefined;
  const analyze = async (
    saveHistory: boolean,
    reuse = true,
    selectedId?: string,
  ) => {
    if (request.current || !query.trim()) return;
    const text = query.trim();
    const input = inspectReadingInput(text);
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      if (reuse && Buffer.byteLength(text, "utf8") <= READING_MAX_BYTES) {
        const existing = await history.findOriginal(text, controller.signal);
        controller.signal.throwIfAborted();
        const match = existing ?? selectedId;
        if (match) {
          push(<OpenReading id={match} />);
          return;
        }
      }
      if (!input.sentences) return await report(Error(input.error));
      const config = await getConfig();
      const provider =
        config.connection === "codex"
          ? "Codex CLI"
          : providers[config.provider];
      if (
        input.warning &&
        !(await confirmAlert({
          title: "Send Possible Personal Information?",
          message: `The preview may contain personal contact or account information. Review it before sending to ${provider}.`,
          primaryAction: { title: "Send Text" },
        }))
      )
        return;
      controller.signal.throwIfAborted();
      const result = await generate(
        config,
        "reading",
        JSON.stringify({ text, sentences: input.sentences }),
        controller.signal,
      );
      controller.signal.throwIfAborted();
      const analysis = result.items[0]?.reading;
      if (!analysis)
        throw Error("The AI did not return a valid reading analysis.");
      let record: ReadingRecord = {
        id: "",
        at: result.generatedAt ?? new Date().toISOString(),
        text,
        analysis,
        provider,
        model: config.model,
      };
      if (saveHistory) {
        try {
          record = await history.save({
            text,
            analysis,
            provider,
            model: config.model,
          });
          void autoBackupReading(record.id).catch(() => {});
        } catch {
          await showToast({
            style: Toast.Style.Failure,
            title: "Analysis Ready · History Not Saved",
          });
        }
      }
      controller.signal.throwIfAborted();
      push(<ReadingResults record={record} />);
    } catch {
      if (!controller.signal.aborted)
        await report(
          Error(
            "Could not analyze the text. Check AI Settings & Keys, or try a shorter excerpt.",
          ),
        );
    } finally {
      request.current = undefined;
      setBusy(false);
    }
  };

  const queryActions = busy ? (
    <Action title="Cancel Analysis" onAction={() => request.current?.abort()} />
  ) : query.trim() ? (
    <>
      {current?.rows.length ? (
        <Action title="Analyze as New" onAction={() => analyze(true, false)} />
      ) : (
        <Action
          title="Find or Analyze Text"
          icon={Icon.Stars}
          onAction={() => analyze(true)}
        />
      )}
      <Action
        title="Analyze Without Saving History"
        icon={Icon.EyeDisabled}
        onAction={() => analyze(false, false)}
      />
    </>
  ) : null;
  const pages = (
    <ActionPanel.Section title="Pages">
      {page > 0 && (
        <Action
          title="Previous Page"
          icon={Icon.ArrowLeft}
          onAction={() => setPage(page - 1)}
        />
      )}
      {current?.hasNext && (
        <Action
          title="Next Page"
          icon={Icon.ArrowRight}
          onAction={() => setPage(page + 1)}
        />
      )}
      {error && <Action title="Retry" onAction={() => revalidate()} />}
    </ActionPanel.Section>
  );
  return (
    <List
      navigationTitle={
        page ? `Analysis History · Page ${page + 1}` : "Analysis History"
      }
      isLoading={isLoading || busy}
      searchText={query}
      searchBarPlaceholder="Search history or paste French text, then press Return"
      onSearchTextChange={(text) => {
        setQuery(text);
        setPage(0);
      }}
      actions={
        <ActionPanel>
          {queryActions}
          {pages}
        </ActionPanel>
      }
      searchBarAccessory={
        <List.Dropdown
          tooltip="History Order"
          value={order}
          onChange={(value) => {
            setOrder(value === "oldest" ? "oldest" : "recent");
            setPage(0);
          }}
        >
          <List.Dropdown.Item title="Newest First" value="recent" />
          <List.Dropdown.Item title="Oldest First" value="oldest" />
        </List.Dropdown>
      }
    >
      {!isLoading && !current?.rows.length && (
        <List.EmptyView
          title={
            error
              ? "Could Not Load Analysis History"
              : query.trim()
                ? "No Matching Analyses"
                : "No Saved Analyses"
          }
          icon={Icon.Clock}
          actions={
            <ActionPanel>
              {queryActions}
              {pages}
            </ActionPanel>
          }
        />
      )}
      {current?.rows.map((row) => (
        <List.Item
          key={row.id}
          id={row.id}
          title={summary(row.excerpt)}
          subtitle={summary(row.translation)}
          accessories={[{ date: new Date(row.at) }]}
          actions={
            <ActionPanel>
              {!busy && (
                <Action
                  title="Open Matching Analysis"
                  onAction={() =>
                    query.trim()
                      ? analyze(true, true, row.id)
                      : push(<OpenReading id={row.id} />)
                  }
                />
              )}
              {queryActions}
              {pages}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
