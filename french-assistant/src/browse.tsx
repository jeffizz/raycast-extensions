import { aiTitle, useProvider } from "./ai/use-provider";
import { HeadwordAction, ConvertAction } from "./components/expressions";
import { entryPos } from "./core/model";
import {
  Action,
  ActionPanel,
  Color,
  confirmAlert,
  Form,
  Icon,
  List,
  useNavigation,
  Keyboard,
  showToast,
  Toast,
} from "@raycast/api";
import { ManageCollections } from "./components/collections";
import { mixedCollectionMembership } from "./core/collection-membership";
import { CollectionMembershipEditor } from "./components/collection-membership";
import {
  collections,
  collectionSelectionIds,
  collectionSelectionKey,
  collectionSelectionMembers,
  collectionSelectionLabel,
} from "./core/collections";
import { useLocalStorage } from "@raycast/utils";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { matchesWordFilters } from "./core/vocabulary-filters";
import { Word, setPractice, Library } from "./core/model";
import {
  sortModes,
  sortWords,
  matchesSearch,
  recentMistakes,
  detailMarkdown,
  sessionTranslationLanguage,
  translationValues,
} from "./core/presentation";
import { autoBackup, preferences, report, store, useLibrary } from "./runtime";
import { speakWord, stopSpeech } from "./speech";
import { StudyWord } from "./ai/study-examples";
import { AIWordActions, AIWorkflow } from "./ai/workflow";
import { safeVocabulary, safeExpression } from "./ai/core";
import { familyMatchKey } from "./ai/family";
import { AddToGroup, WordActions } from "./components/word";
import FrenchBasics from "./basics";
import BrowseCollocations from "./browse-collocations";
import Groups from "./groups";
import ImportVocabulary from "./import-vocabulary";
import { PracticeSession } from "./practice";
import { copyQuestionsInOrder } from "./core/learning";
import { modeSettings } from "./core/practice-settings";
import { contentAccessories } from "./components/content-status";
import { useChatPresence } from "./ai/use-chat-presence";
import {
  ProcessingSession,
  startProcessing,
  processingWords,
  finishProcessingWord,
} from "./core/processing";
import {
  RangeStart,
  startSelectionRange,
  selectWordRange,
  setSelectionFamiliarity,
} from "./core/browse-selection";
export type Filters = {
  entryType: string;
  pos: string;
  familiarity: string;
  practice: string;
};
const defaults: Filters = {
  entryType: "all",
  pos: "all",
  familiarity: "all",
  practice: "all",
};
export default function Browse() {
  return <VocabularyList />;
}
export function VocabularyList({ archived = false }: { archived?: boolean }) {
  const aiProvider = useProvider("vocabulary");
  const { lib, loading, refresh } = useLibrary(),
    { push } = useNavigation();
  const {
    value: listLayout = false,
    setValue: setListLayout,
    isLoading: layoutLoading,
  } = useLocalStorage<boolean>("browse-list-layout", false);
  const layoutAction = (
    <Action
      title={listLayout ? "Use Detail Layout" : "Use List Layout"}
      onAction={async () => {
        try {
          await setListLayout(!listLayout);
        } catch (error) {
          await report(error);
        }
      }}
    />
  );
  const storageScope = archived ? "archived" : "active";
  const {
    value: collectionId = "",
    setValue: saveCollection,
    isLoading: collectionLoading,
  } = useLocalStorage<string>(`browse-collection-${storageScope}`, "");
  const setCollectionId = (id: string) => {
    void saveCollection(id).catch(report);
  };
  const {
    value: filter = defaults,
    setValue: saveFilter,
    isLoading: filterLoading,
  } = useLocalStorage<Filters>(`browse-filters-${storageScope}`, defaults);
  const setFilter = (value: Filters) => {
    void saveFilter(value).catch(report);
  };
  const [searchWithinFilters, setSearchWithinFilters] = useState(false);

  useEffect(() => {
    if (
      !loading &&
      !collectionLoading &&
      collectionId &&
      collectionSelectionIds(collectionId).every(
        (id) => !collections(lib).some((c) => c.id === id),
      )
    ) {
      setCollectionId("");
      setProcessing(false);
      setMarked([]);
    }
  }, [loading, collectionLoading, collectionId, lib]);
  const collectionActions = () => (
    <ActionPanel.Section title="Collections">
      <Action
        title="Manage Collections"
        onAction={() => push(<ManageCollections onChanged={safeRefresh} />)}
      />
      {(marked.length > 0 || activeId) && (
        <Action
          title={
            mixedMembership ? "Add to Collections…" : "Edit Word Collections…"
          }
          onAction={() =>
            push(
              <CollectionMembershipEditor
                library={lib}
                ids={marked.length ? marked : activeId ? [activeId] : []}
                onSaved={safeRefresh}
                addOnly={mixedMembership}
              />,
            )
          }
        />
      )}
    </ActionPanel.Section>
  );
  const [rangeStart, setRangeStart] = useState<RangeStart>();
  const batchLock = useRef(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [query, setQuery] = useState(""),
    [marked, setMarked] = useState<string[]>([]),
    [selection, setSelection] = useState<string>(),
    [selectedRow, setSelectedRow] = useState<string>(),
    [showIPA, setShowIPA] = useState(false),
    [shuffle, setShuffle] = useState(0),
    [visibleCount, setVisibleCount] = useState(80);
  const {
    value: savedOrder = "activity",
    setValue: setBrowseOrder,
    isLoading: orderLoading,
  } = useLocalStorage<string>(
    archived ? "browse-order-archived" : "browse-order-active",
    "activity",
  );
  const browseOrder =
    savedOrder === "recent-errors" ||
    sortModes.some(([value]) => value === savedOrder)
      ? savedOrder
      : "activity";
  const recentErrors = browseOrder === "recent-errors";
  const sort = recentErrors ? "activity" : browseOrder;
  const globalSearch = !!query.trim() && !searchWithinFilters;
  const searchActions = (
    <ActionPanel.Section title="Search & Filters">
      <Action
        title={
          searchWithinFilters
            ? "Search All Words"
            : "Search Within Current Filters"
        }
        onAction={() => setSearchWithinFilters((value) => !value)}
      />
      <Action
        title="Reset Filters"
        onAction={async () => {
          try {
            await saveFilter(defaults);
            await saveCollection("");
            setProcessing(false);
            setMarked([]);
            setRangeStart(undefined);
          } catch (error) {
            await report(error);
          }
        }}
      />
    </ActionPanel.Section>
  );
  const baseLanguage = preferences().languageMode;
  const {
    value: savedEnglish,
    setValue: setShowEnglish,
    isLoading: englishLoading,
  } = useLocalStorage<boolean>(
    `browse-english-visible-v2-${baseLanguage ?? "zh-first"}`,
    baseLanguage !== "zh-only",
  );
  const showEnglish = savedEnglish ?? baseLanguage !== "zh-only";
  const toggleEnglish = async () => {
    if (englishLoading) return;
    try {
      await setShowEnglish(!showEnglish);
    } catch (error) {
      await report(error);
    }
  };
  const [session, setSession] = useState<ProcessingSession>();
  const [processing, setProcessing] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(true);
  const sessionLock = useRef(false);
  const sessionKey =
    (archived ? "processing-archive" : "processing-active") +
    (collectionId ? `-collection-${collectionId}` : "");
  useEffect(() => {
    if (loading) return;
    let cancelled = false;
    setSessionLoading(true);
    void store
      .getMeta<ProcessingSession | null>(sessionKey)
      .then((saved) => {
        if (!cancelled) {
          setSession(saved?.libraryId === lib.libraryId ? saved : undefined);
          setSessionLoading(false);
        }
      })
      .catch((e) => {
        if (!cancelled) setSessionLoading(false);
        void report(e);
      });
    return () => {
      cancelled = true;
    };
  }, [loading, lib.libraryId, sessionKey]);
  const updateSession = async (next: ProcessingSession | undefined) => {
    await store.setMeta(sessionKey, next ?? null);
    setSession(next);
  };
  const activityOrder = useRef<
    { libraryId: string; ids: string[] } | undefined
  >(undefined);
  if (!loading && activityOrder.current?.libraryId !== lib.libraryId) {
    activityOrder.current = {
      libraryId: lib.libraryId,
      ids: sortWords(lib.words, lib, "activity", new Map()).map((w) => w.id),
    };
  }
  const random = useRef(new Map<string, number>());
  const speaking = useRef(false);
  const viewQueue = useRef(Promise.resolve());
  const seen = useRef<string | undefined>(undefined);
  useEffect(
    () => () => {
      stopSpeech();
    },
    [],
  );
  // Persist activity after a short dwell, without reordering the list under the cursor.
  useEffect(() => {
    if (!selection || seen.current === selection) return;
    const timer = setTimeout(() => {
      seen.current = selection;
      viewQueue.current = viewQueue.current
        .then(() => store.touchWord(selection))
        .then(() => {
          void autoBackup();
        })
        .catch(report);
    }, 450);
    return () => clearTimeout(timer);
  }, [selection]);
  const safeRefresh = useCallback(async () => {
    await viewQueue.current;
    await refresh();
  }, [refresh]);
  const words = useMemo(() => {
    const members =
      !globalSearch && collectionId
        ? new Set(collectionSelectionMembers(lib, collectionId) ?? [])
        : undefined;
    const remaining =
      processing && session
        ? new Set(processingWords(lib, session, archived).map((w) => w.id))
        : undefined;
    for (const w of lib.words)
      if (!random.current.has(w.id)) random.current.set(w.id, Math.random());
    const recentIds = recentErrors ? recentMistakes(lib) : [];
    const recent = new Set(recentIds);
    const result = sortWords(
      lib.words.filter(
        (w) =>
          w.archived === archived &&
          (!members || members.has(w.id)) &&
          (!remaining || remaining.has(w.id)) &&
          (globalSearch || !recentErrors || recent.has(w.id)) &&
          (globalSearch ||
            (matchesWordFilters(
              w,
              filter.pos,
              filter.familiarity,
              filter.entryType,
            ) &&
              (filter.practice === "all" ||
                w.practice === (filter.practice === "included")))) &&
          matchesSearch(w, query),
      ),
      lib,
      sort,
      random.current,
    );
    if (sort === "activity" && (!recentErrors || globalSearch)) {
      const ranks = new Map(activityOrder.current?.ids.map((id, i) => [id, i]));
      result.sort(
        (a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity),
      );
    }
    const ranks = new Map(recentIds.map((id, index) => [id, index]));
    return recentErrors && !globalSearch
      ? result.sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)!)
      : result;
  }, [
    lib,
    filter,
    query,
    sort,
    archived,
    shuffle,
    recentErrors,
    processing,
    session,
    collectionId,
    globalSearch,
  ]);
  const batch = async (
    kind: "remove" | "archive" | "fuzzy" | "known",
    ids = marked,
  ) => {
    if (batchLock.current) return false;
    batchLock.current = true;
    setBatchBusy(true);
    try {
      await viewQueue.current;
      const set = new Set(ids);
      await store.mutate((l) => {
        if (kind === "known" || kind === "fuzzy") {
          setSelectionFamiliarity(l, ids, kind);
          return;
        }
        for (const w of l.words)
          if (set.has(w.id)) {
            if (kind === "archive") w.archived = !archived;
            else setPractice(w, false);
            w.updatedAt = new Date().toISOString();
          }
      });
      setMarked([]);
      setRangeStart(undefined);
      await safeRefresh();
      await autoBackup();
      return true;
    } catch (e) {
      await report(e);
      return false;
    } finally {
      batchLock.current = false;
      setBatchBusy(false);
    }
  };
  const mark = (id: string) =>
    setMarked((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]));
  const markedSet = useMemo(() => new Set(marked), [marked]);
  const activeId = words.some((w) => w.id === selection)
    ? selection
    : words[0]?.id;
  const rows = useMemo(
    () =>
      words.flatMap((w) =>
        listLayout
          ? w.senses.map((sense) => ({
              id: JSON.stringify([w.id, sense.id]),
              word: w,
              sense,
            }))
          : [{ id: w.id, word: w, sense: w.senses[0] }],
      ),
    [words, listLayout],
  );
  const rowById = useMemo(
    () => new Map(rows.map((row) => [row.id, row])),
    [rows],
  );
  const mixedMembership = useMemo(
    () => mixedCollectionMembership(lib.settings?.collections ?? [], marked),
    [lib.settings?.collections, marked],
  );
  const activeRowId =
    selectedRow && rowById.get(selectedRow)?.word.id === activeId
      ? selectedRow
      : rows.find((row) => row.word.id === activeId)?.id;
  const visibleRows = rows.slice(0, visibleCount);
  const chatPresence = useChatPresence(
    lib.libraryId,
    visibleRows.map(({ word }) => word.id),
  );
  useEffect(() => {
    setVisibleCount(80);
  }, [query, filter, sort, recentErrors, collectionId, globalSearch]);
  useEffect(() => {
    setMarked([]);
    setRangeStart(undefined);
  }, [query, searchWithinFilters, filter, collectionId]);
  const markDone = async () => {
    if (!session || !activeId || sessionLock.current) return;
    sessionLock.current = true;
    try {
      const index = words.findIndex((w) => w.id === activeId);
      await updateSession(finishProcessingWord(session, activeId));
      setSelection(words[index + 1]?.id ?? words[index - 1]?.id);
      setMarked((ids) => ids.filter((id) => id !== activeId));
    } catch (e) {
      await report(e);
    } finally {
      sessionLock.current = false;
    }
  };
  const processingActions = (
    <ActionPanel.Section title="Processing Session">
      {processing ? (
        <>
          <Action
            title="Mark as Done"
            shortcut={{ modifiers: ["cmd", "shift"], key: "d" }}
            onAction={markDone}
          />
          <Action
            title="Pause Processing Session"
            onAction={() => {
              setProcessing(false);
              setMarked([]);
              setSelection(undefined);
            }}
          />
        </>
      ) : (
        <>
          {session && (
            <Action
              title="Resume Processing Session"
              shortcut={{ modifiers: ["cmd", "shift"], key: "p" }}
              onAction={() => {
                setProcessing(true);
                setQuery("");
                setMarked([]);
                setSelection(undefined);
              }}
            />
          )}
          <Action
            title="Start Processing Session"
            shortcut={
              session ? undefined : { modifiers: ["cmd", "shift"], key: "p" }
            }
            onAction={async () => {
              if (sessionLoading || sessionLock.current || !words.length)
                return;
              sessionLock.current = true;
              try {
                if (
                  session &&
                  !(await confirmAlert({
                    title: "Replace saved processing session?",
                    message:
                      "Reset progress and start a new session with all words in this library view.",
                  }))
                )
                  return;
                await updateSession(
                  startProcessing(
                    lib.libraryId,
                    lib.words.filter(
                      (w) =>
                        w.archived === archived &&
                        (!collectionId ||
                          collectionSelectionMembers(
                            lib,
                            collectionId,
                          )?.includes(w.id)),
                    ),
                  ),
                );
                setProcessing(true);
                setQuery("");
                setMarked([]);
                setSelection(undefined);
              } catch (e) {
                await report(e);
              } finally {
                sessionLock.current = false;
              }
            }}
          />
        </>
      )}
      {session && (
        <Action
          title="Discard Processing Session"
          style={Action.Style.Destructive}
          onAction={async () => {
            if (sessionLock.current) return;
            sessionLock.current = true;
            try {
              if (
                !(await confirmAlert({
                  title: "Discard processing progress?",
                  message: "Vocabulary and practice data are not changed.",
                }))
              )
                return;
              await updateSession(undefined);
              setProcessing(false);
              setSelection(undefined);
            } catch (e) {
              await report(e);
            } finally {
              sessionLock.current = false;
            }
          }}
        />
      )}
    </ActionPanel.Section>
  );
  const accessories = (w: Word): List.Item.Accessory[] => {
    const pos = preferences().listPOS;
    return [
      ...(!listLayout && pos === "right" ? [{ text: entryPos(w) ?? "" }] : []),
      ...contentAccessories(w, chatPresence?.has(w.id)),
    ];
  };
  const canCreate =
    !archived &&
    !processing &&
    !loading &&
    !sessionLoading &&
    !filterLoading &&
    !collectionLoading &&
    !orderLoading &&
    !batchBusy;
  const newHeadword = canCreate ? safeVocabulary(query) : "";
  const expression = canCreate ? safeExpression(query) : "";
  const newHeadwordKey = familyMatchKey(newHeadword);
  const browseViews = !archived && (
    <ActionPanel.Section title="Browse Views">
      <Action.Push
        title="Browse Expressions"
        icon={Icon.Text}
        target={<BrowseCollocations />}
        onPop={() => {
          void safeRefresh().catch(report);
        }}
      />
      <Action.Push
        title="Browse Confusion Groups"
        icon={Icon.Folder}
        target={<Groups />}
        onPop={() => {
          void safeRefresh().catch(report);
        }}
      />
      <Action.Push
        title="French Basics"
        icon={Icon.Book}
        target={<FrenchBasics />}
      />
    </ActionPanel.Section>
  );
  const addWord =
    newHeadwordKey &&
    !lib.words.some((word) => familyMatchKey(word.word) === newHeadwordKey) ? (
      <Action.Push
        title={aiTitle(
          words.length
            ? `Add “${newHeadword}” with AI`
            : "Add Vocabulary with AI",
          aiProvider,
        )}
        icon={Icon.Stars}
        target={
          <AIWorkflow initialSpelling={newHeadword} onSaved={safeRefresh} />
        }
      />
    ) : undefined;
  const addExpression =
    expression &&
    !lib.words.some(
      (w) => w.word.toLowerCase() === expression.toLowerCase(),
    ) ? (
      <Action.Push
        title={aiTitle("Generate Expression with AI", aiProvider)}
        icon={Icon.Stars}
        target={
          <AIWorkflow
            task="collocations"
            initialSpelling={expression}
            prefillFromClipboard={false}
            onSaved={safeRefresh}
          />
        }
      />
    ) : undefined;
  const addSearchWord =
    addWord || addExpression ? (
      <>
        {addWord}
        {addExpression}
      </>
    ) : undefined;
  return (
    <List
      isLoading={
        loading ||
        sessionLoading ||
        layoutLoading ||
        batchBusy ||
        orderLoading ||
        filterLoading ||
        collectionLoading
      }
      isShowingDetail={!listLayout}
      pagination={{
        pageSize: 80,
        hasMore: visibleCount < rows.length,
        onLoadMore: () => setVisibleCount((n) => n + 80),
      }}
      filtering={false}
      searchText={query}
      onSearchTextChange={setQuery}
      selectedItemId={activeRowId}
      onSelectionChange={(id) => {
        setSelectedRow(id ?? undefined);
        setSelection(id ? rowById.get(id)?.word.id : undefined);
        stopSpeech();
      }}
      navigationTitle={
        processing
          ? `Processing Session · ${words.length} Remaining`
          : archived
            ? "Archived Vocabulary"
            : "Browse Vocabulary"
      }
      searchBarPlaceholder={
        processing
          ? searchWithinFilters
            ? "Search remaining words within filters…"
            : "Search all remaining words…"
          : searchWithinFilters
            ? "Search within current filters…"
            : archived
              ? "Search all archived words…"
              : "Search all active words…"
      }
      searchBarAccessory={
        <List.Dropdown
          tooltip="Browse Order / Recent Mistakes"
          value={browseOrder}
          onChange={async (value) => {
            if (orderLoading || value === browseOrder) return;
            try {
              await setBrowseOrder(value);
            } catch (error) {
              await report(error);
            }
          }}
        >
          <List.Dropdown.Item
            value="recent-errors"
            title="Recent Mistakes (7 Days)"
          />
          {sortModes.map(([value, title]) => (
            <List.Dropdown.Item key={value} value={value} title={title} />
          ))}
        </List.Dropdown>
      }
      actions={
        <ActionPanel>
          {processingActions}
          {layoutAction}
          {collectionActions()}
          {browseViews}
          {searchActions}
          <Action
            title="Import Vocabulary"
            onAction={() => push(<ImportVocabulary onImported={safeRefresh} />)}
          />
          <Action
            title="Filters"
            shortcut={{ modifiers: ["cmd"], key: "f" }}
            onAction={() =>
              push(
                <FilterForm
                  initial={filter}
                  onSave={setFilter}
                  library={lib}
                  collectionId={collectionId}
                  onCollectionChange={(id) => {
                    if (id !== collectionId) {
                      setProcessing(false);
                      setMarked([]);
                    }
                    setCollectionId(id);
                  }}
                />,
              )
            }
          />
        </ActionPanel>
      }
    >
      <List.EmptyView
        title={"No matching vocabulary"}
        description={
          processing
            ? "Change search or filters to find remaining words, or pause this session."
            : addSearchWord
              ? "Use Add Vocabulary with AI to review candidates for this search."
              : undefined
        }
        actions={
          addSearchWord || browseViews ? (
            <ActionPanel>
              {addSearchWord}
              {browseViews}
              {searchActions}
            </ActionPanel>
          ) : undefined
        }
      />
      <List.Section
        title={`${globalSearch ? (processing ? "Remaining Words" : "All Words") + " · " : collectionId ? collectionSelectionLabel(lib, collectionId) + " · " : ""}${words.length}${marked.length ? ` · ${marked.length} selected` : ""}`}
      >
        {visibleRows.map(({ id: rowId, word: w, sense }) => (
          <List.Item
            key={rowId}
            id={rowId}
            title={w.word}
            subtitle={
              listLayout
                ? [
                    entryPos(w, sense),
                    ...translationValues(
                      sense,
                      sessionTranslationLanguage(baseLanguage, showEnglish),
                    ),
                  ]
                    .filter(Boolean)
                    .join(" · ")
                    .replace(/\s+/g, " ")
                    .trim()
                : preferences().listPOS === "below"
                  ? entryPos(w)
                  : undefined
            }
            icon={
              markedSet.has(w.id)
                ? { source: Icon.CheckCircle, tintColor: Color.Blue }
                : undefined
            }
            accessories={accessories(w)}
            detail={
              !listLayout && w.id === activeId ? (
                <List.Item.Detail
                  markdown={detailMarkdown(
                    w,
                    showIPA,
                    sessionTranslationLanguage(
                      preferences().languageMode,
                      showEnglish,
                    ),
                  )}
                />
              ) : undefined
            }
            actions={
              rowId === activeRowId ? (
                <ActionPanel>
                  <Action
                    title="Speak"
                    icon={Icon.SpeakerHigh}
                    onAction={async () => {
                      if (speaking.current) return;
                      speaking.current = true;
                      try {
                        await speakWord(w);
                      } catch (e) {
                        await report(e);
                      } finally {
                        speaking.current = false;
                      }
                    }}
                  />
                  {!archived && (
                    <Action
                      title="Copy Spelling"
                      icon={Icon.Pencil}
                      onAction={() => {
                        const queue = copyQuestionsInOrder(lib, words);
                        if (!queue.length) {
                          void report(
                            Error(
                              "No eligible words. Words must be included in practice and have a usable spelling.",
                            ),
                          );
                          return;
                        }
                        stopSpeech();
                        push(
                          <PracticeSession
                            queue={queue}
                            manageWords
                            library={lib}
                            collectionId={globalSearch ? "" : collectionId}
                            autoSpeak={modeSettings(lib, "copy").autoSpeak}
                            onFinished={safeRefresh}
                          />,
                        );
                      }}
                    />
                  )}
                  {processingActions}
                  {layoutAction}
                  {collectionActions()}
                  {addSearchWord}
                  {browseViews}
                  {searchActions}
                  <Action
                    title={
                      w.entryType === "expression"
                        ? "Study This Expression"
                        : "Study This Word"
                    }
                    shortcut={{ modifiers: ["cmd"], key: "l" }}
                    icon={Icon.Document}
                    onAction={() => {
                      stopSpeech();
                      push(
                        <StudyWord
                          wordId={w.id}
                          libraryId={lib.libraryId}
                          selectedSenseId={listLayout ? sense.id : undefined}
                          backTitle="Back to Browse"
                          renderWordActions={(word, senseId, refresh) => (
                            <AIWordActions
                              word={word}
                              selectedSenseId={senseId}
                              onSaved={refresh}
                            />
                          )}
                        />,
                      );
                    }}
                  />
                  <HeadwordAction
                    word={w}
                    libraryId={lib.libraryId}
                    refresh={safeRefresh}
                  />
                  {!marked.length && (
                    <ConvertAction
                      word={w}
                      libraryId={lib.libraryId}
                      refresh={safeRefresh}
                    />
                  )}
                  <WordActions
                    word={w}
                    pronominalNormalizationLibraryId={lib.libraryId}
                    refresh={safeRefresh}
                    selectedSenseId={listLayout ? sense.id : undefined}
                  />
                  <ActionPanel.Section
                    title={
                      rangeStart
                        ? `Selection · Start: ${lib.words.find((word) => word.id === rangeStart.wordId)?.word ?? "Unavailable"}`
                        : "Selection"
                    }
                  >
                    <Action
                      title="Set Range Start"
                      onAction={async () => {
                        setRangeStart(
                          startSelectionRange(
                            words.map((word) => word.id),
                            w.id,
                          ),
                        );
                        setMarked([w.id]);
                        await showToast({
                          style: Toast.Style.Success,
                          title: "Range start set",
                          message:
                            "Move to the last word and choose Select Range to Here.",
                        });
                      }}
                    />
                    {rangeStart && (
                      <Action
                        title="Select Range to Here"
                        onAction={async () => {
                          try {
                            const ids = selectWordRange(
                              words.map((word) => word.id),
                              rangeStart,
                              w.id,
                            );
                            setMarked(ids);
                            await showToast({
                              style: Toast.Style.Success,
                              title: `${ids.length} words selected`,
                            });
                          } catch (error) {
                            await report(error);
                          }
                        }}
                      />
                    )}
                    {rangeStart && (
                      <Action
                        title="Clear Range Start"
                        onAction={() => setRangeStart(undefined)}
                      />
                    )}
                    <Action
                      title={
                        markedSet.has(w.id) ? "Deselect Word" : "Select Word"
                      }
                      shortcut={{ modifiers: ["cmd"], key: "x" }}
                      onAction={() => mark(w.id)}
                    />
                    <Action
                      title="Select All Filtered Words"
                      shortcut={{ modifiers: ["cmd", "shift"], key: "x" }}
                      onAction={() => setMarked(words.map((w) => w.id))}
                    />
                    {marked.length > 0 && (
                      <>
                        <Action
                          title="Mark Selection Fuzzy"
                          onAction={() => batch("fuzzy")}
                        />
                        <Action
                          title="Mark Selection Know"
                          onAction={() => batch("known")}
                        />
                        <Action
                          title="Add Selection to Confusion Group"
                          shortcut={{ modifiers: ["cmd", "shift"], key: "g" }}
                          onAction={() => push(<AddToGroup ids={marked} />)}
                        />
                        <Action
                          title="Remove Selection from Practice"
                          shortcut={{ modifiers: ["cmd", "shift"], key: "t" }}
                          onAction={() => batch("remove")}
                        />
                        <Action
                          title={
                            archived ? "Restore Selection" : "Archive Selection"
                          }
                          onAction={() => batch("archive")}
                        />
                        <Action
                          title="Clear Selection"
                          shortcut={Keyboard.Shortcut.Common.Copy}
                          onAction={() => {
                            setMarked([]);
                            setRangeStart(undefined);
                          }}
                        />
                      </>
                    )}
                  </ActionPanel.Section>
                  <Action
                    title="Filters"
                    icon={Icon.Filter}
                    shortcut={{ modifiers: ["cmd"], key: "f" }}
                    onAction={() =>
                      push(
                        <FilterForm
                          initial={filter}
                          onSave={setFilter}
                          library={lib}
                          collectionId={collectionId}
                          onCollectionChange={(id) => {
                            if (id !== collectionId) {
                              setProcessing(false);
                              setMarked([]);
                            }
                            setCollectionId(id);
                          }}
                        />,
                      )
                    }
                  />
                  <Action
                    title={showIPA ? "Hide IPA" : "Show IPA"}
                    onAction={() => setShowIPA((x) => !x)}
                  />
                  {preferences().languageMode !== "en-only" && (
                    <Action
                      title={
                        showEnglish
                          ? "Hide English Meanings"
                          : "Show English Meanings"
                      }
                      onAction={toggleEnglish}
                    />
                  )}
                  {sort === "random" && (
                    <Action
                      title="Shuffle Again"
                      onAction={() => {
                        random.current = new Map(
                          lib.words.map((w) => [w.id, Math.random()]),
                        );
                        setShuffle((x) => x + 1);
                      }}
                    />
                  )}
                  <Action
                    title="Import Vocabulary"
                    onAction={() =>
                      push(<ImportVocabulary onImported={safeRefresh} />)
                    }
                  />
                  <Action
                    title="Refresh"
                    shortcut={Keyboard.Shortcut.Common.Refresh}
                    onAction={safeRefresh}
                  />
                </ActionPanel>
              ) : undefined
            }
          />
        ))}
      </List.Section>
    </List>
  );
}
function FilterForm({
  initial,
  onSave,
  library,
  collectionId,
  onCollectionChange,
}: {
  initial: Filters;
  library: Library;
  collectionId: string;
  onCollectionChange: (id: string) => void;
  onSave: (v: Filters) => void;
}) {
  const { pop } = useNavigation();
  const [entryType, setEntryType] = useState(initial.entryType ?? "all");
  const options: Record<keyof Filters, string[][]> = {
    entryType: [
      ["all", "All"],
      ["word", "Words Only"],
      ["expression", "Expressions Only"],
    ],
    pos: [
      ["all", "All"],
      ["noun", "Nouns"],
      ["verb", "Verbs"],
      ["adjective", "Adjectives"],
      ["adverb", "Adverbs"],
    ],
    familiarity: [
      ["all", "All"],
      ["unmarked", "No Status"],
      ["fuzzy", "Fuzzy"],
      ["known", "Know"],
    ],
    practice: [
      ["all", "All"],
      ["included", "In Practice"],
      ["excluded", "Not in Practice"],
    ],
  };
  return (
    <Form
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Apply Filters"
            onSubmit={(v: Filters & { collection: string[] }) => {
              onCollectionChange(collectionSelectionKey(v.collection));
              onSave({
                entryType,
                pos: entryType === "expression" ? initial.pos : v.pos,
                familiarity: v.familiarity,
                practice: v.practice,
              });
              pop();
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TagPicker
        id="collection"
        title="Collections"
        defaultValue={collectionSelectionIds(collectionId)}
        info="Match any selected collection. Leave empty for all words."
      >
        {collections(library).map((c) => (
          <Form.TagPicker.Item key={c.id} value={c.id} title={c.name} />
        ))}
      </Form.TagPicker>
      {(Object.keys(options) as (keyof Filters)[])
        .filter((k) => k !== "pos" || entryType !== "expression")
        .map((k) => (
          <Form.Dropdown
            key={k}
            id={k}
            title={k === "entryType" ? "Entry Type" : k}
            onChange={k === "entryType" ? setEntryType : undefined}
            defaultValue={initial[k] ?? "all"}
          >
            {options[k].map(([value, title]) => (
              <Form.Dropdown.Item key={value} value={value} title={title} />
            ))}
          </Form.Dropdown>
        ))}
    </Form>
  );
}
