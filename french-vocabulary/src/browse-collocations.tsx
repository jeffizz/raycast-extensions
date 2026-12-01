import { Action, ActionPanel, Icon, List, useNavigation } from "@raycast/api";
import { useLocalStorage, usePromise } from "@raycast/utils";
import { Fragment, useEffect, useRef, useState } from "react";
import { AIWordTool } from "./ai/workflow";
import {
  collocationDetailMarkdown,
  collocationSelection,
  inlineCollocationExample,
  inlineExampleId,
} from "./core/collocation-presentation";
import {
  COLLOCATION_PAGE_SIZE,
  type CollocationSort,
  type CollocationPos,
} from "./core/sqlite";
import { preferences, report, store } from "./runtime";
import { speakTexts, stopSpeech } from "./speech";

type Row = Awaited<
  ReturnType<typeof store.loadCollocationPage>
>["rows"][number];
type Layout = "inline" | "detail";
const sortOptions: { value: CollocationSort; title: string }[] = [
  { value: "recent", title: "Recently Viewed" },
  { value: "frequent", title: "Most Viewed" },
  { value: "alphabetical", title: "Alphabetical" },
];
const posLabels: Record<CollocationPos, string> = {
  all: "All Parts of Speech",
  verb: "Verbs",
  noun: "Nouns",
  adjective: "Adjectives",
  adverb: "Adverbs",
};
const rowId = (row: Row) => `collocation:${row.wordId}:${row.id}`;
const countLabel = (words: number, collocations: number) =>
  `${words.toLocaleString()} ${words === 1 ? "word" : "words"} · ${collocations.toLocaleString()} ${collocations === 1 ? "collocation" : "collocations"}`;

const speakExample = (french: string) => speakTexts([french]).catch(report);

function OpenCandidates({ onAction }: { onAction: () => Promise<void> }) {
  return (
    <Action
      title="Open AI Collocation Candidates"
      icon={Icon.Stars}
      shortcut={{ modifiers: ["cmd"], key: "i" }}
      onAction={onAction}
    />
  );
}

