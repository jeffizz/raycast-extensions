import { ModelAction } from "./model-actions";
import { getScopeConfig } from "./model-preferences";
import { selectionLabel } from "./model-scopes";
import {
  useRetryProvider,
  aiTitle,
  useModels,
  useProvider,
} from "./use-provider";
import { ExpressionOptions } from "../components/expressions";
import {
  sourceLink,
  expressionEntry,
  expressionMatches,
  type ExpressionDraft,
} from "../core/expressions";
import {
  Action,
  ActionPanel,
  Clipboard,
  Form,
  Icon,
  Color,
  List,
  confirmAlert,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { useLocalStorage, usePromise, useForm } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { autoBackup, report, store } from "../runtime";
import { emptyLibrary, Group, Word } from "../core/model";
import {
  Candidate,
  comparisonInput,
  providers,
  safeVocabulary,
  safeExpression,
  Task,
  parseCandidates,
} from "./core";
import { generate, getAPIConfig, AIConfig, AIResult } from "./client";
import {
  generationInput,
  existingForSense,
  candidateMatch,
  sameSenseHeadword,
} from "./duplicates";
import { WordFamily } from "./family-view";
import { familyMatchBatch, familyMatchKey } from "./family";
import { saveFirstExamples } from "./study-examples";
import {
  autoSaveFirstExamples,
  candidateSaveSummary,
  expressionSenses,
  saveAI,
  separateSenseHeadword,
} from "./save";
import { md } from "../core/presentation";
import { stopSpeech } from "../speech";
import { WordChatView } from "./word-chat-view";
const wordTasks = ["senses", "examples", "mnemonic", "collocations"] as const;
type WordTool = (typeof wordTasks)[number] | "family" | "chat";
type WordToolProps = {
  allowChat?: boolean;
  word: Word;
  selectedSenseId?: string;
  onSaved?: () => Promise<void>;
};
type SwitchActions = (senseId?: string) => React.ReactElement;

function wordToolMenu({
  expression,
  current,
  allowChat = true,
  onChoose,
}: {
  expression?: boolean;
  current?: WordTool;
  allowChat?: boolean;
  onChoose: (tool: WordTool) => void;
}) {
  return (
    <ActionPanel.Submenu
      title={current ? "Switch AI Vocabulary Tool" : "AI Vocabulary"}
      icon={Icon.Stars}
      shortcut={{ modifiers: ["cmd"], key: "i" }}
    >
      {wordTasks
        .filter(
          (task) =>
            task !== current &&
            (!expression || task === "senses" || task === "examples"),
        )
        .map((task) => (
          <Action
            key={task}
            title={
              task === "collocations"
                ? "Expressions"
                : task[0].toUpperCase() + task.slice(1)
            }
            onAction={() => onChoose(task)}
          />
        ))}
      {!expression && current !== "family" && (
        <Action title="Word Family" onAction={() => onChoose("family")} />
      )}
      {allowChat && current !== "chat" && (
        <Action
          title={
            expression ? "Chat About This Expression" : "Chat About This Word"
          }
          onAction={() => onChoose("chat")}
        />
      )}
      {!current && <ModelAction scope="vocabulary" />}
    </ActionPanel.Submenu>
  );
}

export function AIWordActions(props: WordToolProps) {
  const { push } = useNavigation();
  return wordToolMenu({
    expression: props.word.entryType === "expression",
    allowChat: props.allowChat,
    onChoose: (tool) => {
      if (tool === "chat") stopSpeech();
      push(<AIWordTool {...props} initialTool={tool} />);
    },
  });
}

export function AIWordTool({
  initialTool,
  word,
  selectedSenseId,
  onSaved,
  allowChat,
}: WordToolProps & { initialTool: WordTool }) {
  const [{ tool, senseId }, setTool] = useState({
    tool: initialTool,
    senseId: selectedSenseId,
  });
  const switchActions: SwitchActions = (nextSense = senseId) =>
    wordToolMenu({
      current: tool,
      expression: word.entryType === "expression",
      allowChat,
      onChoose: (next) => {
        if (next === "chat") stopSpeech();
        setTool({ tool: next, senseId: nextSense });
      },
    });

  // Replace the mounted tool rather than stacking pages on repeated switches.
  if (tool === "family")
    return (
      <WordFamily
        key={tool}
        word={word}
        selectedSenseId={senseId}
        onSaved={onSaved}
        switchActions={switchActions}
      />
    );
  if (tool === "chat")
    return (
      <WordChatView
        key={tool}
        word={word}
        senseId={senseId}
        switchAction={switchActions()}
      />
    );
  return (
    <AIWorkflow
      key={tool}
      word={word}
      task={tool}
      selectedSenseId={senseId}
      onSaved={onSaved}
      switchActions={switchActions}
    />
  );
}
async function expressionLibrary() {
  const header = await store.libraryStamp();
  return {
    ...emptyLibrary(),
    libraryId: header.libraryId,
    revision: header.revision,
  };
}
export function AIWorkflow({
  word,
  task = "senses",
  selectedSenseId,
  group,
  onSaved,
  switchActions,
  prefillFromClipboard = true,
  initialSpelling,
}: {
  switchActions?: SwitchActions;
  prefillFromClipboard?: boolean;
  initialSpelling?: string;
  word?: Word;
  task?: Task;
  selectedSenseId?: string;
  group?: Group;
  onSaved?: () => Promise<void>;
}) {
  const { data, isLoading } = usePromise(async () => ({
    lib:
      word && !group
        ? await store.loadWordContent(word.id)
        : task === "collocations"
          ? await expressionLibrary()
          : await store.load(false),

    clipboard:
      initialSpelling ??
      (word || group || !prefillFromClipboard
        ? ""
        : safeVocabulary((await Clipboard.readText()) ?? "")),
  }));
  const switchAction = switchActions?.();
  if (isLoading)
    return (
      <List
        isLoading
        actions={switchAction && <ActionPanel>{switchAction}</ActionPanel>}
      />
    );
  if (!data)
    return (
      <List actions={switchAction && <ActionPanel>{switchAction}</ActionPanel>}>
        <List.EmptyView
          title="AI Not Configured"
          actions={switchAction && <ActionPanel>{switchAction}</ActionPanel>}
          description="Open Dashboard → AI Settings & Keys."
        />
      </List>
    );
  return (
    <GenerateForm
      word={
        word
          ? (data.lib.words.find((w) => w.id === word.id) ?? word)
          : undefined
      }
      task={task}
      group={
        group
          ? (data.lib.groups.find((g) => g.id === group.id) ?? group)
          : undefined
      }
      onSaved={onSaved}
      data={data}
      switchActions={switchActions}
      selectedSenseId={selectedSenseId}
    />
  );
}
function GenerateForm({
  word,
  task,
  group,
  onSaved,
  data,
  selectedSenseId,
  switchActions,
}: {
  switchActions?: SwitchActions;
  word?: Word;
  task: Task;
  selectedSenseId?: string;
  group?: Group;
  onSaved?: () => Promise<void>;
  data: {
    lib: Awaited<ReturnType<typeof store.load>>;

    clipboard: string;
  };
}) {
  const initialSenseId =
    word?.senses.find((s) => s.id === selectedSenseId)?.id ??
    word?.senses[0]?.id ??
    "";
  const { push } = useNavigation();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const controller = useRef<AbortController | undefined>(undefined);
  const requestLock = useRef(false);
  useEffect(() => () => controller.current?.abort(), []);
  const display = useModels()?.vocabulary;
  const apiProvider = display?.selection?.connection;
  const direct =
    !!word &&
    !group &&
    task !== "collocations" &&
    (task === "senses" || word.senses.length === 1);
  const [review, setReview] = useState<React.ReactElement>();
  const started = useRef(false);
  const run = async (
    values: { spelling: string; sense: string; members: string[] },
    override?: AIConfig,
  ) => {
    if (busy || requestLock.current) return;
    requestLock.current = true;
    setFailure(undefined);
    try {
      const spelling = group
        ? ""
        : (word?.word ??
          (task === "collocations" ? safeExpression : safeVocabulary)(
            values.spelling ?? "",
          ));
      if (!group && !spelling)
        throw Error(
          "Enter a short vocabulary word or phrase, not private information.",
        );
      if (!word && !group && task === "senses") {
        const matches =
          familyMatchBatch(data.lib, [spelling]).get(
            familyMatchKey(spelling),
          ) ?? [];
        if (matches.length) {
          push(
            <List
              navigationTitle="Matching Vocabulary"
              searchBarPlaceholder="Choose an existing word…"
            >
              <List.Section title="Already in Your Library">
                {matches.map((match) => (
                  <List.Item
                    key={match.id}
                    title={match.word}
                    subtitle={[
                      match.archived ? "Archived" : "",
                      match.senses[0]?.zh || match.senses[0]?.en,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    actions={
                      <ActionPanel>
                        <Action.Push
                          title="Open Existing Senses"
                          target={
                            <AIWordTool
                              word={match}
                              initialTool="senses"
                              onSaved={onSaved}
                            />
                          }
                        />
                      </ActionPanel>
                    }
                  />
                ))}
              </List.Section>
            </List>,
          );
          return;
        }
      }
      const config = override ?? (await getScopeConfig("vocabulary"));
      const input = group
        ? comparisonInput(data.lib.words, values.members ?? [])
        : generationInput(spelling, word, task, values.sense);
      setBusy(true);
      controller.current = new AbortController();
      const result = await generate(
        config,
        task,
        input,
        controller.current.signal,
      );
      if (task === "collocations" && !word && result.items.length !== 1)
        throw Error("Expected a single expression. Regenerate to retry.");
      const reviewWord =
        task === "examples" &&
        word &&
        autoSaveFirstExamples(word) &&
        values.sense
          ? await saveFirstExamples(
              data.lib.libraryId,
              word,
              values.sense,
              result.items,
            )
          : word;
      const reviewPage = (
        <CandidateReview
          result={result}
          direct={direct || !!switchActions}
          switchAction={switchActions?.(values.sense || undefined)}
          onChangeOptions={
            switchActions && !direct ? () => setReview(undefined) : undefined
          }
          word={reviewWord}
          group={group}
          spelling={spelling}
          task={task}
          libraryId={data.lib.libraryId}
          collections={data.lib.settings?.collections ?? []}
          onSaved={onSaved}
          senseId={values.sense}
          provider={
            config.connection === "codex" ? "codex-cli" : config.provider
          }
          model={config.model}
          regenerate={async (signal, connection) =>
            generate(connection, task, input, signal, true)
          }
        />
      );
      if (direct || switchActions) setReview(reviewPage);
      else push(reviewPage);
    } catch (e) {
      if (!controller.current?.signal.aborted) {
        setFailure(e instanceof Error ? e.message : "Generation failed.");
        await report(e);
      }
    } finally {
      setBusy(false);
      requestLock.current = false;
    }
  };
  const defaults = {
    spelling: word?.word ?? data.clipboard,
    sense: task === "collocations" ? "" : initialSenseId,
    members: group?.wordIds.slice(0, 6) ?? [],
  };
  const {
    itemProps,
    handleSubmit,
    values: formValues,
  } = useForm<{
    spelling: string;
    sense: string;
    members: string[];
  }>({ initialValues: defaults, onSubmit: (values) => run(values) });
  useEffect(() => {
    let active = true;
    // Defer until mount settles so effect cleanup cannot abort the only initial request.
    void Promise.resolve().then(() => {
      if (active && direct && !started.current) {
        started.current = true;
        void run(defaults);
      }
    });
    return () => {
      active = false;
    };
  }, []);
  const retryProvider = useRetryProvider(!!failure && apiProvider === "codex");
  const retryAPI =
    failure && apiProvider === "codex" ? (
      <Action
        title={aiTitle("Retry with API", retryProvider.data)}
        onAction={async () => {
          if (busy || requestLock.current) return;
          try {
            const api = await getAPIConfig();
            if (
              !(await confirmAlert({
                title: "Retry with paid API?",
                message:
                  "Send this vocabulary request to " +
                  providers[api.provider] +
                  " / " +
                  api.model.replace(/\s+/g, " ").slice(0, 48) +
                  ". API charges may apply. This does not change your model settings.",
              }))
            )
              return;
            await run(direct ? defaults : { ...defaults, ...formValues }, api);
          } catch (error) {
            await report(error);
          }
        }}
      />
    ) : null;
  if (review) return review;
  if (direct)
    return (
      <List
        isLoading={busy}
        navigationTitle="AI Vocabulary"
        actions={
          <ActionPanel>
            <Action
              title={aiTitle("Retry Generation", apiProvider)}
              onAction={() => run(defaults)}
            />
            {retryAPI}
            <Action
              title="Cancel Request"
              onAction={() => controller.current?.abort()}
            />
            {switchActions?.(initialSenseId || undefined)}
            <ModelAction scope="vocabulary" />
          </ActionPanel>
        }
      >
        <List.EmptyView
          title={busy ? "Generating Candidates…" : "No Candidates Yet"}
          description={
            busy
              ? "Checking cache or requesting AI content."
              : (failure ?? "Use Retry Generation to try again.")
          }
        />
      </List>
    );
  return (
    <Form
      isLoading={busy}
      navigationTitle="AI Vocabulary"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={aiTitle("Generate Candidates", apiProvider)}
            onSubmit={handleSubmit}
          />
          {retryAPI}
          <Action
            title="Cancel Request"
            onAction={() => controller.current?.abort()}
          />
          {switchActions?.(formValues.sense || undefined)}
          <ModelAction scope="vocabulary" />
        </ActionPanel>
      }
    >
      <Form.Description
        text={
          (display?.selection
            ? selectionLabel(display.selection)
            : "Choose AI Model") +
          ". Generate Candidates sends the displayed word and selected meanings and may incur charges. Only task-relevant existing content is included for comparison; no learning history or general notes are sent. Clipboard screening cannot identify every secret."
        }
      />
      {word ? (
        <Form.Description title="Vocabulary" text={word.word} />
      ) : (
        !group && <Form.TextField title="Vocabulary" {...itemProps.spelling} />
      )}
      {word && task !== "senses" && (
        <Form.Dropdown title="Target Sense" {...itemProps.sense}>
          {task === "collocations" && (
            <Form.Dropdown.Item value="" title="All Meanings" />
          )}
          {word.senses.map((s) => (
            <Form.Dropdown.Item
              key={s.id}
              value={s.id}
              title={[s.pos, s.zh, s.en].join(" · ")}
            />
          ))}
        </Form.Dropdown>
      )}
      {group && (
        <Form.TagPicker title="Words to Compare" {...itemProps.members}>
          {group.wordIds.map((id) => (
            <Form.TagPicker.Item
              key={id}
              value={id}
              title={data.lib.words.find((w) => w.id === id)?.word ?? id}
            />
          ))}
        </Form.TagPicker>
      )}
      {task === "mnemonic" && (
        <Form.Description text="One or two short memory cues: useful word connections or known anecdotes. Folklore is labeled; no invented stories. Mnemonics are generated without web search." />
      )}
    </Form>
  );
}
function CandidateReview({
  result,
  word,
  group,
  spelling,
  task,
  libraryId,
  collections,
  onSaved,
  regenerate,
  senseId,
  provider: initialProvider,
  model: initialModel,
  direct = false,
  switchAction,
  onChangeOptions,
}: {
  switchAction?: React.ReactElement;
  onChangeOptions?: () => void;
  result: AIResult;
  word?: Word;
  group?: Group;
  spelling: string;
  task: Task;
  libraryId: string;
  collections: { id: string; name: string }[];
  onSaved?: () => Promise<void>;
  regenerate: (signal: AbortSignal, config: AIConfig) => Promise<AIResult>;
  senseId?: string;
  provider: keyof typeof providers | "codex-cli";
  model: string;
  direct?: boolean;
}) {
  const { pop, push } = useNavigation();
  const [{ provider, model }, setSource] = useState({
    provider: initialProvider,
    model: initialModel,
  });
  const nextProvider = useProvider("vocabulary");
  const regeneration = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => regeneration.current?.abort(), []);
  const {
    value: separatePronominal = true,
    setValue: setSeparatePronominal,
    isLoading: preferenceLoading,
  } = useLocalStorage<boolean>("ai-separate-pronominal", true);
  const [editedWord, setEditedWord] = useState<Word>();
  const [currentResult, setCurrentResult] = useState(result);
  const reviewItems = (candidates: Candidate[]) =>
    task === "collocations" && word
      ? candidates.map((c) => ({
          ...c,
          sourceHeadword: sourceLink(c.headword, word.word),
        }))
      : candidates;
  const [items, setItems] = useState(() => reviewItems(result.items));
  const [selected, setSelected] = useState<number[]>([]);
  const [targets, setTargets] = useState<Record<number, string>>({});
  const [allowNew, setAllowNew] = useState<Record<number, boolean>>({});
  const displayedWord = editedWord ?? word;
  const patterns = items.map((c) => c.pattern ?? "");
  const matchAbort = useRef<AbortController>(null);
  const expressionCheck = usePromise(
    (p: string[]) =>
      expressionMatches(store, p, libraryId, matchAbort.current?.signal),
    [patterns],
    {
      execute: task === "collocations" && !!items.length,
      abortable: matchAbort,
    },
  );
  const matchFor = (c: Candidate) =>
    task === "collocations" &&
    expressionCheck.data?.matches[items.indexOf(c)]?.length
      ? {
          status: "overlap" as const,
          senseId: undefined,
          summary: expressionCheck.data.matches[items.indexOf(c)]
            .map((m) =>
              [m.archived ? "Archived" : "", m.word, m.zh, m.en]
                .filter(Boolean)
                .join(" · "),
            )
            .join("\n"),
        }
      : candidateMatch(c, displayedWord, task, senseId);
  const editExample = async (id: string, candidate?: Candidate) => {
    if (!displayedWord || busy) return;
    const old = displayedWord.examples.find((example) => example.id === id);
    if (!old) return;
    setBusy(true);
    try {
      if (
        !(await confirmAlert({
          title: candidate ? "Replace Saved Example?" : "Delete Saved Example?",
          message:
            old.french.slice(0, 100) +
            (candidate ? "\n→ " + candidate.french?.slice(0, 100) : ""),
          primaryAction: {
            title: candidate ? "Replace Example" : "Delete Example",
          },
        }))
      )
        return;
      let examples = displayedWord.examples;
      await store.updateWord(
        displayedWord.id,
        (current) => {
          if (
            JSON.stringify(
              current.examples.find((example) => example.id === id),
            ) !== JSON.stringify(old)
          )
            throw Error(
              "The example changed. Reopen the review and try again.",
            );
          const french = candidate?.french?.trim();
          const translation = candidate?.translation?.trim();
          if (candidate && (!french || !translation))
            throw Error("An example needs French and Chinese text.");
          examples =
            french && translation
              ? current.examples.map((example) =>
                  example.id === id
                    ? { ...example, french, translation }
                    : example,
                )
              : current.examples.filter((example) => example.id !== id);
          current.examples = examples;
        },
        libraryId,
      );
      setEditedWord({ ...displayedWord, examples });
      void autoBackup();
      await onSaved?.();
    } catch (error) {
      await report(error);
    } finally {
      setBusy(false);
    }
  };
  const covered = (c: Candidate, i: number) =>
    matchFor(c)?.status === "equivalent" && !allowNew[i] && !targets[i];
  const [collection, setCollection] = useState("");
  const [append, setAppend] = useState(true);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const save = async () => {
    if (lock.current || busy || preferenceLoading) return;
    lock.current = true;
    setBusy(true);
    try {
      if (!selected.length) throw Error("Select at least one candidate.");
      if (selected.some((i) => covered(items[i], i)))
        throw Error(
          "Choose an explicit update or Treat as New before saving covered content.",
        );
      const chosen = selected.map((i) => items[i]);
      const options = {
        word,
        spelling,
        task,
        senseId,
        items: chosen,
        separatePronominal,
        provider,
        model,
        generatedAt: currentResult.generatedAt,
        targets: selected.map((i) => targets[i] ?? ""),
        collectionId: collection,
        groupId: group?.id,
        groupBefore: group ? JSON.stringify(group) : undefined,
        append,
      };
      if (
        task === "collocations" ||
        (!word && !group && task === "senses" && expressionSenses(chosen))
      ) {
        const drafts = emptyLibrary();
        if (task === "collocations") {
          drafts.words = chosen.map((c) =>
            expressionEntry(c as ExpressionDraft, {
              kind: "ai",
              provider,
              model,
              at: currentResult.generatedAt ?? new Date().toISOString(),
            }),
          );
        } else {
          saveAI(drafts, { ...options, collectionId: undefined });
        }
        push(
          <ExpressionOptions
            drafts={drafts.words}
            libraryId={libraryId}
            refresh={async () => onSaved?.()}
            initialCollections={collection ? [collection] : []}
            onComplete={() => {
              pop();
              if (!direct) pop();
            }}
          />,
        );
        return;
      }
      if (
        !(await confirmAlert({
          title: "Save selected AI content?",
          message: candidateSaveSummary({
            count: chosen.length,
            replacements: selected.filter((i) => targets[i]).length,
            notesDestination: group
              ? "group notes"
              : task === "mnemonic"
                ? "the word's mnemonic"
                : undefined,
            append,
            collectionName: collections.find((c) => c.id === collection)?.name,
          }),
        }))
      )
        return;
      if (
        word &&
        !group &&
        !collection &&
        (task !== "senses" ||
          !chosen.some((item) =>
            separateSenseHeadword(item, word, separatePronominal),
          ))
      ) {
        await store.updateWord(
          word.id,
          (current) => {
            const lib = emptyLibrary();
            lib.words = [current];
            saveAI(lib, options);
          },
          libraryId,
        );
      } else {
        await store.mutateContent(libraryId, (lib) => saveAI(lib, options));
      }
      void autoBackup();
      await onSaved?.();
      await showToast({
        style: Toast.Style.Success,
        title: "AI Content Saved",
      });
      pop();
      if (!direct) pop();
    } catch (e) {
      await report(e);
    } finally {
      setBusy(false);
      lock.current = false;
    }
  };
  const common = (
    <>
      {items.length > 0 && (
        <Action title="Save Selected Candidates" onAction={save} />
      )}
      {!busy && switchAction}
      {!busy && onChangeOptions && (
        <Action title="Change Generation Options" onAction={onChangeOptions} />
      )}
      {task === "senses" && word?.entryType !== "expression" && (
        <Action
          title={
            separatePronominal
              ? "Keep Pronominal Senses in Current Word"
              : "Save Pronominal Senses as Separate Words"
          }
          onAction={() => {
            void setSeparatePronominal(!separatePronominal).catch(report);
          }}
        />
      )}
      {!word && task !== "collocations" && !group && (
        <ActionPanel.Submenu title="Collection">
          {[{ id: "", name: "No Collection" }, ...collections].map((c) => (
            <Action
              key={c.id}
              title={c.name}
              onAction={() => setCollection(c.id)}
            />
          ))}
        </ActionPanel.Submenu>
      )}
      {!group && task === "mnemonic" && (
        <Action
          title={
            append
              ? "Use Replace Instead of Append"
              : "Use Append Instead of Replace"
          }
          onAction={() => setAppend((v) => !v)}
        />
      )}
      <ModelAction scope="vocabulary" />
      <Action
        title={aiTitle("Regenerate", nextProvider)}
        onAction={async () => {
          if (busy) return;
          setBusy(true);
          try {
            const config = await getScopeConfig("vocabulary");
            if (
              !(await confirmAlert({
                title: "Request new candidates?",
                message:
                  config.connection === "codex"
                    ? "This starts another Codex task and uses subscription quota."
                    : "This makes another paid API request to " +
                      providers[config.provider] +
                      " / " +
                      config.model +
                      ".",
              }))
            )
              return;
            regeneration.current = new AbortController();
            const next = await regenerate(regeneration.current.signal, config);
            if (task === "collocations" && !word && next.items.length !== 1)
              throw Error("Expected a single expression.");
            setSource({
              provider:
                config.connection === "codex" ? "codex-cli" : config.provider,
              model: config.model,
            });
            setCurrentResult(next);
            setItems(reviewItems(next.items));
            setSelected([]);
            setTargets({});
            setAllowNew({});
          } catch (e) {
            await report(e);
          } finally {
            setBusy(false);
          }
        }}
      />
    </>
  );
  const existing = existingContentPreview(displayedWord, task, senseId);
  return (
    <List
      isLoading={busy}
      isShowingDetail
      navigationTitle={
        "AI Review · " + (currentResult.cached ? "Cached" : "Generated")
      }
      searchBarPlaceholder="Select candidates, edit, then save…"
      actions={<ActionPanel>{common}</ActionPanel>}
    >
      {task === "collocations" && !items.length && (
        <List.EmptyView
          title="No Core Expressions Found"
          description="Try another sense or choose All Meanings."
          actions={<ActionPanel>{common}</ActionPanel>}
        />
      )}
      {task === "senses" && word && (
        <List.Section title="Existing Senses">
          {word.senses.map((s) => (
            <List.Item
              key={"existing-" + s.id}
              id={"existing-" + s.id}
              title={s.zh || s.en}
              subtitle={s.pos}
              accessories={[{ icon: Icon.Info, tooltip: "Existing Sense" }]}
              detail={<List.Item.Detail markdown={sensePreview(spelling, s)} />}
              actions={<ActionPanel>{common}</ActionPanel>}
            />
          ))}
        </List.Section>
      )}
      {existing && (
        <List.Section title={existing.title}>
          {existing.rows.map(({ id, title, subtitle, markdown }) => (
            <List.Item
              key={id}
              id={`existing-${id}`}
              title={title}
              subtitle={subtitle}
              detail={<List.Item.Detail markdown={markdown} />}
              actions={
                <ActionPanel>
                  {common}
                  {task === "examples" && (
                    <Action
                      title="Delete Saved Example"
                      onAction={() => editExample(id)}
                    />
                  )}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}
      <List.Section title="AI Candidates">
        {items
          .map((c, i) => ({ c, i }))
          .sort((a, b) => Number(covered(a.c, a.i)) - Number(covered(b.c, b.i)))
          .map(({ c, i }) => (
            <List.Item
              key={i}
              id={String(i)}
              title={
                c.pattern ??
                c.zh ??
                c.french ??
                (task === "mnemonic"
                  ? c.text?.replace(/\s+/g, " ").slice(0, 100)
                  : undefined) ??
                "Suggestion " + (i + 1)
              }
              icon={
                covered(c, i)
                  ? { source: Icon.Checkmark, tintColor: Color.SecondaryText }
                  : selected.includes(i)
                    ? Icon.Checkmark
                    : Icon.Circle
              }
              accessories={
                targets[i]
                  ? [{ icon: Icon.Pencil, tooltip: "Replace existing sense" }]
                  : task === "senses" &&
                      separatePronominal &&
                      c.headword &&
                      /^(se\s|s['’])/i.test(c.headword) &&
                      !sameSenseHeadword(c.headword, spelling)
                    ? [{ icon: Icon.Plus, tooltip: "Save to " + c.headword }]
                    : matchFor(c)?.status === "equivalent"
                      ? [
                          {
                            icon: {
                              source: Icon.Checkmark,
                              tintColor: Color.SecondaryText,
                            },
                            tooltip: "Already Covered",
                          },
                        ]
                      : matchFor(c)?.status === "overlap"
                        ? [
                            {
                              icon: {
                                source: Icon.Info,
                                tintColor: Color.Orange,
                              },
                              tooltip: "Possible Overlap",
                            },
                          ]
                        : []
              }
              detail={
                <List.Item.Detail
                  markdown={
                    (task === "senses"
                      ? sensePreview(c.headword || spelling, c)
                      : Object.entries(c)
                          .filter(
                            ([key, v]) =>
                              !!v && !["match", "existingRef"].includes(key),
                          )
                          .map(([key, v]) =>
                            key === "sourceHeadword"
                              ? "Source Headword · " + v
                              : key === "headword"
                                ? "Related Headword · " + v
                                : v,
                          )
                          .join("\n\n")) +
                    (matchFor(c)
                      ? "\n\n## Existing Match\n\n" +
                        md(matchFor(c)!.summary) +
                        "\n\nReview the match before saving."
                      : "") +
                    (targets[i]
                      ? "\n\n## Existing Sense\n\n" +
                        sensePreview(
                          spelling,
                          word?.senses.find((s) => s.id === targets[i]) ?? {},
                        )
                      : "")
                  }
                />
              }
              actions={
                <ActionPanel>
                  {!covered(c, i) && (
                    <Action
                      title={
                        selected.includes(i)
                          ? "Deselect Candidate"
                          : "Select Candidate"
                      }
                      onAction={() =>
                        setSelected((s) =>
                          s.includes(i) ? s.filter((n) => n !== i) : [...s, i],
                        )
                      }
                    />
                  )}
                  {matchFor(c)?.senseId && (
                    <Action
                      title="Update Existing Sense"
                      onAction={() => {
                        setTargets((t) => ({
                          ...t,
                          [i]: matchFor(c)!.senseId!,
                        }));
                        setSelected((s) => (s.includes(i) ? s : [...s, i]));
                      }}
                    />
                  )}
                  {task !== "collocations" && matchFor(c) && (
                    <Action
                      title={
                        task === "senses"
                          ? "Treat as New Sense"
                          : "Treat as New Candidate"
                      }
                      onAction={() => {
                        setAllowNew((v) => ({ ...v, [i]: true }));
                        setTargets((t) => ({ ...t, [i]: "" }));
                      }}
                    />
                  )}
                  <Action
                    title="Edit Candidate"
                    onAction={() =>
                      push(
                        <EditCandidate
                          item={c}
                          task={task}
                          onSave={(item) => {
                            setItems((old) =>
                              old.map((v, n) =>
                                n === i ? reviewItems([item])[0] : v,
                              ),
                            );
                            setSelected((s) => s.filter((n) => n !== i));
                            setTargets((t) => ({ ...t, [i]: "" }));
                            setAllowNew((v) => ({ ...v, [i]: false }));
                            pop();
                          }}
                        />,
                      )
                    }
                  />
                  {task === "examples" &&
                    existing &&
                    existing.rows.length > 0 && (
                      <ActionPanel.Submenu title="Replace Saved Example">
                        {existing.rows.map(({ id, title }) => (
                          <Action
                            key={id}
                            title={title.slice(0, 100)}
                            onAction={() => editExample(id, c)}
                          />
                        ))}
                      </ActionPanel.Submenu>
                    )}
                  {word && task === "senses" && (
                    <ActionPanel.Submenu title="Replace Existing Sense">
                      <Action
                        title="Add as New Sense"
                        onAction={() => {
                          setTargets((t) => ({ ...t, [i]: "" }));
                          setAllowNew((v) => ({ ...v, [i]: true }));
                        }}
                      />
                      {word.senses.map((s) => (
                        <Action
                          key={s.id}
                          title={[s.pos, s.zh, s.en].join(" · ")}
                          onAction={() =>
                            setTargets((t) => ({ ...t, [i]: s.id }))
                          }
                        />
                      ))}
                    </ActionPanel.Submenu>
                  )}
                  {common}
                </ActionPanel>
              }
            />
          ))}
      </List.Section>
    </List>
  );
}
function existingContentPreview(
  word: Word | undefined,
  task: Task,
  senseId?: string,
) {
  if (!word) return;
  type Row = { id: string; title: string; subtitle?: string; markdown: string };
  let title: string;
  let rows: Row[];
  if (task === "examples") {
    title = "Existing Examples";
    rows = existingForSense(word.examples, senseId).map((item) => ({
      id: item.id,
      title: item.french,
      subtitle: item.senseId ? undefined : "Word-Level",
      markdown: [md(item.french), md(item.translation)]
        .filter(Boolean)
        .join("\n\n"),
    }));
  } else if (task === "mnemonic") {
    title = "Existing Mnemonic";
    rows = word.mnemonic?.trim()
      ? [{ id: "mnemonic", title: "Saved Mnemonic", markdown: word.mnemonic }]
      : [];
  } else return;
  return rows.length ? { title, rows } : undefined;
}

function sensePreview(spelling: string, sense: Candidate) {
  return `# ${md(spelling)}${sense.ipa ? "\n\n/" + md(sense.ipa.replaceAll("/", "")) + "/" : ""}\n\n(${md(sense.pos ?? "")})\n\n${md(sense.zh ?? "")}\n\n${md(sense.en ?? "")}`;
}
function EditCandidate({
  item,
  task,
  onSave,
}: {
  item: Candidate;
  task: Task;
  onSave: (c: Candidate) => void;
}) {
  const { itemProps, handleSubmit } = useForm<Record<string, string>>({
    initialValues: item as Record<string, string>,
    onSubmit: async (values) => {
      try {
        const edited = { ...values };
        delete edited.match;
        delete edited.existingRef;
        onSave(parseCandidates(JSON.stringify({ items: [edited] }), task)[0]);
      } catch (e) {
        await report(e);
      }
    },
  });
  return (
    <Form
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Apply Edits" onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      {Object.keys(item)
        .filter(
          (key) => !["match", "existingRef", "sourceHeadword"].includes(key),
        )
        .map((key) => (
          <Form.TextArea key={key} title={key} {...itemProps[key]} />
        ))}
    </Form>
  );
}
