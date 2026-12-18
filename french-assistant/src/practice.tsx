import { ModelAction } from "./ai/model-actions";
import {
  Action,
  ActionPanel,
  confirmAlert,
  Icon,
  List,
  LocalStorage,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { Fragment, useEffect, useRef, useState } from "react";
import { Grade } from "ts-fsrs";
import {
  prepareChoice,
  preparedChoices,
  readChoiceMaterial,
} from "./ai/choice-preparation";
import { formatPracticeTime } from "./core/practice-time";
import { usePracticeTime } from "./use-practice-time";
import { StudyWord } from "./ai/study-examples";
import { AnalyzePracticeExample } from "./components/analyze-practice-example";
import { usePracticeExample } from "./use-practice-example";
import { choiceSense } from "./core/reinforcement";
import { AIWordActions } from "./ai/workflow";
import { RelatedConfusionGroups } from "./components/related-confusion-groups";
import { ReinforcementQuestion } from "./components/reinforcement-question";
import { NormalizePronominalSpellingAction } from "./components/pronominal-normalization";
import {
  Choice,
  defaultMultipleChoiceSettings,
  eligibleReinforcements,
  type MultipleChoiceSettings,
  ReinforcementState,
  reinforcementState,
  reinforceAfterRecall,
  reinforceAfterChoice,
  choicesFromPool,
} from "./core/reinforcement";
import {
  practiceLayoutKey,
  optionalMeaningSpelling,
  meaningRevealRow,
  practiceListRow,
  supportsDelayedPronunciation,
} from "./core/practice-view";
import { PracticeSource } from "./components/practice-source";
import { ManageCollections } from "./components/collections";
import {
  collectionSelectionLabel,
  collectionWordIds,
} from "./core/collections";
import { useLocalStorage, usePromise } from "@raycast/utils";
import {
  countReadyDueCards,
  dailySummary,
  defaultNewCardPlacement,
  emptyDailyUsage,
  limitDailyQueue,
  newCardPlacements,
  type NewCardPlacement,
} from "./core/daily-limits";
import { DailyLimits } from "./components/daily-limits";
import {
  compactCopyQueue,
  nextPracticeIndex,
  practiceWindow,
  SessionResult,
  sessionRatingLabels,
} from "./core/copy-session";
import {
  checkAnswer,
  Question,
  practiceSourceQuestions,
  newCardOrders,
  type NewCardOrder,
  recallIntervalPreview,
  formatReviewDelay,
  shouldAutoSubmit,
  practiceSpeechTexts,
} from "./core/learning";
import { speechWord, Mode, Word, Library } from "./core/model";
import { autoBackup, preferences, report, store, useLibrary } from "./runtime";
import { prepareSpeech, speakTexts, speakWord, stopSpeech } from "./speech";
import { escapeMD } from "./components/word";
import { contentAccessories } from "./components/content-status";
import { useChatPresence } from "./ai/use-chat-presence";
import {
  translations,
  sessionTranslationLanguage,
  spellingMarkdown,
  spellingDiff,
} from "./core/presentation";
import {
  modeSettings,
  toggleAutoSpeak,
  practiceSourceFilters,
} from "./core/practice-settings";
export default function Practice() {
  return <PracticeMenu />;
}
const familiarityRatingKey = "meaning-update-familiarity-from-rating";
const familiarityRatingListeners = new Set<() => void>();
let savingFamiliarityRating = false;

function useFamiliarityRating() {
  const {
    data: enabled,
    isLoading,
    revalidate,
  } = usePromise(
    async () =>
      (await LocalStorage.getItem<string>(familiarityRatingKey)) === "true",
  );
  useEffect(() => {
    familiarityRatingListeners.add(revalidate);
    return () => {
      familiarityRatingListeners.delete(revalidate);
    };
  }, [revalidate]);

  async function toggle() {
    if (isLoading || enabled === undefined || savingFamiliarityRating) return;
    savingFamiliarityRating = true;
    try {
      await LocalStorage.setItem(
        familiarityRatingKey,
        JSON.stringify(!enabled),
      );
      for (const listener of familiarityRatingListeners) listener();
    } catch (error) {
      await report(error);
    } finally {
      savingFamiliarityRating = false;
    }
  }

  return { enabled, isLoading, toggle };
}

function FamiliarityRatingAction({
  enabled,
  onAction,
}: {
  enabled: boolean;
  onAction: () => void | Promise<void>;
}) {
  return (
    <Action
      title={
        enabled
          ? "Disable Update Familiarity from Rating"
          : "Enable Update Familiarity from Rating"
      }
      onAction={onAction}
    />
  );
}

type NewCardPreferences = {
  newOrder?: NewCardOrder;
  placement?: NewCardPlacement;
  prioritizeIndividuallyAdded?: boolean;
};

export function PracticeMenu({ wordIds }: { wordIds?: string[] }) {
  const { lib, daily, loading, refresh } = useLibrary(true, true),
    { push } = useNavigation();
  const { data: practiceTime, revalidate: refreshPracticeTime } = usePromise(
    () => store.practiceTimeTotals(),
  );
  const { data: choiceDetails, revalidate: refreshChoiceDetails } = usePromise(
    async (libraryId: string) => {
      const [saved, legacy, ai, pending] = await Promise.all([
        LocalStorage.getItem<string>("meaning-multiple-choice-settings"),
        LocalStorage.getItem<string>("meaning-mix-multiple-choice"),
        LocalStorage.getItem<string>("meaning-ai-multiple-choice"),
        store.pendingPracticeChoices(libraryId),
      ]);
      const settings: MultipleChoiceSettings = saved
        ? JSON.parse(saved)
        : legacy === "false"
          ? { again: 0, hard: 0 }
          : defaultMultipleChoiceSettings;
      return {
        settings,
        ai: ai === "true",
        pending:
          settings.again || settings.hard
            ? pending
            : { questions: 0, words: 0 },
      };
    },
    [lib.libraryId],
  );
  const familiarityRating = useFamiliarityRating();
  const practiceWordIds = wordIds;
  const [all, setAll] = useState(false);
  const {
    value: newCardPreferences = {},
    setValue: setNewCardPreferences,
    isLoading: loadingNewCardPreferences,
  } = useLocalStorage<Partial<Record<Mode, NewCardPreferences>>>(
    "practice-new-card-preferences",
    {},
  );
  const savingNewCardPreferences = useRef(false);

  async function updateNewCardPreferences(
    mode: Mode,
    change: NewCardPreferences,
  ) {
    if (loadingNewCardPreferences || savingNewCardPreferences.current) return;
    savingNewCardPreferences.current = true;
    try {
      await setNewCardPreferences({
        ...newCardPreferences,
        [mode]: { ...newCardPreferences[mode], ...change },
      });
    } finally {
      savingNewCardPreferences.current = false;
    }
  }
  const modes: {
    mode: Mode;
    title: string;
    description: string;
    icon: Icon;
  }[] = [
    {
      mode: "copy",
      title: "Copy Spelling",
      description:
        "See the word and type it. Does not change recall scheduling.",
      icon: Icon.Pencil,
    },
    {
      mode: "meaning",
      title: "Recall Meaning",
      description: "Reveal the meanings, then grade your recall.",
      icon: Icon.Book,
    },
    {
      mode: "spelling",
      title: "Recall Spelling",
      description: "Type the French word from its translations.",
      icon: Icon.Text,
    },
    {
      mode: "gender",
      title: "Noun Gender",
      description:
        "Choose masculine or feminine; ambiguous senses are excluded.",
      icon: Icon.TwoPeople,
    },
  ];
  return (
    <List
      isLoading={loading || loadingNewCardPreferences}
      isShowingDetail
      navigationTitle="Practice Vocabulary"
      searchBarAccessory={
        <List.Dropdown
          tooltip="Practice Scope"
          value={all ? "all" : "due"}
          onChange={(v) => setAll(v === "all")}
        >
          <List.Dropdown.Item value="due" title="Due and New" />
          <List.Dropdown.Item
            value="all"
            title="All Included Words (Extra Practice)"
          />
        </List.Dropdown>
      }
    >
      <List.Section
        title={`${lib.words.filter((w) => w.practice && !w.archived && (!practiceWordIds || practiceWordIds.includes(w.id))).length} active entries included`}
      >
        {modes.map((m) => {
          const filters = practiceSourceFilters(modeSettings(lib, m.mode));
          const collectionId = filters.collectionId;
          const collectionLabel = collectionSelectionLabel(lib, collectionId);
          const { candidates, newCount, dueCount, totalCount } =
            practiceSourceQuestions(
              lib,
              m.mode,
              all,
              practiceWordIds,
              undefined,
            );
          const modePreferences = newCardPreferences[m.mode];
          const newOrder = modePreferences?.newOrder ?? "import";
          const prioritizeIndividuallyAdded =
            modePreferences?.prioritizeIndividuallyAdded ?? true;
          const placement =
            modePreferences?.placement ?? defaultNewCardPlacement;
          const newOrderTitle = newCardOrders.find(
            (option) => option.value === newOrder,
          )!.title;
          const placementTitle = newCardPlacements.find(
            (option) => option.value === placement,
          )!.title;
          const usage = daily?.get(m.mode) ?? emptyDailyUsage(lib, m.mode);
          const queue = limitDailyQueue(
            lib,
            m.mode,
            candidates,
            undefined,
            usage,
            {
              newOrder: newOrder === "random" ? "import" : newOrder,
              placement,
              extraPractice: all,
              prioritizeIndividuallyAdded,
            },
          );
          const autoPronunciation = modeSettings(lib, m.mode).autoSpeak
            ? "On"
            : "Off";
          const partOfSpeech =
            filters.entryType === "expression"
              ? "—"
              : {
                  all: "All",
                  noun: "Nouns",
                  verb: "Verbs",
                  adjective: "Adjectives",
                  adverb: "Adverbs",
                }[filters.pos];
          const familiarity = {
            all: "All",
            unmarked: "No Status",
            fuzzy: "Fuzzy",
            known: "Know",
          }[filters.familiarity];
          const time = practiceTime?.[m.mode];
          const timeLabel = practiceTime
            ? `${formatPracticeTime(time?.todayMs ?? 0)} / ${formatPracticeTime(time?.totalMs ?? 0)}`
            : "—";
          const today =
            m.mode === "copy"
              ? `| Total | Practice Time |\n| :---: | :---: |\n| ${totalCount} | ${timeLabel} |`
              : dailySummary(
                  usage,
                  newCount,
                  dueCount,
                  totalCount,
                  timeLabel,
                  m.mode === "meaning"
                    ? (choiceDetails?.pending ?? "—")
                    : undefined,
                );
          const source = [
            ...(m.mode === "meaning"
              ? [
                  `Entry Type · ${filters.entryType === "expression" ? "Expressions Only" : filters.entryType === "word" ? "Words Only" : "All"}\n`,
                ]
              : []),
            "| Collections | Part of speech | Familiarity |",
            "| :---: | :---: | :---: |",
            `| ${escapeMD(collectionLabel.replace(/[\r\n]+/g, " "))} | ${partOfSpeech} | ${familiarity} |`,
          ].join("\n");
          const settings = ["| Setting | Value |", "| :---: | :---: |"];
          if (m.mode !== "copy") {
            settings.push(
              "| Review order | Scheduled Order |",
              `| New card order | ${newOrderTitle} |`,
              `| New card placement | ${placementTitle} |`,
              `| Prioritize individually added new cards | ${prioritizeIndividuallyAdded ? "On" : "Off"} |`,
            );
          }
          settings.push(`| Auto pronunciation | ${autoPronunciation} |`);
          if (m.mode === "meaning") {
            const status =
              familiarityRating.enabled === undefined
                ? "—"
                : familiarityRating.enabled
                  ? "On"
                  : "Off";
            settings.push(`| Update familiarity from rating | ${status} |`);
          }
          const details = [`# ${m.title}`, m.description, today];
          if (all && m.mode !== "copy") {
            details.push(
              "Extra practice includes all cards in scope. Daily limits and due dates are bypassed. Answers still update FSRS.",
            );
          }
          details.push(source, settings.join("\n"));
          if (m.mode === "meaning" && choiceDetails) {
            const { settings, ai } = choiceDetails;
            details.push(
              [
                "| Multiple Choice Settings | Again | Hard |",
                "| :---: | :---: | :---: |",
                `| AI assistance: ${ai ? "On" : "Off"} | ${settings.again} | ${settings.hard} |`,
              ].join("\n"),
            );
          }
          return (
            <List.Item
              key={m.mode}
              title={m.title}
              icon={m.icon}
              accessories={[
                {
                  text: `${queue.length} cards`,
                  tooltip:
                    "Cards eligible for a new session, including cards due again today",
                },
              ]}
              detail={<List.Item.Detail markdown={details.join("\n\n")} />}
              actions={
                <ActionPanel>
                  <Action
                    title="Start Practice"
                    icon={Icon.Play}
                    onAction={() => {
                      if (
                        m.mode !== "copy" &&
                        (loadingNewCardPreferences ||
                          savingNewCardPreferences.current)
                      )
                        return;
                      if (!queue.length && m.mode === "copy") {
                        void showToast({
                          style: Toast.Style.Failure,
                          title: "No eligible cards",
                          message:
                            "Check exclusions in Browse, gender/variant fields, or choose All Included Words.",
                        });
                        return;
                      }
                      const sessionQueue =
                        newOrder === "random"
                          ? limitDailyQueue(
                              lib,
                              m.mode,
                              candidates,
                              undefined,
                              usage,
                              {
                                newOrder,
                                placement,
                                extraPractice: all,
                                prioritizeIndividuallyAdded,
                              },
                            )
                          : queue;
                      push(
                        <PracticeSession
                          queue={sessionQueue}
                          extraPractice={all}
                          library={lib}
                          collectionId={collectionId}
                          mode={m.mode}
                          autoSpeak={modeSettings(lib, m.mode).autoSpeak}
                          onFinished={async (completed) => {
                            if (!completed || m.mode === "copy")
                              return refresh();
                            let due: number | undefined;
                            await refresh(({ lib: latest, daily }) => {
                              const usage = daily?.get(m.mode);
                              if (!usage || latest.libraryId !== lib.libraryId)
                                return;
                              due = countReadyDueCards(
                                latest,
                                m.mode,
                                usage,
                                practiceWordIds,
                                all,
                              );
                            });
                            return due;
                          }}
                          onPracticeTimeSaved={refreshPracticeTime}
                        />,
                        () => {
                          void refreshChoiceDetails();
                        },
                      );
                    }}
                  />
                  {m.mode === "meaning" &&
                    familiarityRating.enabled !== undefined && (
                      <FamiliarityRatingAction
                        enabled={familiarityRating.enabled}
                        onAction={familiarityRating.toggle}
                      />
                    )}
                  <Action
                    title="Manage Collections"
                    onAction={() =>
                      push(<ManageCollections onChanged={refresh} />)
                    }
                  />
                  {m.mode !== "copy" && (
                    <Action
                      title="Daily Limits"
                      onAction={() =>
                        push(
                          <DailyLimits
                            library={lib}
                            mode={m.mode}
                            refresh={refresh}
                          />,
                        )
                      }
                    />
                  )}
                  <Action
                    title="Practice Source"
                    onAction={() =>
                      push(
                        <PracticeSource
                          library={lib}
                          mode={m.mode}
                          refresh={refresh}
                        />,
                      )
                    }
                  />
                  {m.mode !== "copy" && (
                    <>
                      <ActionPanel.Submenu
                        title={`New Card Order: ${newOrderTitle}`}
                      >
                        {newCardOrders.map((option) => (
                          <Action
                            key={option.value}
                            title={option.title}
                            onAction={() =>
                              updateNewCardPreferences(m.mode, {
                                newOrder: option.value,
                              })
                            }
                          />
                        ))}
                      </ActionPanel.Submenu>
                      <Action
                        title={
                          prioritizeIndividuallyAdded
                            ? "Disable Priority for Individually Added New Cards"
                            : "Enable Priority for Individually Added New Cards"
                        }
                        onAction={() =>
                          updateNewCardPreferences(m.mode, {
                            prioritizeIndividuallyAdded:
                              !prioritizeIndividuallyAdded,
                          })
                        }
                      />
                      <ActionPanel.Submenu
                        title={`New Card Placement: ${placementTitle}`}
                      >
                        {newCardPlacements.map((option) => (
                          <Action
                            key={option.value}
                            title={option.title}
                            onAction={() =>
                              updateNewCardPreferences(m.mode, {
                                placement: option.value,
                              })
                            }
                          />
                        ))}
                      </ActionPanel.Submenu>
                    </>
                  )}
                  <Action
                    title={
                      modeSettings(lib, m.mode).autoSpeak
                        ? "Disable Auto Pronunciation"
                        : "Enable Auto Pronunciation"
                    }
                    onAction={async () => {
                      try {
                        await store.mutate((l) => toggleAutoSpeak(l, m.mode));
                        await refresh();
                        void autoBackup();
                      } catch (e) {
                        await report(e);
                      }
                    }}
                  />
                  <Action
                    title="Refresh"
                    onAction={async () => {
                      await Promise.all([
                        refresh(),
                        refreshPracticeTime(),
                        refreshChoiceDetails(),
                      ]);
                    }}
                  />
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>
    </List>
  );
}
type CopyProgress = {
  libraryId: string;
  queue: Question[];
  index: number;
  saved: string[];
  results: SessionResult[];
  answer: string;
  revealed: boolean;
};
type SessionProps = {
  collectionId?: string;
  mode?: Mode;
  extraPractice?: boolean;
  library?: Library;
  queue: Question[];
  manageWords?: boolean;
  autoSpeak: boolean;
  onFinished: (completed?: boolean) => Promise<number | void>;
  onPracticeTimeSaved?: () => void;
};
export function PracticeSession(props: SessionProps) {
  const mode = props.mode ?? props.queue[0]?.mode ?? "copy";
  const entryFilter =
    mode === "meaning" && props.library
      ? (practiceSourceFilters(modeSettings(props.library, mode)).entryType ??
        "all")
      : "all";
  const sessionKey =
    (mode === "copy" ? "copy-spelling-session" : `practice-session-${mode}`) +
    (entryFilter === "all" ? "" : "-type-" + entryFilter) +
    (props.collectionId ? `-collection-${props.collectionId}` : "");
  const [ready, setReady] = useState(false);
  const [progress, setProgress] = useState<CopyProgress>();
  const [choice, setChoice] = useState<"resume" | "new">();
  const [libraryId, setLibraryId] = useState("");
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [speakAfterSubmit, setSpeakAfterSubmit] = useState(false);
  const [advanceAfterCorrect, setAdvanceAfterCorrect] = useState(true);
  useEffect(() => {
    let active = true;
    void (async () => {
      const setting = await LocalStorage.getItem<boolean>(
        `auto-advance-${props.queue[0]?.mode}`,
      );
      if (active) setAutoAdvance(setting ?? false);
      const timing = await LocalStorage.getItem<boolean>(
        `speak-after-submit-${props.queue[0]?.mode}`,
      );
      if (active) setSpeakAfterSubmit(timing ?? false);
      const advance = await LocalStorage.getItem<boolean>(
        `advance-after-correct-${props.queue[0]?.mode}`,
      );
      if (active) setAdvanceAfterCorrect(advance ?? true);
      {
        const lib = props.library ?? (await store.load(false));
        if (active) setLibraryId(lib.libraryId);
        const stored = await store.getMeta<
          CopyProgress & { queue: (Question & { wordId?: string })[] }
        >(sessionKey);
        if (
          stored?.libraryId === lib.libraryId &&
          stored.index < stored.queue.length
        ) {
          const words = new Map(lib.words.map((w) => [w.id, w]));
          const hydrate = (q: Question & { wordId?: string }) => {
            const word = words.get(q.wordId ?? q.word?.id);
            const sense =
              mode === "gender"
                ? word?.senses.find((s) => `${word.id}:gender:${s.id}` === q.id)
                : word?.senses[0];
            return word && sense
              ? {
                  ...q,
                  word,
                  sense,
                  mode,
                  due: 0,
                }
              : undefined;
          };
          const completed = stored.queue.slice(0, stored.index).flatMap((q) => {
            const item = hydrate(q);
            return item ? [item] : [];
          });
          const collectionMembers = props.collectionId
            ? new Set(collectionWordIds(lib, props.collectionId))
            : undefined;
          const reps = new Map(
            lib.cards
              .filter((c) => c.mode === "meaning")
              .map((c) => [c.id, Number(c.card.reps ?? 0)]),
          );
          const remaining = stored.queue.slice(stored.index).flatMap((q) => {
            const item = hydrate(q);
            return item &&
              (!collectionMembers || collectionMembers.has(item.word.id)) &&
              (mode === "meaning"
                ? (entryFilter === "all" ||
                    (item.word.entryType ?? "word") === entryFilter) &&
                  (q.meaningReps === undefined ||
                    (reps.get(item.id) ?? 0) === q.meaningReps)
                : item.word.entryType !== "expression") &&
              !item.word.archived &&
              item.word.practice &&
              (mode === "gender"
                ? item.sense.gender === item.expected &&
                  ["m", "f"].includes(item.expected)
                : (item.word.entryType === "expression"
                    ? item.word.word
                    : speechWord(item.word)) === item.expected)
              ? [item]
              : [];
          });
          const ordered =
            mode === "copy"
              ? [
                  ...remaining.filter((q) => q.word.familiarity !== "known"),
                  ...remaining.filter((q) => q.word.familiarity === "known"),
                ]
              : remaining;
          const sameQuestion =
            ordered[0]?.id === stored.queue[stored.index]?.id;
          if (active && ordered.length)
            setProgress({
              ...stored,
              index: completed.length,
              queue: [...completed, ...ordered],
              answer: sameQuestion ? stored.answer : "",
              revealed: sameQuestion && stored.revealed,
            });
        }
      }
      if (active) setReady(true);
    })().catch(async (error) => {
      await report(error);
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, []);
  if (!ready)
    return (
      <List
        isLoading
        navigationTitle={
          mode === "copy"
            ? "Copy Spelling"
            : mode === "meaning"
              ? "Recall Meaning"
              : mode === "spelling"
                ? "Recall Spelling"
                : "Noun Gender"
        }
      />
    );
  if (progress && !choice)
    return (
      <List
        isLoading={!ready}
        isShowingDetail
        navigationTitle={
          mode === "copy"
            ? "Copy Spelling"
            : mode === "meaning"
              ? "Recall Meaning"
              : mode === "spelling"
                ? "Recall Spelling"
                : "Noun Gender"
        }
      >
        {progress && (
          <List.Item
            title="Resume Session"
            subtitle={`${progress.index} / ${progress.queue.length} completed`}
            detail={
              <List.Item.Detail markdown="Continue the saved queue and progress." />
            }
            actions={
              <ActionPanel>
                <Action
                  title="Resume Session"
                  onAction={() => setChoice("resume")}
                />
              </ActionPanel>
            }
          />
        )}
        <List.Item
          title="Start New Session"
          detail={
            <List.Item.Detail
              markdown={
                ready
                  ? "Start with the current word order and filters. This replaces saved progress."
                  : "Loading saved progress…"
              }
            />
          }
          actions={
            <ActionPanel>
              <Action
                title="Start New Session"
                onAction={async () => {
                  if (!ready) return;
                  if (
                    progress &&
                    !(await confirmAlert({
                      title: "Replace saved practice progress?",
                      primaryAction: { title: "Start New Session" },
                    }))
                  )
                    return;
                  if (!props.queue.length) {
                    await showToast({
                      style: Toast.Style.Failure,
                      title: "No eligible cards",
                      message:
                        "Choose All Included Words or change Practice Source to start a new session.",
                    });
                    return;
                  }
                  setProgress(undefined);
                  setChoice("new");
                }}
              />
            </ActionPanel>
          }
        />
      </List>
    );
  if (!props.queue.length && choice !== "resume")
    return (
      <List navigationTitle="Practice">
        <List.EmptyView
          title="No eligible cards"
          description="Choose All Included Words or change Practice Source."
        />
      </List>
    );
  return ready ? (
    <ActivePracticeSession
      {...props}
      queue={choice === "resume" ? progress!.queue : props.queue}
      initialProgress={choice === "resume" ? progress : undefined}
      sessionLibraryId={libraryId}
      sessionKey={sessionKey}
      extraPractice={choice === "resume" ? false : props.extraPractice}
      initialAutoAdvance={autoAdvance}
      initialSpeakAfterSubmit={speakAfterSubmit}
      initialAdvanceAfterCorrect={advanceAfterCorrect}
    />
  ) : (
    <List isLoading />
  );
}
function ActivePracticeSession({
  queue,
  autoSpeak: initialAutoSpeak,
  manageWords = true,
  initialProgress,
  sessionLibraryId,
  sessionKey,
  extraPractice = false,
  initialAutoAdvance,
  initialSpeakAfterSubmit,
  initialAdvanceAfterCorrect,
  onFinished,
  onPracticeTimeSaved,
}: {
  queue: Question[];
  initialProgress?: CopyProgress;
  sessionLibraryId: string;
  sessionKey: string;
  extraPractice?: boolean;
  initialAutoAdvance: boolean;
  initialSpeakAfterSubmit: boolean;
  initialAdvanceAfterCorrect: boolean;
  manageWords?: boolean;
  autoSpeak: boolean;
  onFinished: (completed?: boolean) => Promise<number | void>;
  onPracticeTimeSaved?: () => void;
}) {
  const practiceTime = usePracticeTime(queue[0].mode, onPracticeTimeSaved);
  const [index, setIndex] = useState(initialProgress?.index ?? 0),
    [answer, setAnswer] = useState(initialProgress?.answer ?? ""),
    [revealed, setRevealed] = useState(initialProgress?.revealed ?? false),
    [busy, setBusy] = useState(false),
    [results, setResults] = useState<SessionResult[]>(
      initialProgress?.results ?? [],
    ),
    [selected, setSelected] = useState<string>();
  const [remainingDue, setRemainingDue] = useState<number>();
  const initialQuestionId = useRef(initialProgress ? undefined : queue[0]?.id);
  const initialSelectionPending = useRef(!!initialQuestionId.current);
  const [initialRowsPending, setInitialRowsPending] = useState(
    !!initialQuestionId.current,
  );
  useEffect(() => {
    if (initialQuestionId.current) setSelected(initialQuestionId.current);
  }, []);
  const { value: savedListLayout = false, setValue: setListLayout } =
    useLocalStorage<boolean>(practiceLayoutKey(queue[0].mode), false);
  const [wordUpdates, setWordUpdates] = useState<Record<string, Word>>({});
  const [autoSpeak, setAutoSpeak] = useState(initialAutoSpeak);
  const [autoAdvance, setAutoAdvance] = useState(initialAutoAdvance);
  const [speakAfterSubmit, setSpeakAfterSubmit] = useState(
    initialSpeakAfterSubmit,
  );
  const [advanceAfterCorrect, setAdvanceAfterCorrect] = useState(
    initialAdvanceAfterCorrect,
  );
  const correctAdvanceLock = useRef(false);
  const toggleCorrectAdvance = async () => {
    if (correctAdvanceLock.current || working.current || ending.current) return;
    correctAdvanceLock.current = true;
    try {
      const next = !advanceAfterCorrect;
      await LocalStorage.setItem(
        `advance-after-correct-${queue[0].mode}`,
        next,
      );
      setAdvanceAfterCorrect(next);
    } catch (error) {
      await report(error);
    } finally {
      correctAdvanceLock.current = false;
    }
  };
  const timingLock = useRef(false);
  const spokenSubmissions = useRef(new Set<string>());
  const toggleSpeechTiming = async () => {
    if (timingLock.current || working.current || ending.current) return;
    timingLock.current = true;
    try {
      const next = !speakAfterSubmit;
      await LocalStorage.setItem(`speak-after-submit-${queue[0].mode}`, next);
      setSpeakAfterSubmit(next);
    } catch (error) {
      await report(error);
    } finally {
      timingLock.current = false;
    }
  };
  const {
    value: savedCopyEnglish,
    setValue: setCopyEnglish,
    isLoading: englishLoading,
  } = useLocalStorage<boolean>(
    `${queue[0].mode === "copy" ? "copy-spelling" : `practice-${queue[0].mode}`}-english-visible-v2-${preferences().languageMode ?? "zh-first"}`,
    preferences().languageMode !== "zh-only",
  );
  const showEnglish =
    savedCopyEnglish ?? preferences().languageMode !== "zh-only";
  const toggleEnglish = async () => {
    if (englishLoading) return;
    try {
      await setCopyEnglish(!showEnglish);
    } catch (error) {
      await report(error);
    }
  };
  const togglingAdvance = useRef(false);
  const toggleAutoAdvance = async () => {
    if (togglingAdvance.current) return;
    togglingAdvance.current = true;
    try {
      const enabled = !autoAdvance;
      await LocalStorage.setItem(`auto-advance-${queue[0].mode}`, enabled);
      setAutoAdvance(enabled);
    } catch (error) {
      await report(error);
    } finally {
      togglingAdvance.current = false;
    }
  };
  const togglingAudio = useRef(false);
  const togglePronunciation = async () => {
    if (togglingAudio.current || ending.current) return;
    togglingAudio.current = true;
    try {
      let enabled = autoSpeak;
      await store.updateSettings(sessionLibraryId, (l) => {
        enabled = toggleAutoSpeak(l, queue[0].mode);
      });
      setAutoSpeak(enabled);
      void autoBackup();
    } catch (e) {
      await report(e);
    } finally {
      togglingAudio.current = false;
    }
  };
  const { value: legacyMixChoices, isLoading: loadingLegacyChoices } =
    useLocalStorage<boolean>("meaning-mix-multiple-choice");
  const {
    value: savedChoices,
    setValue: setChoiceSettings,
    isLoading: loadingChoices,
  } = useLocalStorage<MultipleChoiceSettings>(
    "meaning-multiple-choice-settings",
  );
  const choiceSettings =
    savedChoices ??
    (legacyMixChoices === false
      ? { again: 0, hard: 0 }
      : defaultMultipleChoiceSettings);
  const choicesEnabled = choiceSettings.again > 0 || choiceSettings.hard > 0;
  const {
    value: aiChoices = false,
    setValue: setAIChoices,
    isLoading: loadingAIChoices,
  } = useLocalStorage<boolean>("meaning-ai-multiple-choice", false);
  const preparation = useRef<AbortController | undefined>(undefined);
  const preparationCalls = useRef(0);
  const preparationChecks = useRef(new Set<string>());
  useEffect(
    () => () => {
      preparation.current?.abort();
    },
    [sessionLibraryId, aiChoices, choicesEnabled],
  );
  const warmChoices = (state: ReinforcementState, english: boolean) => {
    if (
      !aiChoices ||
      !choicesEnabled ||
      preparation.current ||
      hintRequest.current ||
      preparationCalls.current >= 2 ||
      preparationChecks.current.size >= 8 ||
      ending.current
    )
      return;
    const task = state.tasks.find(
      ({ wordId, delay }) =>
        delay > 0 && !preparationChecks.current.has(wordId),
    );
    if (!task) return;
    const controller = new AbortController();
    preparation.current = controller;
    void prepareChoice(
      () => {
        preparationChecks.current.add(task.wordId);
        return readChoiceMaterial(
          store,
          sessionLibraryId,
          task.wordId,
          english,
          true,
          controller.signal,
        );
      },
      () => {
        if (controller.signal.aborted || preparationCalls.current >= 2)
          return false;
        preparationCalls.current++;
        return true;
      },
      AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    )
      .catch(() => {
        // AI preparation never interrupts the local practice flow.
      })
      .finally(() => {
        if (preparation.current === controller) preparation.current = undefined;
      });
  };
  const {
    enabled: updateFamiliarityFromRating = false,
    isLoading: familiaritySettingLoading,
    toggle: toggleFamiliarityRating,
  } = useFamiliarityRating();
  const reinforcement = useRef<ReinforcementState | undefined>(undefined);
  const [challenge, setChallenge] = useState<{
    word: Word;
    choices: Choice[];
    aiAssisted: boolean;
    nextIndex: number;
  }>();
  const [revealedRow, setRevealedRow] =
    useState<ReturnType<typeof meaningRevealRow>>();
  const selectionEpoch = useRef(0);
  const renderedSelectionEpoch = selectionEpoch.current;
  const [pendingCount, setPendingCount] = useState(0);
  useEffect(() => {
    let active = true;
    void store
      .getMeta<ReinforcementState>("meaning-reinforcement")
      .then((state) => {
        if (active)
          setPendingCount(
            choicesEnabled && state?.libraryId === sessionLibraryId
              ? state.tasks.length
              : 0,
          );
      })
      .catch(report);
    return () => {
      active = false;
    };
  }, [sessionLibraryId, choicesEnabled]);
  const updateReinforcement = async (
    wordId: string,
    grade: Grade,
    nextIndex: number,
  ) => {
    if (!choicesEnabled) return;
    const previous = reinforcementState(
      { libraryId: sessionLibraryId },
      await store.getMeta<ReinforcementState>("meaning-reinforcement"),
    );
    const count =
      grade === 1
        ? choiceSettings.again
        : grade === 2
          ? choiceSettings.hard
          : undefined;
    const next = reinforceAfterRecall(previous, wordId, count);
    await store.setMeta("meaning-reinforcement", next);
    reinforcement.current = next;
    setPendingCount(next.tasks.length);
    const english = preferences().languageMode === "en-only";
    const eligible = eligibleReinforcements(next).slice(0, 3);
    for (const task of eligible) {
      const material = await readChoiceMaterial(
        store,
        sessionLibraryId,
        task.wordId,
        english,
        aiChoices,
      );
      if (!material) {
        // Avoid reopening candidate pages on every normal answer for an unbuildable question.
        task.delay = 3;
        continue;
      }
      const { word, pool } = material;
      const prepared = aiChoices ? await preparedChoices(material) : undefined;
      const choices = choicesFromPool(word, prepared ?? pool, english);
      if (!choices) {
        task.delay = 3;
        continue;
      }
      if (choices && !ending.current) {
        // Count spacing from presentation, even if the user leaves without answering.
        const presented = { ...next, gap: 0 };
        await store.setMeta("meaning-reinforcement", presented);
        reinforcement.current = presented;
        if (ending.current) return;
        warmChoices(presented, english);
        return { word, choices, aiAssisted: prepared !== undefined, nextIndex };
      }
    }
    if (eligible.some(({ delay }) => delay > 0))
      await store.setMeta("meaning-reinforcement", next);
    warmChoices(next, english);
  };
  const saved = useRef(new Set<string>(initialProgress?.saved));
  const resultLog = useRef(initialProgress?.results ?? []);
  const ratingLabels = sessionRatingLabels(results, [...saved.current]);
  const progressWrites = useRef<Promise<unknown>>(Promise.resolve());
  const persistProgress = (nextIndex: number, text = "", shown = false) => {
    const snapshot = {
      queue: compactCopyQueue(queue),
      index: nextIndex,
      saved: [...saved.current],
      results: [...resultLog.current],
      answer: text,
      revealed: shown,
    };
    progressWrites.current = progressWrites.current
      .catch(() => {})
      .then(async () => {
        await store.setMeta(
          sessionKey,
          nextIndex >= queue.length
            ? null
            : { ...snapshot, libraryId: sessionLibraryId },
        );
      });
    return progressWrites.current;
  };
  useEffect(() => {
    void persistProgress(
      initialProgress?.index ?? 0,
      initialProgress?.answer,
      initialProgress?.revealed,
    ).catch(report);
  }, []);
  const pending = useRef<Promise<unknown>>(Promise.resolve());
  const ending = useRef(false);
  const working = useRef(false),
    { push, pop } = useNavigation();
  const window = practiceWindow(index, queue.length);
  const chatPresence = useChatPresence(
    sessionLibraryId,
    challenge
      ? []
      : queue.slice(window.start, window.end).map(({ word }) => word.id),
  );
  const submissionVersion = useRef(0);
  const current = queue[index];
  const hints = usePracticeExample(current?.id, sessionLibraryId);
  const hint = hints.current?.example;
  const hintRequest = hints.request;
  const q =
    current && wordUpdates[current.word.id]
      ? { ...current, word: wordUpdates[current.word.id] }
      : current;
  const { data: intervalPreview } = usePromise(
    async (id: string) => {
      const entry = await store.getPracticeCard(id);
      return {
        id,
        text: recallIntervalPreview(entry?.card)
          .map(
            (option) => `${option.label} ${formatReviewDelay(option.delayMs)}`,
          )
          .join(" · "),
      };
    },
    [current?.id ?? ""],
    { execute: !!current && current.mode === "meaning" && revealed },
  );
  const done = index >= queue.length,
    copy = q?.mode === "copy";
  const updateCurrentWord = async (
    change: (word: Word) => void,
    skip = false,
  ) => {
    if (!q || working.current || ending.current) return;
    working.current = true;
    setBusy(true);
    try {
      let updated: Word | undefined;
      pending.current = store.updateWord(q.word.id, (word) => {
        change(word);
        updated = structuredClone(word);
      });
      await pending.current;
      if (updated)
        setWordUpdates((previous) => ({ ...previous, [q.word.id]: updated! }));
      if (skip) {
        submissionVersion.current++;
        const nextIndex = nextPracticeIndex(queue, index + 1, {
          ...wordUpdates,
          ...(updated ? { [q.word.id]: updated } : {}),
        });
        await persistProgress(nextIndex);
        stopSpeech();
        setIndex(nextIndex);
        setSelected(queue[nextIndex]?.id);
        setAnswer("");
        setRevealed(false);
      }
      void autoBackup();
    } catch (error) {
      await report(error);
    } finally {
      pending.current = Promise.resolve();
      working.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    stopSpeech();
    if (q && autoSpeak && !challenge) {
      if (
        speakAfterSubmit &&
        supportsDelayedPronunciation(q.mode) &&
        !(q.mode === "meaning" && revealed)
      ) {
        prepareSpeech(practiceSpeechTexts(q, true));
      } else {
        void speakTexts(practiceSpeechTexts(q, revealed)).catch(report);
      }
    }
    return () => stopSpeech();
  }, [current, autoSpeak, speakAfterSubmit, challenge]);
  const finish = async () => {
    if (ending.current) return;
    ending.current = true;
    hintRequest.current?.abort();
    if (!done || challenge) practiceTime.pause();
    preparation.current?.abort();
    submissionVersion.current++;
    stopSpeech();
    try {
      await pending.current;
      await progressWrites.current;
      await practiceTime.flush();
      await autoBackup();
      await onFinished();
      pop();
    } catch (error) {
      await report(error);
    } finally {
      ending.current = false;
    }
  };
  const completeSession = async () => {
    await practiceTime.flush();
    await autoBackup();
    const due = await onFinished(true);
    if (typeof due === "number") setRemainingDue(due);
  };
  const advanceQuestion = (nextIndex: number) => {
    setIndex(nextIndex);
    setSelected(queue[nextIndex]?.id);
    setAnswer("");
    setRevealed(false);
    stopSpeech();
  };
  const submit = async (
    rating: Grade,
    explicitAnswer?: string,
    advance = true,
  ) => {
    if (
      !q ||
      challenge ||
      working.current ||
      ending.current ||
      (q.mode === "meaning" &&
        (familiaritySettingLoading ||
          savingFamiliarityRating ||
          loadingLegacyChoices ||
          loadingChoices))
    )
      return;
    practiceTime.record();
    hintRequest.current?.abort();
    working.current = true;
    setBusy(true);
    const version = ++submissionVersion.current;
    const value = explicitAnswer ?? answer;
    const checked = checkAnswer(value, q.expected);
    const correct = q.mode === "meaning" ? rating !== 1 : checked.correct;
    // Input errors cannot be scored Good/Easy, and copying never updates FSRS.
    const grade: Grade = q.mode !== "meaning" && !correct ? 1 : rating;
    try {
      const nextIndex = advance
        ? nextPracticeIndex(queue, index + 1, wordUpdates)
        : index;
      let presentedChoice: Awaited<ReturnType<typeof updateReinforcement>>;
      if (!saved.current.has(q.id)) {
        const save = store.savePracticeAnswer(sessionLibraryId, q, {
          rating: grade,
          answer: value,
          correct,
          extraPractice,
          expectedReps: q.meaningReps,
          updateMeaningFamiliarity: updateFamiliarityFromRating,
        });
        pending.current = save;
        const gradedWord = await save;
        pending.current = Promise.resolve();
        setWordUpdates((previous) => ({
          ...previous,
          [q.word.id]: gradedWord,
        }));
        void autoBackup();
        saved.current.add(q.id);
        resultLog.current = [
          ...resultLog.current,
          { correct, rating: grade, questionId: q.id },
        ];
        setResults(resultLog.current);
        if (q.mode === "meaning") {
          try {
            const update = updateReinforcement(q.word.id, grade, nextIndex);
            pending.current = update;
            try {
              presentedChoice = await update;
            } finally {
              pending.current = Promise.resolve();
            }
          } catch (error) {
            await report(error);
          }
        }
      }
      await persistProgress(nextIndex, advance ? "" : value, !advance);
      if (
        autoSpeak &&
        speakAfterSubmit &&
        (q.mode === "copy" || q.mode === "spelling") &&
        !spokenSubmissions.current.has(q.id)
      ) {
        spokenSubmissions.current.add(q.id);
        // Keep Enter available while audio loads or plays. A second submit cancels it.
        working.current = false;
        setBusy(false);
        try {
          await speakTexts(practiceSpeechTexts(q, true));
        } catch (error) {
          await report(error);
        }
      }
      if (version !== submissionVersion.current || ending.current) return;
      if (!advance) return;
      if (presentedChoice) {
        // Keep the parent on the row it actually displays until the child closes.
        selectionEpoch.current++;
        setChallenge(presentedChoice);
        return;
      }
      advanceQuestion(nextIndex);
      if (nextIndex === queue.length) await completeSession();
    } catch (e) {
      pending.current = Promise.resolve();
      await report(e);
    } finally {
      if (version === submissionVersion.current) {
        working.current = false;
        setBusy(false);
      }
    }
  };
  const openedChallenge = useRef<typeof challenge>(undefined);
  useEffect(() => {
    if (!challenge || busy || openedChallenge.current === challenge) return;
    openedChallenge.current = challenge;
    const sense = choiceSense(
      challenge.word,
      preferences().languageMode === "en-only",
    );
    const resumeQuestion = () => {
      selectionEpoch.current++;
      openedChallenge.current = undefined;
      setChallenge(undefined);
      advanceQuestion(challenge.nextIndex);
      if (challenge.nextIndex === queue.length)
        void completeSession().catch(report);
    };
    if (!sense) {
      resumeQuestion();
      return;
    }
    let endSession = false;
    push(
      <ReinforcementQuestion
        aiAssisted={challenge.aiAssisted}
        word={challenge.word.word}
        libraryId={sessionLibraryId}
        senseId={sense.id}
        onExampleActivity={practiceTime.record}
        onOpenAnalysis={() => {
          practiceTime.pause();
          stopSpeech();
        }}
        onSpeak={() => {
          practiceTime.record();
          return speakWord(challenge.word);
        }}
        correctId={challenge.word.id}
        onEnd={async () => {
          endSession = true;
          pop();
        }}
        choices={challenge.choices}
        onAnswer={() => {
          practiceTime.record();
          working.current = true;
          const save = (async () => {
            const state = reinforcement.current;
            if (!state) throw Error("Reinforcement state unavailable.");
            const next = reinforceAfterChoice(state, challenge.word.id);
            await store.setMeta("meaning-reinforcement", next);
            reinforcement.current = next;
            setPendingCount(next.tasks.length);
            if (autoSpeak) void speakWord(challenge.word).catch(report);
          })();
          pending.current = save;
          return save.finally(() => {
            pending.current = Promise.resolve();
            working.current = false;
          });
        }}
        onContinue={pop}
      />,
      () => {
        practiceTime.record();
        if (endSession) {
          openedChallenge.current = undefined;
          setChallenge(undefined);
          void finish();
        } else {
          resumeQuestion();
        }
      },
    );
  }, [challenge, busy]);

  if (done)
    return (
      <List navigationTitle="Practice Complete" isShowingDetail>
        <List.Item
          title="Session Complete"
          icon={Icon.CheckCircle}
          detail={
            <List.Item.Detail
              markdown={[
                `# ✓ ${results.filter((r) => r.correct).length} / ${results.length}`,
                queue[0].mode !== "copy" &&
                  `Again: ${results.filter((r) => r.rating === 1).length}`,
                queue[0].mode !== "copy" &&
                  `Due cards available to continue: ${remainingDue ?? "—"}`,
                `Reinforcement Pending: ${pendingCount} words`,
              ]
                .filter(Boolean)
                .join("\n\n")}
            />
          }
          actions={
            <ActionPanel>
              <Action
                title="Back to Practice"
                shortcut={{ modifiers: ["cmd", "shift"], key: "e" }}
                onAction={finish}
              />
            </ActionPanel>
          }
        />
      </List>
    );
  const isInput = q.mode === "copy" || q.mode === "spelling";
  const baseLanguage = preferences().languageMode;
  const language = sessionTranslationLanguage(baseLanguage, showEnglish);
  const displayWord = q.word;
  const displaySense = q.sense;
  const meanings = displayWord.senses
    .map((s) => translations(s, language))
    .filter(Boolean)
    .join("\n\n");
  const prompt = isInput
    ? spellingMarkdown(
        displayWord,
        q.expected,
        answer,
        revealed,
        language,
        copy,
        !checkAnswer(answer, q.expected).correct,
      )
    : q.mode === "gender"
      ? `# ${escapeMD(q.word.word)}\n\n${translations(displaySense, language)}\n\n⌘1 **un**  ⌘2 **une**`
      : `# ${escapeMD(q.word.word)}`;
  const meaningSpelling =
    q.mode === "meaning"
      ? optionalMeaningSpelling(answer, q.expected, revealed)
      : undefined;
  const feedback = !revealed
    ? ""
    : q.mode === "meaning"
      ? `\n\n${meaningSpelling ? spellingDiff(meaningSpelling.answer, meaningSpelling.expected) + "\n\n" : ""}${meanings}`
      : q.mode === "gender"
        ? `\n\n${spellingDiff(`${answer === "m" ? "un" : "une"} ${speechWord(q.word)}`, `${q.sense.gender === "m" ? "un" : "une"} ${speechWord(q.word)}`)}`
        : "";
  const supportsListLayout = supportsDelayedPronunciation(q.mode);
  const listLayout = supportsListLayout && savedListLayout;
  const showErrorDetail =
    listLayout &&
    isInput &&
    revealed &&
    !checkAnswer(answer, q.expected).correct;
  const layoutAction = supportsListLayout ? (
    <Action
      title={savedListLayout ? "Use Detail Layout" : "Use List Layout"}
      onAction={async () => {
        try {
          await setListLayout(!savedListLayout);
        } catch (error) {
          await report(error);
        }
      }}
    />
  ) : null;
  const revealRow =
    listLayout &&
    revealed &&
    q.mode === "meaning" &&
    revealedRow?.questionId === q.id
      ? revealedRow
      : undefined;
  const returnToCurrentQuestion = () => {
    practiceTime.record();
    setSelected(q.id);
  };
  const selectedOutsideQuestion =
    selected !== undefined &&
    selected !== q.id &&
    !["example-hint", "spelling-correct", "spelling-input"].some(
      (id) => selected === JSON.stringify([q.id, id]),
    ) &&
    !(
      listLayout &&
      q.word.senses.some(({ id }) => selected === JSON.stringify([q.id, id]))
    );
  const navigationActions = (
    <ActionPanel key={`navigate:${q.id}:${renderedSelectionEpoch}`}>
      <Action
        title="Return to Current Question"
        onAction={returnToCurrentQuestion}
      />
      {layoutAction}
      <Action
        title="End Session"
        shortcut={{ modifiers: ["cmd", "shift"], key: "e" }}
        onAction={finish}
      />
    </ActionPanel>
  );
  const actions = (example?: string) => (
    <ActionPanel
      key={`answer:${q.id}:${renderedSelectionEpoch}:${revealed}:${example !== undefined}`}
    >
      {example && (
        <Action
          title="Speak Example"
          icon={Icon.SpeakerHigh}
          onAction={() => {
            practiceTime.record();
            return speakTexts([example]).catch(report);
          }}
        />
      )}
      {example && (
        <AnalyzePracticeExample
          text={example}
          onOpen={() => {
            practiceTime.pause();
            stopSpeech();
          }}
        />
      )}
      {!revealed && isInput && (
        <Action
          title="Check Spelling"
          icon={Icon.Check}
          onAction={() => {
            if (!answer.trim()) {
              void report(Error("Type an answer in the search field first."));
              return;
            }
            if (working.current) return;
            if (checkAnswer(answer, q.expected).correct) {
              const pause =
                !autoAdvance &&
                autoSpeak &&
                speakAfterSubmit &&
                !advanceAfterCorrect;
              if (pause) setRevealed(true);
              void submit(3, answer, !pause);
            } else {
              setRevealed(true);
              void submit(1, answer, false);
            }
          }}
        />
      )}
      {!revealed && q.mode === "meaning" && (
        <Action
          title="Reveal Meaning"
          icon={Icon.Eye}
          onAction={() => {
            if (working.current || ending.current) return;
            practiceTime.record();
            if (listLayout) {
              const rowId = selectedOutsideQuestion ? q.id : (selected ?? q.id);
              selectionEpoch.current++;
              setRevealedRow(meaningRevealRow(q.id, rowId));
              setSelected(rowId);
            }
            setRevealed(true);
            void persistProgress(index, answer, true).catch(report);
            if (
              autoSpeak &&
              speakAfterSubmit &&
              !spokenSubmissions.current.has(q.id)
            ) {
              spokenSubmissions.current.add(q.id);
              void speakTexts(practiceSpeechTexts(q, true)).catch(report);
            }
          }}
        />
      )}
      {!revealed && q.mode === "gender" && (
        <>
          <Action
            title="Masculine"
            shortcut={{ modifiers: ["cmd"], key: "1" }}
            onAction={() => {
              if (working.current) return;
              setAnswer("m");
              setRevealed(true);
              void submit(q.expected === "m" ? 3 : 1, "m", false);
            }}
          />
          <Action
            title="Feminine"
            shortcut={{ modifiers: ["cmd"], key: "2" }}
            onAction={() => {
              if (working.current) return;
              setAnswer("f");
              setRevealed(true);
              void submit(q.expected === "f" ? 3 : 1, "f", false);
            }}
          />
        </>
      )}
      {revealed &&
        (q.mode === "meaning" ? null : (
          <>
            <Action
              title={
                checkAnswer(answer, q.expected).correct
                  ? "Continue"
                  : "Continue After Mistake"
              }
              onAction={() =>
                submit(checkAnswer(answer, q.expected).correct ? 3 : 1)
              }
            />
          </>
        ))}
      <Action
        title={
          q.mode === "gender" && !revealed
            ? "Speak Word"
            : "Speak Word and Articles"
        }
        icon={Icon.SpeakerHigh}
        shortcut={{ modifiers: ["cmd"], key: "b" }}
        onAction={() => {
          practiceTime.record();
          return speakTexts(practiceSpeechTexts(q, revealed)).catch(report);
        }}
      />
      <Action
        title="Confusion Groups"
        icon={Icon.List}
        onAction={() => {
          practiceTime.pause();
          stopSpeech();
          push(<RelatedConfusionGroups wordId={q.word.id} />);
        }}
      />
      {revealed && (
        <AIWordActions word={q.word} selectedSenseId={q.sense?.id} />
      )}
      <Action.OpenInBrowser
        title="Look up in Frdic"
        shortcut={{ modifiers: ["cmd"], key: "d" }}
        url={`eudic-fr://dict/${encodeURIComponent(speechWord(q.word))}`}
      />
      {(revealed || copy) && !busy && (
        <NormalizePronominalSpellingAction
          word={q.word}
          libraryId={sessionLibraryId}
          onRenamed={(spelling) => {
            setWordUpdates((previous) => ({
              ...previous,
              [q.word.id]: {
                ...(previous[q.word.id] ?? q.word),
                word: spelling,
              },
            }));
          }}
        />
      )}
      <Action
        title={
          autoSpeak ? "Disable Auto Pronunciation" : "Enable Auto Pronunciation"
        }
        onAction={togglePronunciation}
      />
      {baseLanguage !== "en-only" && (
        <Action
          title={
            showEnglish ? "Hide English Meanings" : "Show English Meanings"
          }
          onAction={toggleEnglish}
        />
      )}
      {supportsDelayedPronunciation(q.mode) && autoSpeak && (
        <Action
          title={
            speakAfterSubmit
              ? "Auto Pronunciation (on Word Entry)"
              : q.mode === "meaning"
                ? "Auto Pronunciation (After Reveal)"
                : "Auto Pronunciation (After Submit)"
          }
          onAction={toggleSpeechTiming}
        />
      )}
      {isInput && (
        <Action
          title={autoAdvance ? "Disable Auto Advance" : "Enable Auto Advance"}
          onAction={toggleAutoAdvance}
        />
      )}
      {isInput && !autoAdvance && autoSpeak && speakAfterSubmit && (
        <Action
          title={
            advanceAfterCorrect
              ? "Disable Advance After Correct Submit"
              : "Enable Advance After Correct Submit"
          }
          onAction={toggleCorrectAdvance}
        />
      )}
      {manageWords && (
        <ActionPanel.Section title="Manage Current Word">
          <Action
            title="Mark Fuzzy"
            shortcut={{
              modifiers: copy ? ["cmd"] : ["cmd", "shift"],
              key: "1",
            }}
            onAction={() =>
              updateCurrentWord((w) => {
                w.familiarity = "fuzzy";
                delete w.meaningFamiliaritySuccessStreak;
              })
            }
          />
          <Action
            title="Mark Know"
            shortcut={{
              modifiers: copy ? ["cmd"] : ["cmd", "shift"],
              key: "2",
            }}
            onAction={() =>
              updateCurrentWord((w) => {
                w.familiarity = "known";
                delete w.meaningFamiliaritySuccessStreak;
              })
            }
          />
          <Action
            title="Archive Word"
            shortcut={{ modifiers: ["cmd", "shift"], key: "a" }}
            onAction={() =>
              updateCurrentWord((w) => {
                w.archived = true;
              }, true)
            }
          />
          <Action
            title="Remove from Practice"
            onAction={() =>
              updateCurrentWord((w) => {
                w.practice = false;
              }, true)
            }
          />
        </ActionPanel.Section>
      )}
      {q.mode === "meaning" && (
        <FamiliarityRatingAction
          enabled={updateFamiliarityFromRating}
          onAction={() => {
            if (!working.current && !ending.current)
              return toggleFamiliarityRating();
          }}
        />
      )}
      {q.mode === "meaning" && (
        <ActionPanel.Submenu
          title={`Multiple Choice Settings · Again ${choiceSettings.again}, Hard ${choiceSettings.hard}`}
        >
          <Action
            title={
              aiChoices
                ? "Disable AI-Assisted Questions"
                : "Enable AI-Assisted Questions"
            }
            onAction={async () => {
              if (loadingAIChoices || working.current || ending.current) return;
              try {
                if (aiChoices) preparation.current?.abort();
                await setAIChoices(!aiChoices);
              } catch (error) {
                await report(error);
              }
            }}
          />
          <ModelAction scope="choices" />
          {(["again", "hard"] as const).map((key) => (
            <ActionPanel.Submenu
              key={key}
              title={key === "again" ? "Again" : "Hard"}
            >
              {Array.from({ length: key === "again" ? 4 : 3 }, (_, count) => (
                <Action
                  key={count}
                  title={count === 1 ? "1 Question" : `${count} Questions`}
                  icon={
                    choiceSettings[key] === count ? Icon.Checkmark : undefined
                  }
                  onAction={async () => {
                    if (
                      working.current ||
                      ending.current ||
                      loadingChoices ||
                      loadingLegacyChoices
                    )
                      return;
                    working.current = true;
                    try {
                      const next = { ...choiceSettings, [key]: count };
                      if (!next.again && !next.hard) {
                        preparation.current?.abort();
                        const cleared = reinforcementState({
                          libraryId: sessionLibraryId,
                        });
                        await store.setMeta("meaning-reinforcement", cleared);
                        reinforcement.current = cleared;
                        setPendingCount(0);
                      }
                      await setChoiceSettings(next);
                    } catch (error) {
                      await report(error);
                    } finally {
                      working.current = false;
                    }
                  }}
                />
              ))}
            </ActionPanel.Submenu>
          ))}
        </ActionPanel.Submenu>
      )}
      {layoutAction}
      {listLayout && q.mode === "meaning" && (
        <Action
          title={hint ? "Next Example" : "Show Example Hint"}
          shortcut={{ modifiers: ["cmd"], key: "h" }}
          onAction={async () => {
            if (hintRequest.current || working.current || ending.current)
              return;
            const sense =
              q.word.senses.find(
                ({ id }, i) =>
                  (i === 0 ? q.id : JSON.stringify([q.id, id])) === selected,
              ) ?? q.word.senses[0];
            if (!sense) return;
            practiceTime.record();
            preparation.current?.abort();
            await hints.next(q.word.id, sense.id);
          }}
        />
      )}
      {revealed && q.mode === "meaning" && (
        <Action
          title={
            q.word.entryType === "expression"
              ? "Study This Expression"
              : "Study This Word"
          }
          shortcut={{ modifiers: ["cmd"], key: "l" }}
          onAction={() => {
            if (hintRequest.current) {
              void showToast({ title: "Example request in progress" });
              return;
            }
            practiceTime.pause();
            preparation.current?.abort();
            push(
              <StudyWord
                wordId={q.word.id}
                libraryId={sessionLibraryId}
                selectedSenseId={
                  listLayout
                    ? (q.word.senses.find(
                        (sense, i) =>
                          (i === 0
                            ? q.id
                            : JSON.stringify([q.id, sense.id])) === selected,
                      )?.id ?? q.word.senses[0]?.id)
                    : q.sense?.id
                }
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
      )}
      {revealed && q.mode === "meaning" && (
        <ActionPanel.Section title="Rate Recall">
          <Action
            title="Again"
            shortcut={{ modifiers: ["cmd"], key: "1" }}
            onAction={() => submit(1)}
          />
          <Action
            title="Hard"
            shortcut={{ modifiers: ["cmd"], key: "2" }}
            onAction={() => submit(2)}
          />
          <Action
            title="Good"
            shortcut={{ modifiers: ["cmd"], key: "3" }}
            onAction={() => submit(3)}
          />
          <Action
            title="Easy"
            shortcut={{ modifiers: ["cmd"], key: "4" }}
            onAction={() => submit(4)}
          />
        </ActionPanel.Section>
      )}
      <Action
        title="End Session"
        shortcut={{ modifiers: ["cmd", "shift"], key: "e" }}
        onAction={finish}
      />
    </ActionPanel>
  );
  // Refresh the row panels on return without changing the native list or its selection.
  const questionActions = actions();
  return (
    <List
      isLoading={busy}
      filtering={false}
      isShowingDetail={!listLayout || showErrorDetail}
      searchText={q.mode === "meaning" && revealed ? "" : answer}
      onSearchTextChange={(v) => {
        if (
          !revealed &&
          (isInput || q.mode === "meaning") &&
          !working.current &&
          !ending.current
        ) {
          if (v !== answer) practiceTime.record();
          setAnswer(v);
          if (
            isInput &&
            autoAdvance &&
            !(autoSpeak && speakAfterSubmit) &&
            shouldAutoSubmit(v, q.expected)
          )
            void submit(3, v);
        }
      }}
      searchBarPlaceholder={
        selectedOutsideQuestion
          ? "Press Return to locate the current question…"
          : isInput
            ? "Type spelling…"
            : q.mode === "meaning" && revealed
              ? intervalPreview?.id === q.id
                ? intervalPreview.text
                : "Calculating review intervals…"
              : q.mode === "meaning"
                ? "Type spelling (optional), or press Return to reveal…"
                : ""
      }
      selectedItemId={revealRow?.selection(selected) ?? selected}
      onSelectionChange={(id) => {
        if (challenge || renderedSelectionEpoch !== selectionEpoch.current)
          return;
        if (initialSelectionPending.current) {
          if (id !== initialQuestionId.current) return;
          initialSelectionPending.current = false;
          setInitialRowsPending(false);
        }
        if (id) setSelected(revealRow?.logicalId(id) ?? id);
      }}
      navigationTitle={`${{ copy: "Copy Spelling", spelling: "Recall Spelling", meaning: "Recall Meaning", gender: "Noun Gender" }[q.mode]} · ${index + 1} / ${queue.length}`}
    >
      {queue
        .slice(window.start, window.end)
        .flatMap((item, offset) =>
          (listLayout ? item.word.senses : [item.sense]).map(
            (sense, senseIndex) => ({
              item,
              offset,
              sense,
              rowId:
                senseIndex === 0
                  ? item.id
                  : JSON.stringify([item.id, sense.id]),
            }),
          ),
        )
        .filter(
          ({ rowId }) =>
            !initialRowsPending || rowId === initialQuestionId.current,
        )
        .map(({ item, offset, sense, rowId }) => {
          const i = window.start + offset;
          const word = wordUpdates[item.word.id] ?? item.word;
          const row = practiceListRow(
            word,
            sense,
            q.mode,
            i,
            index,
            revealed,
            language,
          );
          return (
            <Fragment key={rowId}>
              <List.Item
                id={revealRow?.selection(rowId) ?? rowId}
                title={
                  listLayout
                    ? row.title
                    : q.mode !== "spelling"
                      ? word.word
                      : `${i + 1}`
                }
                subtitle={listLayout ? row.subtitle : undefined}
                accessories={[
                  ...(word.archived
                    ? [{ icon: Icon.Tray, tooltip: "Archived" }]
                    : []),
                  ...(listLayout &&
                  q.mode === "meaning" &&
                  i < index &&
                  ratingLabels.has(item.id)
                    ? [
                        {
                          text: ratingLabels.get(item.id)!,
                          tooltip: "Rating in this session",
                        },
                      ]
                    : []),
                  ...contentAccessories(word, chatPresence?.has(word.id)),
                ]}
                icon={
                  i < index
                    ? Icon.CheckCircle
                    : i === index
                      ? Icon.ArrowRight
                      : Icon.Circle
                }
                detail={
                  !listLayout || showErrorDetail ? (
                    <List.Item.Detail
                      markdown={i === index ? prompt + feedback : ""}
                    />
                  ) : undefined
                }
                actions={i === index ? questionActions : navigationActions}
              />
              {listLayout &&
                i === index &&
                hint &&
                hints.current?.senseId === sense.id && (
                  <List.Item
                    id={JSON.stringify([q.id, "example-hint"])}
                    title={hint.french}
                    subtitle={revealed ? hint.translation : undefined}
                    icon={Icon.Document}
                    actions={actions(hint.french)}
                  />
                )}
              {listLayout &&
                i === index &&
                meaningSpelling &&
                sense.id ===
                  item.word.senses[item.word.senses.length - 1]?.id && (
                  <>
                    <List.Item
                      id={JSON.stringify([q.id, "spelling-correct"])}
                      title={meaningSpelling.expected}
                      subtitle="Correct Spelling"
                      icon={Icon.CheckCircle}
                      actions={questionActions}
                    />
                    <List.Item
                      id={JSON.stringify([q.id, "spelling-input"])}
                      title={meaningSpelling.answer}
                      subtitle="Your Input"
                      icon={Icon.XMarkCircle}
                      actions={questionActions}
                    />
                  </>
                )}
            </Fragment>
          );
        })}
    </List>
  );
}
