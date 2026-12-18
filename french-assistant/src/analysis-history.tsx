import { ModelMenu } from "./ai/model-actions";
import { aiTitle, useProvider } from "./ai/use-provider";
import { FolderForm, NodeActions } from "./ai/collection-folders";
import { compareNodes } from "./ai/collection-library";
import { TextLoader } from "./ai/collection-text-view";
import {
  initialHistoryView,
  overviewTitles,
  readingReviewActions,
  reviewActions,
} from "./ai/collection-review-actions";
import { CollectionImages } from "./ai/reading-images-view";
import {
  Action,
  ActionPanel,
  Detail,
  Form,
  Icon,
  List,
  Toast,
  showToast,
  useNavigation,
} from "@raycast/api";
import { useLocalStorage, usePromise } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import {
  readingSourcePair,
  inspectReadingInput,
  READING_MAX_BYTES,
} from "./ai/reading-analysis";
import {
  ALL_ANALYSES,
  ANALYSIS_INBOX,
  TEMPORARY_ANALYSES,
  type AnalysisCollection,
  type ReadingRecord,
  type CollectionContent,
} from "./ai/reading-history";
import {
  autoBackupReading,
  readingHistory as history,
  requestReadingAnalysis,
} from "./ai/reading-runtime";
import {
  canReviewReadingItem,
  expressionMatchDetail,
  readingExpressionAction,
  readingExpressionIcon,
  openReadingSave,
  readingVocabularyDetail,
  ReadingResults,
  readingResultMarkdown,
  RelatedGrammarAction,
  type Item,
} from "./ai/reading-review";
import {
  lookupReadingWords,
  readingWordStatus,
  readingExpressionStatus,
} from "./ai/reading-lexicon";
import { report, store } from "./runtime";
import { md } from "./core/presentation";
import { collectionReviewMarkdown } from "./ai/collection-review-markdown";

const summary = (value: string) => value.trim().replace(/\s+/g, " ");

