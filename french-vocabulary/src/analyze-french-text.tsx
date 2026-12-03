import {
  Action,
  ActionPanel,
  Detail,
  Form,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { useLocalStorage, usePromise } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { generate, getConfig } from "./ai/client";
import { providers } from "./ai/core";
import { inspectReadingInput, READING_MAX_BYTES } from "./ai/reading-analysis";
import {
  ALL_ANALYSES,
  ANALYSIS_INBOX,
  TEMPORARY_ANALYSES,
  type AnalysisCollection,
  type ReadingRecord,
} from "./ai/reading-history";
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

function NewCollection({
  onCreated,
}: {
  onCreated: (collection: AnalysisCollection) => Promise<void>;
}) {
  const { pop } = useNavigation();
  const saving = useRef(false);
  return (
    <Form
      navigationTitle="New Analysis Collection"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Create Collection"
            onSubmit={async ({ name }: { name: string }) => {
              if (saving.current) return;
              saving.current = true;
              try {
                await onCreated(await history.createCollection(name));
                pop();
              } catch (error) {
                await report(error);
              } finally {
                saving.current = false;
              }
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="name"
        title="Collection Name"
        placeholder="Article Title"
      />
    </Form>
  );
}

function CollectionPicker({
  onChoose,
  moving = false,
}: {
  onChoose: (collection: AnalysisCollection) => Promise<void>;
  moving?: boolean;
}) {
  const { pop } = useNavigation();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const applying = useRef(false);
  const created = useRef(false);
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading, revalidate } = usePromise(
    (query: string, page: number) =>
      history.collections(query, page, abortable.current?.signal),
    [query, page],
    { abortable },
  );
  const choose = async (collection: AnalysisCollection) => {
    if (applying.current) return;
    applying.current = true;
    try {
      await onChoose(collection);
      pop();
    } catch (error) {
      await report(error);
    } finally {
      applying.current = false;
    }
  };
  const current =
    data?.query === query && data.page === page ? data : undefined;
  const pages = (
    <>
      {!moving && (
        <Action.Push
          title="New Collection"
          icon={Icon.Plus}
          target={
            <NewCollection
              onCreated={async (collection) => {
                await onChoose(collection);
                created.current = true;
              }}
            />
          }
          onPop={() => {
            if (created.current) pop();
          }}
        />
      )}
      {page > 0 && (
        <Action title="Previous Page" onAction={() => setPage(page - 1)} />
      )}
      {current?.hasNext && (
        <Action title="Next Page" onAction={() => setPage(page + 1)} />
      )}
      {error && <Action title="Retry" onAction={() => revalidate()} />}
    </>
  );
  const item = (collection: AnalysisCollection) => (
    <List.Item
      key={collection.id}
      title={collection.name}
      actions={
        <ActionPanel>
          <Action
            title={moving ? "Move Analysis Here" : "Switch to Collection"}
            onAction={() => choose(collection)}
          />
          {pages}
        </ActionPanel>
      }
    />
  );
  const rows = current?.rows ?? [];
  return (
    <List
      navigationTitle={moving ? "Move to Collection" : "Switch Collection"}
      searchBarPlaceholder="Search collection names"
      filtering={false}
      isLoading={isLoading}
      onSearchTextChange={(text) => {
        setQuery(text);
        setPage(0);
      }}
      actions={<ActionPanel>{pages}</ActionPanel>}
    >
      {page === 0 &&
        "inbox".includes(query.trim().toLowerCase()) &&
        item({ id: ANALYSIS_INBOX, name: "Inbox" })}
      <List.Section title="Collections">{rows.map(item)}</List.Section>
    </List>
  );
}

export default function AnalyzeFrenchText() {
  return <AnalysisHistory />;
}

function AnalysisHistory({ temporary = false }: { temporary?: boolean }) {
  const { push } = useNavigation();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    void history.pruneTemporary().catch(report);
    if (!temporary) void autoBackupReading().catch(() => {});
    return () => request.current?.abort();
  }, [temporary]);
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<"recent" | "oldest">("recent");
  const [page, setPage] = useState(0);
  const {
    value: storedId,
    setValue: setCollectionId,
    isLoading: loadingPreference,
  } = useLocalStorage<string>("analysis-history-scope", ALL_ANALYSES);
  const [selectedScope, setSelectedScope] = useState<AnalysisCollection>();
  const preferredId = temporary
    ? TEMPORARY_ANALYSES
    : (selectedScope?.id ?? storedId ?? ALL_ANALYSES);
  const {
    data: choice,
    isLoading: loadingCollection,
    revalidate: reloadCollection,
  } = usePromise(
    async (id: string) => ({
      id,
      collection:
        id === ALL_ANALYSES
          ? { id, name: "All Analyses" }
          : await history.collection(id),
    }),
    [preferredId],
    { execute: temporary || !loadingPreference },
  );
  const collection = choice?.id === preferredId ? choice.collection : undefined;
  const collectionId = collection?.id ?? preferredId;
  const ready =
    !!collection ||
    (!loadingPreference && !loadingCollection && choice?.id === preferredId);
  const activeId = ready && !collection ? ALL_ANALYSES : collectionId;
  const scopeOption = collection ?? selectedScope;
  const recentRequest = useRef<AbortController>(null);
  const { data: recent = [], revalidate: reloadRecent } = usePromise(
    () => history.recentCollections(recentRequest.current?.signal),
    [],
    { abortable: recentRequest, execute: !temporary },
  );
  const switchCollection = async (scope: AnalysisCollection) => {
    if (request.current) return;
    const { id } = scope;
    setSelectedScope(scope);
    setQuery("");
    setPage(0);
    await setCollectionId(id);
    if (id === preferredId) void reloadCollection();
    if (id !== ALL_ANALYSES) await history.useCollection(id);
    void reloadRecent();
  };
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading, revalidate } = usePromise(
    (query: string, order: "recent" | "oldest", page: number, id: string) =>
      history.page(query, order, page, abortable.current?.signal, id),
    [query, order, page, activeId],
    { abortable, execute: ready },
  );
  const current =
    data?.query === query &&
    data.page === page &&
    data.order === order &&
    data.collectionId === activeId
      ? data
      : undefined;
  const analyze = async (destination = activeId, reuse = true) => {
    if (!ready || request.current || !query.trim()) return;
    const text = query.trim();
    const input = inspectReadingInput(text);
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      if (reuse && Buffer.byteLength(text, "utf8") <= READING_MAX_BYTES) {
        const existing = await history.findOriginal(
          text,
          controller.signal,
          destination,
        );
        controller.signal.throwIfAborted();
        if (existing) {
          push(<OpenReading id={existing} />);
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
      try {
        const saveTo =
          destination === ALL_ANALYSES ? ANALYSIS_INBOX : destination;
        const target = await history.collection(saveTo);
        if (!target)
          throw Error("Destination collection is no longer available.");
        record = await history.save({
          text,
          analysis,
          provider,
          model: config.model,
          ...(destination === TEMPORARY_ANALYSES
            ? { temporary: true }
            : saveTo === ANALYSIS_INBOX
              ? {}
              : { collection: target }),
        });
        if (!record.temporary)
          void autoBackupReading(record.id).catch(() => {});
        void revalidate();
      } catch {
        await showToast({
          style: Toast.Style.Failure,
          title: "Analysis Ready · History Not Saved",
        });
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
      <Action
        title="Find or Analyze Text"
        icon={Icon.Stars}
        onAction={() => analyze()}
      />
      {!temporary && (
        <Action
          title="Analyze Temporarily"
          icon={Icon.Clock}
          shortcut={{ modifiers: ["cmd"], key: "return" }}
          onAction={() => analyze(TEMPORARY_ANALYSES)}
        />
      )}
      <Action
        title="Analyze as New"
        onAction={() => analyze(activeId, false)}
      />
    </>
  ) : null;
  const settings = !busy && (
    <>
      {!temporary && (
        <>
          <Action.Push
            title="Switch Collection"
            icon={Icon.Folder}
            shortcut={{ modifiers: ["cmd"], key: "g" }}
            target={<CollectionPicker onChoose={switchCollection} />}
          />
          <Action.Push
            title="New Collection"
            icon={Icon.Plus}
            target={<NewCollection onCreated={switchCollection} />}
          />
          <Action.Push
            title="Temporary Analyses"
            icon={Icon.Clock}
            target={<AnalysisHistory temporary />}
            onPop={() => revalidate()}
          />
        </>
      )}
      <ActionPanel.Submenu title="Sort History">
        {(["recent", "oldest"] as const).map((value) => (
          <Action
            key={value}
            title={value === "recent" ? "Newest First" : "Oldest First"}
            icon={value === order ? Icon.Checkmark : undefined}
            onAction={() => {
              setOrder(value);
              setPage(0);
            }}
          />
        ))}
      </ActionPanel.Submenu>
    </>
  );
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
        "Analysis History · " +
        (collection?.name ??
          (temporary ? "Temporary Analyses" : "All Analyses")) +
        (page ? ` · Page ${page + 1}` : "")
      }
      isLoading={isLoading || busy || !ready}
      filtering={false}
      searchBarAccessory={
        !temporary ? (
          <List.Dropdown
            tooltip="History Scope"
            value={activeId}
            onChange={(id) => {
              if (id === activeId || loadingPreference) return;
              const scope =
                id === ALL_ANALYSES
                  ? { id, name: "All Analyses" }
                  : id === ANALYSIS_INBOX
                    ? { id, name: "Inbox" }
                    : recent.find((item) => item.id === id);
              if (scope) void switchCollection(scope).catch(report);
            }}
          >
            <List.Dropdown.Item title="All Analyses" value={ALL_ANALYSES} />
            <List.Dropdown.Item title="Inbox" value={ANALYSIS_INBOX} />
            <List.Dropdown.Section title="Recent Collections">
              {recent.map(({ id, name }) => (
                <List.Dropdown.Item key={id} value={id} title={name} />
              ))}
              {scopeOption &&
                activeId !== ALL_ANALYSES &&
                activeId !== ANALYSIS_INBOX &&
                !recent.some(({ id }) => id === activeId) && (
                  <List.Dropdown.Item
                    value={activeId}
                    title={scopeOption.name}
                  />
                )}
            </List.Dropdown.Section>
          </List.Dropdown>
        ) : undefined
      }
      searchText={query}
      searchBarPlaceholder="Search history or paste French text, then press Return"
      onSearchTextChange={(text) => {
        setQuery(text);
        setPage(0);
      }}
      actions={
        <ActionPanel>
          {queryActions}
          {settings}
          {pages}
        </ActionPanel>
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
              {settings}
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
              {query.trim() && queryActions}
              {!busy && (
                <>
                  <Action
                    title="Open Saved Analysis"
                    onAction={() => push(<OpenReading id={row.id} />)}
                  />
                  <Action.Push
                    title={
                      temporary ? "Keep in Collection" : "Move to Collection"
                    }
                    icon={Icon.Folder}
                    target={
                      <CollectionPicker
                        moving
                        onChoose={async ({ id }) => {
                          await history.move(row.id, id);
                          void autoBackupReading(row.id).catch(() => {});
                          setPage(0);
                          void revalidate();
                        }}
                      />
                    }
                  />
                </>
              )}
              {!query.trim() && queryActions}
              {settings}
              {pages}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
