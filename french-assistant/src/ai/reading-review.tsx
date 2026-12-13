import { providers } from "./core";
import { GenerateReadingGrammar, readingModel } from "../grammar-library";
import {
  Action,
  ActionPanel,
  Alert,
  Form,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { generate, getConfig, type AIConfig } from "./client";
import { ReanalysisModelPicker } from "./reanalysis-model-picker";
import { VocabularyList } from "../browse";
import { md } from "../core/presentation";
import { autoBackup, report, store } from "../runtime";
import { speakTexts, stopSpeech } from "../speech";
import {
  EXCERPT_SPEECH_MAX_CHARACTERS,
  excerptSpeechRoute,
} from "../tts/segments";
import {
  isBasicReadingWord,
  readingExample,
  readingSourcePair,
  formatReadingIPA,
  readingQuoteMatch,
  readingQuoteOccurs,
} from "./reading-analysis";
import type { ReadingRecord } from "./reading-history";
import {
  autoBackupReading,
  deleteSavedReading,
  readingHistory,
  requestReadingAnalysis,
} from "./reading-runtime";
import {
  READING_CHAT_SESSION_LIMIT,
  type ReadingChatTurn,
} from "./reading-chat-context";
import { ReadingChatView } from "./reading-chat-view";
import {
  lookupReadingWords,
  READING_WORD_BYTES,
  readingCollocationMatch,
  readingWordStatus,
  sameReadingSense,
  saveReadingCollocation,
  saveReadingVocabulary,
  type ReadingWord,
  type ReadingCollocation,
  type ReadingExample,
} from "./reading-lexicon";

export function canReviewReadingItem(
  item: Item,
  data: Awaited<ReturnType<typeof lookupReadingWords>>,
) {
  const matches = data.byHeadword.get(item.value.headword) ?? [];
  return (
    matches.some((match) => !match.archived) ||
    (item.kind === "vocabulary" && !matches.length && !data.limited)
  );
}

export type Item =
  | { kind: "vocabulary"; value: ReadingWord }
  | { kind: "collocation"; value: ReadingCollocation };

export function openReadingSave(
  item: Item,
  record: ReadingRecord,
  data: Awaited<ReturnType<typeof lookupReadingWords>>,
  push: ReturnType<typeof useNavigation>["push"],
  onSaved: () => Promise<unknown>,
) {
  const matches = data.byHeadword.get(item.value.headword) ?? [];
  const active = matches.filter((match) => !match.archived);
  const example = readingExample(record.text, record.analysis, item.value);
  if (
    !active.length &&
    (item.kind === "collocation" || matches.length || data.limited)
  )
    throw Error(
      "No eligible vocabulary destination. Refresh local matches and try again.",
    );
  const open = (wordId?: string) =>
    push(
      <ReadingSave
        item={item}
        example={example}
        record={record}
        wordId={wordId}
        expectedLibraryId={data.libraryId}
        onSaved={onSaved}
      />,
    );
  if (active.length <= 1) return open(active[0]?.id);
  push(
    <List navigationTitle="Choose Destination Word">
      {active.map((word) => (
        <List.Item
          key={word.id}
          title={word.word}
          subtitle={word.senses[0]?.zh ?? word.senses[0]?.en}
          actions={
            <ActionPanel>
              <Action
                title="Review Destination"
                onAction={() => open(word.id)}
              />
            </ActionPanel>
          }
        />
      ))}
    </List>,
  );
}

function ReadingSave({
  item,
  example,
  record,
  wordId,
  expectedLibraryId,
  onSaved,
}: {
  item: Item;
  example?: ReadingExample;
  record: ReadingRecord;
  wordId?: string;
  expectedLibraryId: string;
  onSaved: () => Promise<unknown>;
}) {
  const { pop } = useNavigation();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const [exampleSource, setExampleSource] = useState("");
  const [generated, setGenerated] = useState<{
    senseId: string;
    example: ReadingExample;
  }>();
  const [generating, setGenerating] = useState(false);
  const generation = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => generation.current?.abort(), []);
  const { data, error, isLoading } = usePromise(
    (id?: string) =>
      id
        ? store.loadWordContent(id, READING_WORD_BYTES)
        : Promise.resolve(undefined),
    [wordId],
  );
  const word = data?.words[0];
  const v = item.value;
  const isVocabulary = item.kind === "vocabulary";
  const addingWord = isVocabulary && !wordId;
  const collectionRequest = useRef<AbortController>(null);
  const {
    data: collections,
    error: collectionError,
    isLoading: loadingCollections,
  } = usePromise(
    (id: string) =>
      store.vocabularyCollectionOptions(id, collectionRequest.current?.signal),
    [expectedLibraryId],
    { abortable: collectionRequest, execute: addingWord },
  );
  const equivalentSense = isVocabulary
    ? word?.senses.find((sense) => sameReadingSense(item.value, sense))
    : undefined;
  const senseId = chosen ?? (isVocabulary ? (equivalentSense?.id ?? "") : "");
  const existing =
    word && !isVocabulary && senseId
      ? readingCollocationMatch(word, item.value, senseId)
      : undefined;
  const invalid =
    !!error ||
    (!!word && (word.archived || data?.libraryId !== expectedLibraryId));
  const targetSense = word?.senses.find((sense) => sense.id === senseId);
  const collocationExample =
    exampleSource === "original"
      ? example
      : exampleSource === "generated" && generated?.senseId === senseId
        ? generated.example
        : undefined;
  const generateExample = async () => {
    if (
      item.kind !== "collocation" ||
      !word ||
      !targetSense ||
      invalid ||
      exampleSource !== "generated" ||
      generation.current ||
      busy.current
    )
      return;
    const controller = new AbortController();
    generation.current = controller;
    setGenerating(true);
    setGenerated(undefined);
    try {
      const config = await getConfig();
      controller.signal.throwIfAborted();
      const result = await generate(
        config,
        "collocation-example",
        JSON.stringify({
          headword: item.value.headword,
          pattern: item.value.pattern,
          meaning: item.value.meaning,
          sense: {
            pos: targetSense.pos,
            zh: targetSense.zh,
            en: targetSense.en,
          },
        }),
        controller.signal,
      );
      controller.signal.throwIfAborted();
      const candidate = result.items[0];
      if (!candidate?.french || !candidate.translation)
        throw Error("The AI did not return a complete example.");
      setGenerated({
        senseId,
        example: {
          french: candidate.french,
          translation: candidate.translation,
        },
      });
    } catch (cause) {
      if (!controller.signal.aborted) await report(cause);
    } finally {
      generation.current = undefined;
      if (!controller.signal.aborted) setGenerating(false);
    }
  };
  const resetExample = () => {
    generation.current?.abort();
    setGenerating(false);
    setGenerated(undefined);
  };
  const submit = async ({
    saveExample,
    vocabularyCollections = [],
  }: {
    saveExample?: boolean;
    vocabularyCollections?: string[];
  }) => {
    if (
      busy.current ||
      generation.current ||
      isLoading ||
      invalid ||
      (wordId && !word) ||
      (addingWord && loadingCollections)
    )
      return;
    busy.current = true;
    setSaving(true);
    try {
      const replacingSense = isVocabulary && !!senseId && !equivalentSense;
      if (
        isVocabulary &&
        senseId &&
        !replacingSense &&
        (!example || !saveExample)
      )
        throw Error(
          "Enable Save Original Sentence as Example to use an existing sense.",
        );
      if (!isVocabulary && (!word || !targetSense || !collocationExample))
        throw Error(
          "Choose a destination sense and provide a French example with its Chinese translation.",
        );
      const destination = word?.word ?? v.headword;
      const action = isVocabulary
        ? senseId
          ? replacingSense
            ? "Replace Sense"
            : "Save Example"
          : word
            ? "Add Sense"
            : "Add Word"
        : existing
          ? "Update Collocation"
          : "Save Collocation";
      const preview = isVocabulary
        ? saveExample
          ? example
          : undefined
        : collocationExample;
      if (
        !(await confirmAlert({
          title: action + "?",
          message: [
            destination,
            addingWord && vocabularyCollections.length > 0
              ? "Vocabulary Collections: " +
                (collections ?? [])
                  .filter(({ id }) => vocabularyCollections.includes(id))
                  .map(({ name }) => name)
                  .join(", ")
              : undefined,
            targetSense && [targetSense.pos, targetSense.zh].join(" · "),
            preview?.french,
            preview?.translation,
          ]
            .filter(Boolean)
            .join("\n")
            .slice(0, 420),
          primaryAction: { title: action },
        }))
      )
        return;

      const source = {
        provider: record.provider,
        model: record.model,
        generatedAt: record.at,
      };
      if (item.kind === "vocabulary") {
        await saveReadingVocabulary(
          store,
          item.value,
          source,
          word && data
            ? {
                snapshot: word,
                libraryId: data.libraryId,
                senseId: senseId || undefined,
              }
            : undefined,
          saveExample ? example : undefined,
          expectedLibraryId,
          replacingSense,
          addingWord ? vocabularyCollections : [],
        );
      } else if (word && data && collocationExample) {
        await saveReadingCollocation(
          store,
          item.value,
          source,
          word,
          data.libraryId,
          senseId,
          collocationExample,
          existing?.id,
        );
      }
      void autoBackup();
      void onSaved();
      await showToast({
        style: Toast.Style.Success,
        title: "Vocabulary Updated",
      });
      pop();
    } catch (cause) {
      await report(cause);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return (
    <Form
      navigationTitle={
        isVocabulary ? "Review Vocabulary" : "Review Collocation"
      }
      isLoading={isLoading || loadingCollections || saving || generating}
      actions={
        !invalid ? (
          <ActionPanel>
            {!generating &&
              (isVocabulary || (targetSense && collocationExample)) && (
                <Action.SubmitForm title="Review and Save" onSubmit={submit} />
              )}
            {generating ? (
              <Action title="Cancel Generation" onAction={resetExample} />
            ) : !saving && targetSense && exampleSource === "generated" ? (
              <Action
                title={
                  collocationExample ? "Regenerate Example" : "Generate Example"
                }
                icon={Icon.Stars}
                onAction={generateExample}
              />
            ) : null}
          </ActionPanel>
        ) : undefined
      }
    >
      <Form.Description
        title="Candidate"
        text={
          item.kind === "vocabulary"
            ? [
                v.headword,
                item.value.pos,
                formatReadingIPA(item.value.ipa),
                item.value.zh,
                item.value.en,
              ].join(" · ")
            : [item.value.pattern, item.value.meaning, item.value.usage].join(
                " · ",
              )
        }
      />
      {invalid && (
        <Form.Description text="The destination could not be loaded or has changed. Go back and refresh the local matches." />
      )}
      {addingWord && !!collections?.length && (
        <Form.TagPicker
          id="vocabularyCollections"
          title="Vocabulary Collections"
          placeholder="Optional · Select One or More"
        >
          {collections.map(({ id, name }) => (
            <Form.TagPicker.Item key={id} value={id} title={name} />
          ))}
        </Form.TagPicker>
      )}
      {addingWord && collectionError && (
        <Form.Description text="Vocabulary collections could not be loaded. You can still save without a collection." />
      )}
      {!isVocabulary && word && (
        <Form.Description title="Destination Word" text={word.word} />
      )}
      {word && (
        <Form.Dropdown
          id="sense"
          title="Destination Sense"
          value={senseId}
          onChange={(value) => {
            if (value === senseId) return;
            resetExample();
            setChosen(value);
          }}
        >
          {isVocabulary ? (
            !equivalentSense && (
              <Form.Dropdown.Item value="" title="Add New Sense" />
            )
          ) : (
            <Form.Dropdown.Item value="" title="Select a Saved Sense" />
          )}
          {word.senses
            .filter(
              (sense) => !equivalentSense || sense.id === equivalentSense.id,
            )
            .map((sense) => (
              <Form.Dropdown.Item
                key={sense.id}
                value={sense.id}
                title={
                  (isVocabulary && !equivalentSense ? "Replace: " : "") +
                  ([sense.pos, sense.zh, sense.en]
                    .filter(Boolean)
                    .join(" · ") || "Untitled Sense")
                }
              />
            ))}
        </Form.Dropdown>
      )}
      {existing && (
        <Form.Description
          title="Saved Collocation"
          text={[
            existing.pattern,
            existing.meaning,
            existing.french,
            existing.translation,
          ]
            .filter(Boolean)
            .join("\n")}
        />
      )}
      {!isVocabulary && (
        <Form.Dropdown
          id="exampleSource"
          title="Example Source"
          value={exampleSource}
          onChange={(value) => {
            if (value === exampleSource) return;
            resetExample();
            setExampleSource(value);
          }}
        >
          <Form.Dropdown.Item value="" title="Choose an Example Source" />
          {example && (
            <Form.Dropdown.Item
              value="original"
              title="Use Original Sentence"
            />
          )}
          <Form.Dropdown.Item value="generated" title="Generate with AI" />
        </Form.Dropdown>
      )}
      {!isVocabulary &&
        exampleSource === "generated" &&
        !collocationExample && (
          <Form.Description
            text={
              targetSense
                ? "Choose Generate Example to send the pattern and selected sense to your configured AI provider. The original passage is not sent."
                : "Select a destination sense before generating an example."
            }
          />
        )}
      {isVocabulary && example && (
        <Form.Description
          title="Source Sentence"
          text={example.french + "\n" + example.translation}
        />
      )}
      {!isVocabulary && collocationExample && (
        <Form.Description
          title={
            exampleSource === "original"
              ? "Original Example"
              : "AI-Generated Example"
          }
          text={
            collocationExample.french + "\n" + collocationExample.translation
          }
        />
      )}
      {isVocabulary && example && (
        <Form.Checkbox
          id="saveExample"
          label="Save Original Sentence as Example"
          defaultValue={false}
        />
      )}
      {isVocabulary && !example && (
        <Form.Description text="No matching source sentence and translation could be verified for this item." />
      )}
    </Form>
  );
}

function readingDescription(title: string, value: string) {
  return `### ${md(title)}\n\n${md(value)}`;
}

export function readingVocabularyDetail(item: ReadingWord) {
  return [
    readingDescription(
      item.headword,
      [item.pos, formatReadingIPA(item.ipa), item.zh, item.en].join(" · "),
    ),
    md(item.reason),
  ].join("\n\n");
}

export function ReadingResults({
  record: initialRecord,
  onChanged,
  onBackToPractice,
}: {
  record: ReadingRecord;
  onChanged?: () => void;
  onBackToPractice?: () => void;
}) {
  const { pop, push } = useNavigation();
  const choosingModel = useRef(false);
  const deleting = useRef(false);
  const [record, setRecord] = useState(initialRecord);
  const [reanalysing, setReanalysing] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const reanalyse = async (config: AIConfig) => {
    if (request.current || deleting.current) return;
    const controller = new AbortController();
    request.current = controller;
    setReanalysing(true);
    try {
      const generated = await requestReadingAnalysis(
        record.text,
        controller.signal,
        config,
      );
      if (!generated) return;
      let next: ReadingRecord = generated;
      if (record.id) {
        next = await readingHistory.replaceAnalysis(record.id, generated);
        onChanged?.();
        if (!next.temporary) void autoBackupReading(next.id).catch(() => {});
      }
      controller.signal.throwIfAborted();
      setRecord(next);
    } catch (error) {
      if (!controller.signal.aborted) await report(error);
    } finally {
      request.current = undefined;
      setReanalysing(false);
    }
  };
  const chooseReanalysisModel = async () => {
    if (choosingModel.current || request.current || deleting.current) return;
    choosingModel.current = true;
    try {
      const config = await getConfig();
      push(
        <ReanalysisModelPicker
          active={config}
          onChoose={(choice) => void reanalyse(choice)}
        />,
      );
    } catch (error) {
      await report(error);
    } finally {
      choosingModel.current = false;
    }
  };
  const deleteAnalysis = async () => {
    if (!record.id || request.current || deleting.current) return;
    deleting.current = true;
    try {
      if (
        !(await confirmAlert({
          title: "Delete Analysis?",
          message: record.temporary
            ? "This deletes the temporary analysis and its follow-up chat from this Mac."
            : "This deletes the analysis and its follow-up chat from this Mac and removes its backup from the configured WebDAV folder. Saved vocabulary is unchanged.",
          primaryAction: {
            title: "Delete Analysis",
            style: Alert.ActionStyle.Destructive,
          },
        }))
      )
        return;
      await deleteSavedReading(record.id);
      onChanged?.();
      pop();
    } catch (error) {
      await report(error);
    } finally {
      deleting.current = false;
    }
  };
  return (
    <ReadingResultView
      key={record.revision ?? (record.id || record.at)}
      record={record}
      reanalysing={reanalysing}
      onReanalyse={chooseReanalysisModel}
      onDelete={deleteAnalysis}
      onCancel={() => request.current?.abort()}
      onBackToPractice={onBackToPractice}
    />
  );
}

function ReadingResultView({
  record,
  reanalysing,
  onReanalyse,
  onCancel,
  onDelete,
  onBackToPractice,
}: {
  record: ReadingRecord;
  reanalysing: boolean;
  onReanalyse: () => Promise<void>;
  onCancel: () => void;
  onDelete: () => Promise<void>;
  onBackToPractice?: () => void;
}) {
  const { push } = useNavigation();
  const { analysis } = record;
  useEffect(() => () => stopSpeech(), []);
  const chatAbort = useRef<AbortController>(null);
  const { data: savedChat } = usePromise(
    (id: string) => readingHistory.chatTurns(id, chatAbort.current?.signal),
    [record.id],
    { abortable: chatAbort, execute: !!record.id },
  );
  const [recentChat, setRecentChat] = useState<ReadingChatTurn[]>();
  const chatTurns = recentChat ?? savedChat;
  const openingChat = useRef(false);
  const openChat = async () => {
    if (openingChat.current) return;
    openingChat.current = true;
    stopSpeech();
    try {
      const initialTurns =
        chatTurns ?? (await readingHistory.chatTurns(record.id));
      setRecentChat(initialTurns);
      push(
        <ReadingChatView
          record={record}
          initialTurns={initialTurns}
          onTurn={async (turn) => {
            setRecentChat((previous) =>
              [...(previous ?? initialTurns), turn].slice(
                -READING_CHAT_SESSION_LIMIT,
              ),
            );
            await readingHistory.addChatTurn(record.id, turn);
            void autoBackupReading(record.id).catch(() => {});
          }}
        />,
      );
    } catch (error) {
      await report(error);
    } finally {
      openingChat.current = false;
    }
  };
  const heads = [...analysis.vocabulary, ...analysis.collocations].map(
    (item) => item.headword,
  );
  const abortable = useRef<AbortController>(null);
  const { data, isLoading, revalidate } = usePromise(
    (keys: string[]) =>
      lookupReadingWords(store, keys, abortable.current?.signal),
    [heads],
    { abortable },
  );

  const saveAction = (item: Item) => {
    if (!data || !canReviewReadingItem(item, data)) return undefined;
    return (
      <Action
        title={
          item.kind === "vocabulary"
            ? "Review Vocabulary"
            : "Review Collocation"
        }
        icon={Icon.PlusCircle}
        onAction={() => openReadingSave(item, record, data, push, revalidate)}
      />
    );
  };
  const analysisActions = (
    <>
      <Action
        title={reanalysing ? "Cancel Reanalysis" : "Reanalyze Original Text"}
        icon={Icon.ArrowClockwise}
        onAction={reanalysing ? onCancel : onReanalyse}
      />
      <Action.Push
        title="Browse Vocabulary"
        icon={Icon.Book}
        target={<VocabularyList />}
        onPop={() => {
          void revalidate();
        }}
      />
    </>
  );
  const refreshAction = (
    <Action
      title="Refresh Local Matches"
      icon={Icon.ArrowClockwise}
      onAction={() => revalidate()}
    />
  );
  const vocabulary = analysis.vocabulary.filter(
    (item) =>
      !isBasicReadingWord(item.headword) &&
      (!data ||
        readingWordStatus(
          item,
          data.byHeadword.get(item.headword) ?? [],
          data.limited,
        ) !== "Saved Sense"),
  );
  const resultText = readingResultMarkdown(record);
  const backToPractice = onBackToPractice && (
    <Action title="Back to Practice" onAction={onBackToPractice} />
  );
  return (
    <List
      navigationTitle="French Reading Analysis"
      isShowingDetail
      isLoading={isLoading || reanalysing}
    >
      <List.Section>
        <List.Item
          title="Analysis Overview"
          icon={Icon.Document}
          accessories={
            chatTurns?.length
              ? [{ icon: Icon.Message, tooltip: "Chat History Available" }]
              : undefined
          }
          detail={<List.Item.Detail markdown={resultText} />}
          actions={
            <ActionPanel>
              <Action
                title="Speak Original Text"
                icon={Icon.SpeakerHigh}
                onAction={() => {
                  const route = excerptSpeechRoute(record.text);
                  if (route === "too-long")
                    return report(
                      Error(
                        `Original text is too long to speak (maximum ${EXCERPT_SPEECH_MAX_CHARACTERS} characters).`,
                      ),
                    );
                  return speakTexts([record.text], {
                    elevenOnly: route === "elevenlabs",
                  }).catch(report);
                }}
              />
              <Action
                title="Continue with AI"
                icon={Icon.Message}
                onAction={openChat}
              />
              <RelatedGrammarAction record={record} />
              {analysisActions}
              {backToPractice}
              <Action.CopyToClipboard
                title="Copy Translation"
                content={analysis.translation}
              />
              <Action.CopyToClipboard
                title="Copy Original"
                content={record.text}
              />
              {refreshAction}
              {record.id && !reanalysing && (
                <Action
                  title="Delete Analysis"
                  icon={Icon.Trash}
                  style={Action.Style.Destructive}
                  onAction={onDelete}
                />
              )}
            </ActionPanel>
          }
        />
      </List.Section>
      {vocabulary.length > 0 && (
        <List.Section title="TCF Vocabulary">
          {vocabulary.map((item, index) => {
            const status = data
              ? readingWordStatus(
                  item,
                  data.byHeadword.get(item.headword) ?? [],
                  data.limited,
                )
              : "Local Status Unavailable";
            const source = readingSourcePair(record.text, analysis, item);
            return (
              <List.Item
                key={index}
                title={item.headword}
                subtitle={item.pos}
                accessories={[
                  {
                    icon:
                      status === "New Word"
                        ? Icon.PlusCircle
                        : status === "Existing Word · Review Sense"
                          ? Icon.ExclamationMark
                          : Icon.Info,
                    tooltip: status,
                  },
                ]}
                detail={
                  <List.Item.Detail
                    markdown={[
                      readingVocabularyDetail(item),
                      "---",
                      md(source.french),
                      md(source.translation),
                    ].join("\n\n")}
                  />
                }
                actions={
                  <ActionPanel>
                    {saveAction({ kind: "vocabulary", value: item })}
                    {refreshAction}
                    {analysisActions}
                    {backToPractice}
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      )}
      {analysis.collocations.length > 0 && (
        <List.Section title="Collocations">
          {analysis.collocations.map((item, index) => {
            const active = data?.byHeadword
              .get(item.headword)
              ?.some((word) => !word.archived);
            const source = readingSourcePair(record.text, analysis, item);
            const original = source.french;
            const highlighted = readingQuoteMatch(original, item.quote);
            const excerpt = highlighted
              ? md(original.slice(0, highlighted.index)) +
                "**" +
                md(highlighted[0]) +
                "**" +
                md(original.slice(highlighted.index + highlighted[0].length))
              : md(original);
            const status = !data
              ? "Local Status Unavailable"
              : !active
                ? "No Active Destination"
                : !source.verifiedSentence
                  ? "AI Example Available · No Verified Original"
                  : "Review Destination Sense";
            return (
              <List.Item
                key={index}
                title={item.pattern}
                accessories={[
                  {
                    icon: active ? Icon.PlusCircle : Icon.Info,
                    tooltip: status,
                  },
                ]}
                detail={
                  <List.Item.Detail
                    markdown={[
                      readingDescription(item.pattern, item.meaning),
                      `(${md(item.usage)})`,
                      "---",
                      excerpt,
                      md(source.translation),
                    ].join("\n\n")}
                  />
                }
                actions={
                  <ActionPanel>
                    {saveAction({ kind: "collocation", value: item })}
                    {refreshAction}
                    {analysisActions}
                    {backToPractice}
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      )}
    </List>
  );
}

export function readingResultMarkdown(record: ReadingRecord) {
  const { analysis } = record;
  const grammar = analysis.grammar.filter((item) =>
    readingQuoteOccurs(record.text, item.quote),
  );
  return [
    md(record.text),
    md(analysis.translation),
    grammar.length
      ? grammar
          .map(
            (item) =>
              `- **${md(item.quote)}** — ${md(item.label)}：${md(item.explanation.replace(/\s+/g, " "))}` +
              (item.referent
                ? ` *(${md(item.referent.replace(/\s+/g, " "))})*`
                : ""),
          )
          .join("\n")
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
export function RelatedGrammarAction({ record }: { record: ReadingRecord }) {
  const { data: model, revalidate } = usePromise(readingModel);
  const provider =
    model?.connection === "codex"
      ? "Codex CLI"
      : model && providers[model.connection];
  return (
    <Action.Push
      title={
        provider
          ? `Explore Related Grammar (${provider})`
          : "Explore Related Grammar"
      }
      icon={Icon.Stars}
      target={
        <GenerateReadingGrammar
          onModelChange={() => void revalidate()}
          text={record.text}
          recordId={record.id}
          temporary={record.temporary}
        />
      }
    />
  );
}
