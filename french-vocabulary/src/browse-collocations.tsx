import { Action, ActionPanel, Icon, List, useNavigation } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { AIWordTool } from "./ai/workflow";
import { md, translations } from "./core/presentation";
import { COLLOCATION_PAGE_SIZE } from "./core/sqlite";
import { preferences, report, store } from "./runtime";
import { speakTexts, stopSpeech } from "./speech";

type Row = Awaited<
  ReturnType<typeof store.loadCollocationPage>
>["rows"][number];
const rowId = (row: Row) => `collocation:${row.wordId}:${row.id}`;
const countLabel = (words: number, collocations: number) =>
  `${words.toLocaleString()} ${words === 1 ? "word" : "words"} · ${collocations.toLocaleString()} ${collocations === 1 ? "collocation" : "collocations"}`;

export default function BrowseCollocations() {
  const { push } = useNavigation();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const abortable = useRef<AbortController>(null);
  const opening = useRef(false);
  const { data, error, isLoading, revalidate } = usePromise(
    (text: string, pageIndex: number) =>
      store.loadCollocationPage(text, pageIndex, abortable.current?.signal),
    [query, page],
    { abortable },
  );
  const current =
    data?.query === query && data.page === page ? data : undefined;
  const pageCount = Math.max(
    1,
    Math.ceil((current?.matchingCollocations ?? 0) / COLLOCATION_PAGE_SIZE),
  );

  useEffect(() => () => stopSpeech(), []);
  useEffect(() => {
    if (current && page >= pageCount) {
      setExpanded(undefined);
      setSelected(undefined);
      setPage(pageCount - 1);
    }
  }, [current, page, pageCount]);

  const changePage = (nextPage: number) => {
    stopSpeech();
    setExpanded(undefined);
    setSelected(undefined);
    setPage(nextPage);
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
  const actions = (row: Row, example = false) => {
    const id = rowId(row);
    return (
      <ActionPanel>
        {example ? (
          <Action
            title="Speak Example"
            icon={Icon.SpeakerHigh}
            onAction={() => speakTexts([row.french]).catch(report)}
          />
        ) : (
          <Action
            title={expanded === id ? "Collapse Example" : "Expand Example"}
            icon={expanded === id ? Icon.ChevronUp : Icon.ChevronDown}
            onAction={() => {
              stopSpeech();
              const next = expanded === id ? undefined : id;
              setExpanded(next);
              setSelected(next ? `example:${id}` : id);
            }}
          />
        )}
        {example && (
          <Action
            title="Collapse Example"
            icon={Icon.ChevronUp}
            onAction={() => {
              stopSpeech();
              setExpanded(undefined);
              setSelected(id);
            }}
          />
        )}
        <Action
          title="Open AI Collocation Candidates"
          icon={Icon.Stars}
          shortcut={{ modifiers: ["cmd"], key: "i" }}
          onAction={() => openCandidates(row.wordId, row.senseId)}
        />
        {pagingActions}
      </ActionPanel>
    );
  };

  const groups = new Map<string, Row[]>();
  for (const row of current?.rows ?? []) {
    const group = groups.get(row.wordId);
    if (group) group.push(row);
    else groups.set(row.wordId, [row]);
  }
  const language = preferences().languageMode;
  const hasExpandedRow = current?.rows.some((row) => rowId(row) === expanded);
  const totals = data
    ? countLabel(data.totalWords, data.totalCollocations)
    : "";
  const status = [
    totals,
    current && query.trim()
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
      isLoading={isLoading}
      isShowingDetail={!!hasExpandedRow}
      selectedItemId={selected}
      onSelectionChange={(id) => {
        if (id) setSelected(id);
      }}
      throttle
      onSearchTextChange={(text) => {
        setQuery(text);
        changePage(0);
      }}
      actions={
        <ActionPanel>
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
      {!isLoading && groups.size === 0 && (
        <List.EmptyView
          icon={error ? Icon.ExclamationMark : Icon.MagnifyingGlass}
          title={
            error
              ? "Could Not Load Collocations"
              : query.trim()
                ? "No Matching Collocations"
                : "No Saved Collocations"
          }
          description={error?.message}
        />
      )}
      {Array.from(groups, ([wordId, rows]) => (
        <List.Section key={wordId} title={rows[0].word}>
          {rows.flatMap((row) => {
            const id = rowId(row);
            const sense = row.senseId
              ? [
                  row.pos && `(${md(row.pos)})`,
                  translations(
                    {
                      zh: row.zh ?? "",
                      en: row.en ?? "",
                    },
                    language,
                  ),
                ]
                  .filter(Boolean)
                  .join(" ")
              : "";
            const detail = [
              `## ${md(row.pattern)}`,
              md(row.meaning),
              sense,
              row.preposition ? `**Preposition:** ${md(row.preposition)}` : "",
              ...(expanded === id
                ? [`### Example`, md(row.french), md(row.translation)]
                : []),
            ]
              .filter(Boolean)
              .join("\n\n");
            const item = (
              <List.Item
                key={id}
                id={id}
                icon={expanded === id ? Icon.ChevronDown : Icon.ChevronRight}
                title={row.pattern}
                subtitle={row.meaning}
                detail={<List.Item.Detail markdown={detail} />}
                actions={actions(row)}
              />
            );
            return expanded !== id
              ? [item]
              : [
                  item,
                  <List.Item
                    key={`example:${id}`}
                    id={`example:${id}`}
                    icon={Icon.SpeakerHigh}
                    title={`↳  ${row.french}`}
                    detail={<List.Item.Detail markdown={detail} />}
                    actions={actions(row, true)}
                  />,
                ];
          })}
        </List.Section>
      ))}
    </List>
  );
}