async function launchAnalysis(
  text: string,
  destination: string,
  reuse: boolean,
  controller: AbortController,
  push: ReturnType<typeof useNavigation>["push"],
  revalidate: () => void,
) {
  const input = inspectReadingInput(text);
  if (reuse && Buffer.byteLength(text, "utf8") <= READING_MAX_BYTES) {
    const existing = await history.findOriginal(
      text,
      controller.signal,
      destination,
    );
    controller.signal.throwIfAborted();
    if (existing) {
      push(
        <OpenReading
          id={existing}
          onChanged={() => {
            void revalidate();
          }}
        />,
      );
      return;
    }
  }
  if (!input.sentences) return await report(Error(input.error));
  const generated = await requestReadingAnalysis(text, controller.signal);
  if (!generated) return;
  let record: ReadingRecord = generated;
  try {
    const saveTo = destination === ALL_ANALYSES ? ANALYSIS_INBOX : destination;
    const target = await history.collection(saveTo);
    if (!target) throw Error("Destination collection is no longer available.");
    record = await history.save({
      text,
      analysis: generated.analysis,
      provider: generated.provider,
      model: generated.model,
      ...(destination === TEMPORARY_ANALYSES
        ? { temporary: true }
        : saveTo === ANALYSIS_INBOX
          ? {}
          : { collection: target }),
    });
    if (!record.temporary) void autoBackupReading(record.id).catch(() => {});
    void revalidate();
  } catch {
    await showToast({
      style: Toast.Style.Failure,
      title: "Analysis Ready · History Not Saved",
    });
  }
  controller.signal.throwIfAborted();
  push(
    <ReadingResults
      record={record}
      onChanged={() => {
        void revalidate();
      }}
    />,
  );
}
function OpenReading({
  id,
  onChanged,
}: {
  id: string;
  onChanged?: () => void;
}) {
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading, revalidate } = usePromise(
    (id: string) => history.read(id, abortable.current?.signal),
    [id],
    { abortable },
  );
  if (data) return <ReadingResults record={data} onChanged={onChanged} />;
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
  parent = "",
  onCreated,
}: {
  parent?: string;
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
                const created = await history.createCollection(name, parent);
                void autoBackupReading().catch(report);
                await onCreated(created);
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

const overviewIcons: Record<CollectionContent, Icon> = {
  texts: Icon.TextDocument,
  expressions: Icon.Link,
  vocabulary: Icon.Book,
};

function CollectionOverview({
  collection,
  kind: initialKind,
}: {
  collection: AnalysisCollection;
  kind: CollectionContent;
}) {
  const [kind, setKind] = useState(initialKind);
  return (
    <CollectionOverviewPage
      key={kind}
      collection={collection}
      kind={kind}
      onSwitch={setKind}
    />
  );
}

function CollectionOverviewPage({
  collection,
  kind,
  onSwitch,
}: {
  collection: AnalysisCollection;
  kind: CollectionContent;
  onSwitch: (kind: CollectionContent) => void;
}) {
  const [page, setPage] = useState(0);
  const {
    value: markdownLayout = true,
    setValue: setMarkdownLayout,
    isLoading: loadingLayout,
  } = useLocalStorage<boolean>(
    `analysis-collection-review-markdown-${kind === "expressions" ? "collocations" : kind}`,
    true,
  );
  const [selected, setSelected] = useState<string>();
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading, revalidate } = usePromise(
    (id: string, kind: CollectionContent, page: number) =>
      history.collectionContent(id, kind, page, abortable.current?.signal),
    [collection.id, kind, page],
    { abortable },
  );
  const current = data?.page === page ? data : undefined;
  const { push } = useNavigation();
  const itemFor = (
    row: NonNullable<typeof current>["rows"][number],
  ): Item | undefined => {
    const candidate = row.candidate;
    if (!candidate) return;
    return "pattern" in candidate
      ? { kind: "expression", value: candidate }
      : { kind: "vocabulary", value: candidate };
  };
  const heads = [
    ...new Set(
      current?.rows.flatMap(({ candidate }) =>
        candidate
          ? ["pattern" in candidate ? candidate.pattern : candidate.headword]
          : [],
      ),
    ),
  ];
  const matchAbort = useRef<AbortController>(null);
  const matches = usePromise(
    async (keys: string[], view: CollectionContent) => {
      const groups: Awaited<ReturnType<typeof lookupReadingWords>>[] = [];
      const size = view === "expressions" ? 8 : 14;
      for (let i = 0; i < keys.length; i += size) {
        matchAbort.current?.signal.throwIfAborted();
        const batch = keys.slice(i, i + size);
        groups.push(
          await lookupReadingWords(
            store,
            view === "vocabulary" ? batch : [],
            matchAbort.current?.signal,
            view === "expressions" ? batch : [],
          ),
        );
      }
      return { keys, groups };
    },
    [heads, kind],
    {
      abortable: matchAbort,
      execute: !markdownLayout && !loadingLayout && heads.length > 0,
    },
  );
  const refreshMatches = async () => {
    await matches.revalidate();
  };
  const openingReview = useRef(false);
  const range = current?.rows.length
    ? `Showing ${current.offset + 1}–${current.offset + current.rows.length} of ${current.total}`
    : undefined;
  const pages = (
    <>
      {page > 0 && (
        <Action
          title="Previous Page"
          icon={Icon.ArrowLeft}
          shortcut={{ modifiers: ["cmd"], key: "arrowLeft" }}
          onAction={() => {
            setSelected(undefined);
            setPage(page - 1);
          }}
        />
      )}
      {current?.hasNext && (
        <Action
          title="Next Page"
          icon={Icon.ArrowRight}
          shortcut={{ modifiers: ["cmd"], key: "arrowRight" }}
          onAction={() => {
            setSelected(undefined);
            setPage(page + 1);
          }}
        />
      )}
      {error && <Action title="Retry" onAction={() => revalidate()} />}
    </>
  );
  const rowId = (row: { id: string; position: number }) =>
    JSON.stringify([row.id, row.position]);
  const selectedId = selected ?? (current?.rows[0] && rowId(current.rows[0]));
  const sourceRow = !markdownLayout
    ? current?.rows.find((row) => rowId(row) === selectedId)
    : undefined;
  const sourceAbort = useRef<AbortController>(null);
  const source = usePromise(
    async (
      id: string,
      position: number,
      candidate: string,
      view: CollectionContent,
    ) => {
      const record = await history.read(id, sourceAbort.current?.signal);
      if (view === "texts")
        return {
          key: rowId({ id, position }),
          record,
          french: record.text,
          translation: record.analysis.translation,
        };
      const item =
        view === "expressions"
          ? record.analysis.expressions[position]
          : record.analysis.vocabulary[position];
      if (!item || JSON.stringify(item) !== candidate)
        throw Error(
          "This analysis changed. Refresh the collection and try again.",
        );
      return {
        key: rowId({ id, position }),
        ...readingSourcePair(record.text, record.analysis, item),
      };
    },
    [
      sourceRow?.id ?? "",
      sourceRow?.position ?? 0,
      JSON.stringify(sourceRow?.candidate ?? null),
      kind,
    ],
    { abortable: sourceAbort, execute: !!sourceRow },
  );
  const switchViewAction = (
    <ActionPanel.Submenu title="Switch Review View" icon={Icon.Switch}>
      {(Object.keys(overviewTitles) as CollectionContent[])
        .filter((view) => view !== kind)
        .map((view) => (
          <Action
            key={view}
            title={overviewTitles[view]}
            icon={overviewIcons[view]}
            onAction={() => onSwitch(view)}
          />
        ))}
    </ActionPanel.Submenu>
  );
  const title =
    collection.name + " · " + overviewTitles[kind] + ` · Page ${page + 1}`;
  const layoutAction = (
    <Action
      icon={markdownLayout ? Icon.List : Icon.TextDocument}
      title={
        markdownLayout
          ? "Use List View"
          : kind === "texts"
            ? "Use Markdown View"
            : "Use Markdown Table"
      }
      onAction={() => setMarkdownLayout(!markdownLayout).catch(report)}
    />
  );
  if (loadingLayout)
    return <Detail navigationTitle={title} isLoading markdown="" />;
  if (markdownLayout)
    return (
      <Detail
        navigationTitle={title}
        isLoading={isLoading}
        markdown={
          current
            ? [
                range,
                kind !== "texts" && current.rows.length
                  ? "Use List View from Actions (⌘K) to check local matches and save items."
                  : undefined,
                collectionReviewMarkdown(kind, current.rows),
              ]
                .filter(Boolean)
                .join("\n\n")
            : error
              ? "Could not load this collection."
              : ""
        }
        actions={
          <ActionPanel>
            {switchViewAction}
            {layoutAction}
            {pages}
          </ActionPanel>
        }
      />
    );
  return (
    <List
      navigationTitle={title}
      searchBarPlaceholder={
        range ?? (isLoading ? "Loading Collection…" : overviewTitles[kind])
      }
      isLoading={isLoading}
      isShowingDetail
      filtering={false}
      onSelectionChange={(id) => setSelected(id ?? undefined)}
      actions={
        <ActionPanel>
          {switchViewAction}
          {layoutAction}
          {pages}
        </ActionPanel>
      }
    >
      {!isLoading && !current?.rows.length && (
        <List.EmptyView
          title={
            error ? "Could Not Load Collection" : "No Items in This Collection"
          }
          actions={
            <ActionPanel>
              {switchViewAction}
              {layoutAction}
              {pages}
            </ActionPanel>
          }
        />
      )}
      {current?.rows.map((row) => {
        const id = rowId(row);
        const item = itemFor(row);
        const head =
          item?.kind === "expression"
            ? item.value.pattern
            : item?.value.headword;
        const local =
          head && matches.data?.keys.join("\\n") === heads.join("\\n")
            ? matches.data.groups.find(
                (group) =>
                  group.byHeadword.has(head) || group.byPattern.has(head),
              )
            : undefined;
        const words = head ? (local?.byHeadword.get(head) ?? []) : [];
        const status = !item
          ? undefined
          : !local
            ? matches.isLoading
              ? "Checking Local Matches"
              : "Local Status Unavailable"
            : item.kind === "vocabulary"
              ? readingWordStatus(item.value, words, local.limited)
              : readingExpressionStatus(item.value.pattern, local);
        const reviewAction = item &&
          local &&
          status &&
          status !== "Saved Sense" &&
          canReviewReadingItem(item, local) && (
            <Action
              title={
                item.kind === "vocabulary"
                  ? "Review Vocabulary"
                  : readingExpressionAction(status)
              }
              icon={
                item.kind === "expression"
                  ? readingExpressionIcon(status)
                  : Icon.PlusCircle
              }
              onAction={async () => {
                if (openingReview.current) return;
                openingReview.current = true;
                try {
                  const record = await history.read(row.id);
                  const candidate =
                    item.kind === "vocabulary"
                      ? record.analysis.vocabulary[row.position]
                      : record.analysis.expressions[row.position];
                  if (
                    JSON.stringify(candidate) !== JSON.stringify(item.value)
                  ) {
                    await revalidate();
                    throw Error(
                      "This analysis changed. Select the item again.",
                    );
                  }
                  const fresh = await lookupReadingWords(
                    store,
                    item.kind === "vocabulary" ? [item.value.headword] : [],
                    undefined,
                    item.kind === "expression" ? [item.value.pattern] : [],
                  );
                  await openReadingSave(
                    item,
                    record,
                    fresh,
                    push,
                    refreshMatches,
                  );
                } catch (error) {
                  await report(error);
                } finally {
                  openingReview.current = false;
                }
              }}
            />
          );
        const detail =
          id !== selectedId
            ? ""
            : kind === "texts"
              ? source.data?.key === id && source.data.record
                ? readingResultMarkdown(source.data.record)
                : source.error
                  ? "Could Not Load Source"
                  : "Loading Source…"
              : item
                ? [
                    item.kind === "vocabulary"
                      ? readingVocabularyDetail(item.value)
                      : [
                          row.title,
                          row.gloss,
                          item.value.en ?? "",
                          item.value.usage,
                          item.value.headword,
                        ]
                          .filter(Boolean)
                          .map(md)
                          .join("\n\n"),
                    item.kind === "expression"
                      ? expressionMatchDetail(item.value.pattern, local)
                      : "",
                    "---",
                    ...(source.data?.key === id
                      ? [md(source.data.french), md(source.data.translation)]
                      : [
                          source.error
                            ? "Could Not Load Source"
                            : "Loading Source…",
                        ]),
                  ].join("\n\n")
                : [row.title, row.gloss, row.source]
                    .filter(Boolean)
                    .map(md)
                    .join("\n\n");
        return (
          <List.Item
            key={id}
            id={id}
            title={summary(row.title).slice(0, 240)}
            subtitle={item?.kind === "vocabulary" ? item.value.pos : undefined}
            accessories={
              status
                ? [
                    {
                      icon:
                        item?.kind === "expression"
                          ? readingExpressionIcon(status)
                          : status === "Existing Word · Review Sense"
                            ? Icon.ExclamationMark
                            : reviewAction
                              ? Icon.PlusCircle
                              : status === "Saved Sense"
                                ? Icon.Checkmark
                                : Icon.Info,
                      tooltip: status,
                    },
                  ]
                : undefined
            }
            detail={
              id === selectedId ? (
                <List.Item.Detail markdown={detail} />
              ) : undefined
            }
            actions={
              <ActionPanel>
                {reviewAction}
                <Action.Push
                  title="Open Source Analysis"
                  icon={Icon.TextDocument}
                  target={
                    <OpenReading
                      id={row.id}
                      onChanged={() => {
                        void revalidate();
                      }}
                    />
                  }
                />
                {kind === "texts" &&
                  source.data?.key === id &&
                  source.data.record && (
                    <RelatedGrammarAction record={source.data.record} />
                  )}
                {switchViewAction}
                {layoutAction}
                {pages}
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}

function RenameCollection({
  collection,
  onRenamed,
}: {
  collection: AnalysisCollection;
  onRenamed: (collection: AnalysisCollection) => void;
}) {
  const { pop } = useNavigation();
  const saving = useRef(false);
  return (
    <Form
      navigationTitle="Rename Collection"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Collection Name"
            onSubmit={async ({ name }: { name: string }) => {
              if (saving.current) return;
              saving.current = true;
              try {
                const renamed = await history.renameCollection(
                  collection.id,
                  name,
                );
                void autoBackupReading().catch(() => {});
                onRenamed(renamed);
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
        defaultValue={collection.name}
      />
    </Form>
  );
}

function ReviewLink({
  collection,
  kind,
  shortcut = false,
}: {
  collection: AnalysisCollection;
  kind: CollectionContent | "images";
  shortcut?: boolean;
}) {
  return kind === "images" ? (
    <Action.Push
      title="Images"
      icon={Icon.Image}
      target={<CollectionImages id={collection.id} />}
    />
  ) : (
    <Action.Push
      title={overviewTitles[kind]}
      icon={overviewIcons[kind]}
      shortcut={shortcut ? { modifiers: ["cmd"], key: "return" } : undefined}
      target={<CollectionOverview collection={collection} kind={kind} />}
    />
  );
}

function CollectionReader({
  collection,
  present,
}: {
  collection: AnalysisCollection;
  present: boolean;
}) {
  return (
    <TextLoader
      collection={collection}
      present={present}
      launch={launchAnalysis}
      collectionActions={
        <ActionPanel.Section title="Collection">
          {readingReviewActions.map((kind) => (
            <ReviewLink key={kind} collection={collection} kind={kind} />
          ))}
        </ActionPanel.Section>
      }
    />
  );
}

function CollectionReviewActions({
  present,
  refresh,
  collection,
  empty = false,
}: {
  collection: AnalysisCollection;
  present: boolean;
  refresh: () => void;
  empty?: boolean;
}) {
  const actions = reviewActions(collection.id, !empty, present);
  if (!actions.length) return null;
  return (
    <ActionPanel.Section title="Collection">
      {actions.map((kind) =>
        kind === "document" || kind === "addText" ? (
          <Action.Push
            key={kind}
            title={present ? "Text" : "Add Text"}
            shortcut={
              present ? { modifiers: ["cmd"], key: "return" } : undefined
            }
            icon={Icon.TextDocument}
            target={
              <CollectionReader collection={collection} present={present} />
            }
            onPop={refresh}
          />
        ) : (
          <ReviewLink
            key={kind}
            collection={collection}
            kind={kind}
            shortcut={kind === "texts" && !present}
          />
        ),
      )}
    </ActionPanel.Section>
  );
}
function RenameAction({
  collection,
  onRenamed,
}: {
  collection: AnalysisCollection;
  onRenamed: (collection: AnalysisCollection) => void;
}) {
  if (
    [ALL_ANALYSES, TEMPORARY_ANALYSES, ANALYSIS_INBOX].includes(collection.id)
  )
    return null;
  return (
    <Action.Push
      title="Rename Collection"
      icon={Icon.Pencil}
      target={
        <RenameCollection collection={collection} onRenamed={onRenamed} />
      }
    />
  );
}

function CollectionPicker({
  onChoose,
  onRenamed,
  moving = false,
}: {
  onChoose: (collection: AnalysisCollection) => Promise<void>;
  onRenamed?: (collection: AnalysisCollection) => void;
  moving?: boolean;
}) {
  const { pop } = useNavigation();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const applying = useRef(false);
  const created = useRef(false);
  const [parent, setParent] = useState("");
  const { data, error, isLoading, revalidate } = usePromise(async () => ({
    ...(await history.library.tree()),
    texts: new Set((await history.library.ids()).map((r) => r.id)),
  }));
  const enter = (id: string) => {
    setParent(id);
    setQuery("");
    setPage(0);
  };
  const folder = data?.index.get(parent);
  const path = folder
    ? [data?.paths.get(parent), folder.name].filter(Boolean).join(" / ")
    : "Collections";
  const refresh = () => {
    void revalidate();
    setPage(0);
  };
  const matches =
    data?.nodes
      .filter((n) =>
        query.trim()
          ? n.name.toLowerCase().includes(query.trim().toLowerCase())
          : n.parent === parent,
      )
      .sort(compareNodes) ?? [];
  const current = {
    rows: matches.slice(page * 30, page * 30 + 30),
    hasNext: matches.length > (page + 1) * 30,
  };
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
  const newCollection = (
    <>
      {folder && (
        <Action
          title="Parent Folder"
          shortcut={{ modifiers: ["opt", "shift"], key: "arrowLeft" }}
          onAction={() => enter(folder.parent)}
        />
      )}
      {!moving && (
        <Action.Push
          title="New Folder"
          target={<FolderForm parent={parent} refresh={refresh} />}
        />
      )}
      {!moving && (
        <Action.Push
          title="New Collection"
          icon={Icon.NewFolder}
          target={
            <NewCollection
              parent={parent}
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
  const item = (collection: AnalysisCollection) => (
    <List.Item
      key={collection.id}
      id={collection.id}
      subtitle={query ? data?.paths.get(collection.id) : undefined}
      title={collection.name}
      actions={
        <ActionPanel>
          <Action
            title={moving ? "Move Analysis Here" : "Switch to Collection"}
            icon={moving ? Icon.ArrowRight : Icon.Switch}
            onAction={() =>
              choose({ id: collection.id, name: collection.name })
            }
          />
          {!moving && (
            <CollectionReviewActions
              collection={collection}
              present={!!data?.texts.has(collection.id)}
              refresh={() => void revalidate()}
            />
          )}
          {!moving && (
            <ActionPanel.Section title="Manage Collections">
              {newCollection}
              {data?.index.has(collection.id) && (
                <NodeActions
                  node={data.index.get(collection.id)!}
                  refresh={refresh}
                />
              )}
              <RenameAction
                collection={collection}
                onRenamed={(renamed) => {
                  onRenamed?.(renamed);
                  void revalidate();
                }}
              />
            </ActionPanel.Section>
          )}
          {pages}
        </ActionPanel>
      }
    />
  );
  const rows = current?.rows ?? [];
  return (
    <List
      navigationTitle={
        (moving ? "Move to Collection" : "Switch Collection") + " · " + path
      }
      searchText={query}
      searchBarPlaceholder="Search folders and collections"
      filtering={false}
      isLoading={isLoading}
      onSearchTextChange={(text) => {
        setQuery(text);
        setPage(0);
      }}
      actions={
        <ActionPanel>
          {newCollection}
          {pages}
        </ActionPanel>
      }
    >
      <List.Section title="Folders">
        {rows
          .filter((n) => n.folder)
          .map((n) => (
            <List.Item
              key={n.id}
              id={n.id}
              icon={Icon.Folder}
              title={n.name + " (" + (data?.counts.get(n.id) ?? 0) + ")"}
              subtitle={query ? data?.paths.get(n.id) : undefined}
              actions={
                <ActionPanel>
                  <Action title="Open Folder" onAction={() => enter(n.id)} />
                  {newCollection}
                  {!moving && <NodeActions node={n} refresh={refresh} />}
                  {pages}
                </ActionPanel>
              }
            />
          ))}
      </List.Section>
      {!rows.length && (parent || query) && (
        <List.EmptyView
          title={error ? "Could Not Open Folder" : "No Collections"}
          actions={
            <ActionPanel>
              {newCollection}
              {pages}
            </ActionPanel>
          }
        />
      )}
      {!parent &&
        page === 0 &&
        "inbox".includes(query.trim().toLowerCase()) &&
        item({ id: ANALYSIS_INBOX, name: "Inbox" })}
      <List.Section title="Collections">
        {rows.filter((n) => !n.folder).map(item)}
      </List.Section>
    </List>
  );
}

export default function AnalyzeFrenchText() {
  return <AnalysisHistory />;
}

function AnalysisHistory({ temporary = false }: { temporary?: boolean }) {
  const aiProvider = useProvider("reading");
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
  const allScope = { id: ALL_ANALYSES, name: "All Analyses" };
  const inboxScope = { id: ANALYSIS_INBOX, name: "Inbox" };
  const [selectedScope, setSelectedScope] = useState<AnalysisCollection>();
  const selectionVersion = useRef(0);
  const renderedVersion = selectionVersion.current;
  const { data: initialScope } = usePromise(
    async (id: string) =>
      id === ALL_ANALYSES
        ? allScope
        : ((await history.collection(id)) ?? allScope),
    [temporary ? TEMPORARY_ANALYSES : (storedId ?? ALL_ANALYSES)],
    { execute: (temporary || !loadingPreference) && !selectedScope },
  );
  const collection = selectedScope ?? initialScope;
  const ready = !!collection && (temporary || !loadingPreference);
  const activeId = collection?.id ?? ALL_ANALYSES;
  const {
    data: metadata,
    error: metadataError,
    revalidate: reloadMetadata,
  } = usePromise(
    async () => ({
      tree: await history.library.tree(),
      texts: new Set((await history.library.ids()).map((r) => r.id)),
    }),
    [],
    { execute: !temporary },
  );
  const scopeTitle = (id: string, name: string) =>
    [metadata?.tree.paths.get(id), name].filter(Boolean).join(" / ");
  const recentRequest = useRef<AbortController>(null);
  const { data: recent = [], revalidate: reloadRecent } = usePromise(
    () => history.recentCollections(recentRequest.current?.signal),
    [],
    { abortable: recentRequest, execute: !temporary },
  );
  // Keep the active option first so native initialization cannot pick a different scope.
  const scopeOptions = collection
    ? [
        collection,
        ...[allScope, inboxScope, ...recent].filter(
          ({ id }) => id !== activeId,
        ),
      ]
    : [];
  const switchCollection = async (scope: AnalysisCollection) => {
    if (request.current || scope.id === activeId) return;
    selectionVersion.current++;
    setSelectedScope(scope);
    setQuery("");
    setPage(0);
    await setCollectionId(scope.id);
    if (scope.id !== ALL_ANALYSES) await history.useCollection(scope.id);
    void reloadRecent();
  };
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading, revalidate } = usePromise(
    (query: string, order: "recent" | "oldest", page: number, id: string) =>
      history.page(query, order, page, abortable.current?.signal, id),
    [query, order, page, activeId],
    { abortable, execute: ready },
  );
  const {
    value: autoOpenText = true,
    setValue: setAutoOpenText,
    isLoading: loadingAutoOpenText,
  } = useLocalStorage<boolean>("analysis-history-auto-open-text", true);
  const launched = useRef(false);
  const entry =
    temporary || selectedScope || metadataError
      ? "history"
      : initialHistoryView(
          activeId,
          metadata?.texts,
          loadingAutoOpenText ? "loading" : autoOpenText,
        );
  useEffect(() => {
    if (launched.current || !ready || !collection || entry === "loading")
      return;
    launched.current = true;
    if (entry === "reading") {
      push(<CollectionReader collection={collection} present />, () => {
        void reloadMetadata();
        void revalidate();
      });
    }
  }, [ready, collection, entry, push, reloadMetadata, revalidate]);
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
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      await launchAnalysis(
        text,
        destination,
        reuse,
        controller,
        push,
        () => void revalidate(),
      );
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

  const searchSettled = ready && !!current && !isLoading && !error;
  const hasInput = !!query.trim() && searchSettled;
  const analyzeInput = hasInput && !current.rows.length && page === 0 && (
    <Action
      title={aiTitle("Analyze Text", aiProvider)}
      icon={Icon.Stars}
      onAction={() => analyze()}
    />
  );
  const queryActions = hasInput && (
    <>
      {!temporary && (
        <Action
          title={aiTitle("Analyze Temporarily", aiProvider)}
          icon={Icon.Clock}
          shortcut={
            activeId === ALL_ANALYSES
              ? { modifiers: ["cmd"], key: "return" }
              : undefined
          }
          onAction={() => analyze(TEMPORARY_ANALYSES)}
        />
      )}
      {current.rows.length > 0 && (
        <Action
          title={aiTitle("Analyze as New", aiProvider)}
          icon={Icon.Stars}
          onAction={() => analyze(activeId, false)}
        />
      )}
    </>
  );
  const refreshCollectionName = (renamed: AnalysisCollection) => {
    if (renamed.id === activeId) setSelectedScope(renamed);
    void reloadRecent();
  };
  const historyActions = (
    <ActionPanel.Section title="History">
      <ModelMenu items={["reading", "translation", "ocr", "related"]} />
      {!temporary && (
        <Action.Push
          title="Temporary Analyses"
          icon={Icon.Clock}
          target={<AnalysisHistory temporary />}
          onPop={() => revalidate()}
        />
      )}
      {!temporary && !loadingAutoOpenText && (
        <Action
          title={
            autoOpenText
              ? "Disable Auto-Open Reading View"
              : "Enable Auto-Open Reading View"
          }
          icon={Icon.TextDocument}
          onAction={() => setAutoOpenText(!autoOpenText).catch(report)}
        />
      )}
      <ActionPanel.Submenu title="Sort History" icon={Icon.NumberList}>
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
    </ActionPanel.Section>
  );
  function settings(rowId?: string) {
    if (busy)
      return (
        <Action
          title="Cancel Analysis"
          onAction={() => request.current?.abort()}
        />
      );
    const move = rowId && (
      <Action.Push
        title={temporary ? "Keep in Collection" : "Move to Collection"}
        icon={Icon.Folder}
        target={
          <CollectionPicker
            moving
            onChoose={async ({ id }) => {
              await history.move(rowId, id);
              void autoBackupReading(rowId).catch(() => {});
              setPage(0);
              void revalidate();
            }}
          />
        }
      />
    );
    const reviewing = collection && !temporary && activeId !== ALL_ANALYSES;
    return (
      <>
        {!rowId && analyzeInput}
        {reviewing && (
          <CollectionReviewActions
            collection={collection}
            present={!!metadata?.texts.has(collection.id)}
            refresh={() => {
              void reloadMetadata();
              void revalidate();
            }}
            empty={!rowId && !analyzeInput}
          />
        )}
        {queryActions}
        {temporary && move}
        {!reviewing && historyActions}
        {!temporary && (
          <ActionPanel.Section title="Manage Collections">
            {move}
            <Action.Push
              title="Switch Collection"
              onPop={() => {
                void reloadMetadata();
                void revalidate();
              }}
              icon={Icon.Switch}
              target={
                <CollectionPicker
                  onChoose={switchCollection}
                  onRenamed={refreshCollectionName}
                />
              }
            />
            <Action.Push
              title="New Collection"
              icon={Icon.NewFolder}
              target={<NewCollection onCreated={switchCollection} />}
            />
            {metadata?.tree.index.has(activeId) && (
              <NodeActions
                node={metadata.tree.index.get(activeId)!}
                refresh={() => void reloadMetadata()}
              />
            )}
            {collection && (
              <RenameAction
                collection={collection}
                onRenamed={refreshCollectionName}
              />
            )}
          </ActionPanel.Section>
        )}
        {reviewing && historyActions}
      </>
    );
  }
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
  if (!launched.current && entry === "loading") return <List isLoading />;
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
        !temporary && ready ? (
          <List.Dropdown
            key={activeId}
            tooltip="History Scope"
            value={activeId}
            onChange={(id) => {
              if (
                renderedVersion !== selectionVersion.current ||
                id === activeId
              )
                return;
              const scope = scopeOptions.find((item) => item.id === id);
              if (scope) void switchCollection(scope).catch(report);
            }}
          >
            {scopeOptions.map(({ id, name }) => (
              <List.Dropdown.Item
                key={id}
                value={id}
                title={scopeTitle(id, name)}
              />
            ))}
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
          {settings()}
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
              {settings()}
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
                  title="Open Saved Analysis"
                  icon={Icon.TextDocument}
                  onAction={() =>
                    push(
                      <OpenReading
                        id={row.id}
                        onChanged={() => {
                          void revalidate();
                        }}
                      />,
                    )
                  }
                />
              )}
              {settings(row.id)}
              {pages}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