export default function BrowseCollocations() {
  const { push } = useNavigation();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [pos, setPos] = useState<CollocationPos>("all");
  const [sort, setSort] = useState<CollocationSort>("recent");
  const {
    value: layout,
    setValue: setLayout,
    isLoading: layoutLoading,
  } = useLocalStorage<Layout>("browse-collocations-layout", "inline");
  const inline = layout !== "detail";
  const [selection, setSelection] = useState<{
    active?: string;
    expanded?: string;
  }>({});
  const abortable = useRef<AbortController>(null);
  const opening = useRef(false);
  const recording = useRef<Promise<void> | undefined>(undefined);
  const { data, error, isLoading, revalidate } = usePromise(
    async (
      text: string,
      pageIndex: number,
      order: CollocationSort,
      sensePos: CollocationPos,
    ) => {
      const signal = abortable.current?.signal;
      await recording.current;
      return store.loadCollocationPage(
        text,
        pageIndex,
        order,
        signal,
        sensePos,
      );
    },
    [query, page, sort, pos],
    { abortable },
  );
  const current =
    data?.query === query &&
    data.page === page &&
    data.sort === sort &&
    data.pos === pos
      ? data
      : undefined;
  const pageCount = Math.max(
    1,
    Math.ceil((current?.matchingCollocations ?? 0) / COLLOCATION_PAGE_SIZE),
  );
  const rows = layoutLoading ? [] : (current?.rows ?? []);
  const ids = rows.map(rowId);
  const activeId =
    selection.active && ids.includes(selection.active)
      ? selection.active
      : ids[0];

  useEffect(() => () => stopSpeech(), []);
  useEffect(() => {
    if (current && page >= pageCount) {
      setSelection({});
      setPage(pageCount - 1);
    }
  }, [current, page, pageCount]);
  const expandedId =
    inline && activeId === selection.expanded ? selection.expanded : undefined;

  const changePage = (nextPage: number) => {
    stopSpeech();
    setSelection({});
    setPage(nextPage);
  };
  const recordView = (row: Row) => {
    if (recording.current) return;
    // Refresh sort order on the next page load, not mid-read.
    recording.current = store
      .recordCollocationView(row.wordId, row.id)
      .catch(async (error) => {
        await report(error);
      })
      .finally(() => {
        recording.current = undefined;
      });
  };
  const openCandidates = async (wordId: string, senseId: string | null) => {
    if (opening.current) return;
    opening.current = true;
    stopSpeech();
    try {
      const {
        words: [word],
      } = await store.loadWordContent(wordId);
      if (word.archived) throw Error("This word is now archived.");
      push(
        <AIWordTool
          word={word}
          initialTool="collocations"
          selectedSenseId={senseId ?? undefined}
          onSaved={async () => {
            await revalidate();
          }}
        />,
      );
    } catch (error) {
      await report(error);
    } finally {
      opening.current = false;
    }
  };
  const layoutAction = (
    <Action
      title={inline ? "Switch to Detail Pane" : "Switch to Inline Examples"}
      icon={inline ? Icon.BlankDocument : Icon.List}
      onAction={async () => {
        stopSpeech();
        setSelection({ active: activeId });
        await setLayout(inline ? "detail" : "inline");
      }}
    />
  );
  const posAction = (
    <ActionPanel.Submenu title="Filter by Part of Speech" icon={Icon.Filter}>
      {(Object.keys(posLabels) as CollocationPos[]).map((value) => (
        <Action
          key={value}
          title={posLabels[value]}
          icon={pos === value ? Icon.Checkmark : undefined}
          onAction={() => {
            if (pos === value) return;
            setPos(value);
            changePage(0);
          }}
        />
      ))}
    </ActionPanel.Submenu>
  );
  const pagingActions = (
    <ActionPanel.Section title="Pages">
      {page > 0 && (
        <Action
          title="Previous Page"
          icon={Icon.ArrowLeft}
          shortcut={{ modifiers: ["cmd", "shift"], key: "arrowLeft" }}
          onAction={() => changePage(page - 1)}
        />
      )}
      {current && page + 1 < pageCount && (
        <Action
          title="Next Page"
          icon={Icon.ArrowRight}
          shortcut={{ modifiers: ["cmd", "shift"], key: "arrowRight" }}
          onAction={() => changePage(page + 1)}
        />
      )}
    </ActionPanel.Section>
  );
  const actions = (row: Row) => {
    const id = rowId(row);
    const expand = inline && expandedId !== id;
    const onOpenCandidates = () => openCandidates(row.wordId, row.senseId);
    return (
      <ActionPanel>
        <Action
          title={expand ? "Expand Example" : "Speak Example"}
          icon={expand ? Icon.BlankDocument : Icon.SpeakerHigh}
          onAction={() => {
            if (expand) {
              stopSpeech();
              recordView(row);
              setSelection({ active: id, expanded: id });
              return;
            }
            if (!inline) recordView(row);
            return speakExample(row.french);
          }}
        />
        <OpenCandidates onAction={onOpenCandidates} />
        {posAction}
        {layoutAction}
        {pagingActions}
      </ActionPanel>
    );
  };

  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(row.wordId);
    if (group) group.push(row);
    else groups.set(row.wordId, [row]);
  }
  const loading = isLoading || layoutLoading;
  const totals = data
    ? countLabel(data.totalWords, data.totalCollocations)
    : "";
  const status = [
    totals,
    pos !== "all" ? posLabels[pos] : "",
    current && (query.trim() || pos !== "all")
      ? `${countLabel(current.matchingWords, current.matchingCollocations)} found`
      : "",
    current && pageCount > 1 ? `Page ${page + 1} of ${pageCount}` : "",
  ]
    .filter(Boolean)
    .join("  /  ");

  return (
    <List
      navigationTitle={
        status ? `Browse Collocations  —  ${status}` : "Browse Collocations"
      }
      searchBarPlaceholder="Search words, collocations, or meanings"
      isLoading={loading}
      isShowingDetail={!inline}
      selectedItemId={activeId}
      onSelectionChange={(id) => {
        const next = collocationSelection(ids, expandedId, id);
        if (next && (next !== activeId || id !== next)) {
          stopSpeech();
          setSelection({ active: next });
        }
      }}
      throttle
      searchBarAccessory={
        <List.Dropdown
          tooltip="Sort Collocations"
          value={sort}
          onChange={(value) => {
            const option = sortOptions.find((item) => item.value === value);
            if (!option || option.value === sort) return;
            setSort(option.value);
            changePage(0);
          }}
        >
          {sortOptions.map((item) => (
            <List.Dropdown.Item key={item.value} {...item} />
          ))}
        </List.Dropdown>
      }
      onSearchTextChange={(text) => {
        setQuery(text);
        changePage(0);
      }}
      actions={
        <ActionPanel>
          {posAction}
          {layoutAction}
          {pagingActions}
          {error && (
            <Action
              title="Retry"
              icon={Icon.ArrowClockwise}
              onAction={() => revalidate()}
            />
          )}
        </ActionPanel>
      }
    >
      {!loading && groups.size === 0 && (
        <List.EmptyView
          icon={error ? Icon.ExclamationMark : Icon.MagnifyingGlass}
          title={
            error
              ? "Could Not Load Collocations"
              : query.trim() || pos !== "all"
                ? "No Matching Collocations"
                : "No Saved Collocations"
          }
          description={error?.message}
        />
      )}
      {Array.from(groups, ([wordId, items]) => (
        <List.Section key={wordId} title={items[0].word}>
          {items.map((row) => {
            const id = rowId(row);
            const showExample = id === expandedId;
            const itemActions = actions(row);
            return (
              <Fragment key={id}>
                <List.Item
                  id={id}
                  title={row.pattern}
                  subtitle={row.meaning}
                  detail={
                    !inline && id === activeId ? (
                      <List.Item.Detail
                        markdown={collocationDetailMarkdown(
                          row,
                          preferences().languageMode,
                        )}
                      />
                    ) : undefined
                  }
                  actions={itemActions}
                />
                {showExample && (
                  <List.Item
                    id={inlineExampleId(id)}
                    icon={Icon.BlankDocument}
                    {...inlineCollocationExample(row.french, row.translation)}
                    actions={itemActions}
                  />
                )}
              </Fragment>
            );
          })}
        </List.Section>
      ))}
    </List>
  );
}
