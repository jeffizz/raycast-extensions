import {
  Action,
  ActionPanel,
  Form,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useRef, useState } from "react";
import { md } from "../core/presentation";
import { autoBackup, report, store } from "../runtime";
import {
  isBasicReadingWord,
  readingExample,
  readingQuoteMatch,
  readingQuoteOccurs,
} from "./reading-analysis";
import type { ReadingRecord } from "./reading-history";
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

type Item =
  | { kind: "vocabulary"; value: ReadingWord }
  | { kind: "collocation"; value: ReadingCollocation };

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
  const submit = async ({ saveExample }: { saveExample?: boolean }) => {
    if (busy.current || isLoading || invalid || (wordId && !word)) return;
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
      if (!isVocabulary && (!word || !senseId || !example))
        throw Error(
          "Choose an existing sense with a verified source sentence.",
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
      const targetSense = word?.senses.find((sense) => sense.id === senseId);
      if (
        !(await confirmAlert({
          title: action + "?",
          message: [
            destination,
            targetSense && [targetSense.pos, targetSense.zh].join(" · "),
            (saveExample || !isVocabulary) && example?.french,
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
        );
      } else if (word && data && example) {
        await saveReadingCollocation(
          store,
          item.value,
          source,
          word,
          data.libraryId,
          senseId,
          example,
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
      isLoading={isLoading || saving}
      actions={
        !invalid ? (
          <ActionPanel>
            <Action.SubmitForm title="Review and Save" onSubmit={submit} />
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
                item.value.ipa,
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
      {word && (
        <Form.Dropdown
          id="sense"
          title="Destination Sense"
          value={senseId}
          onChange={setChosen}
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
      {example && (
        <Form.Description
          title="Source Sentence"
          text={example.french + "\n" + example.translation}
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

export function ReadingResults({ record }: { record: ReadingRecord }) {
  const { push } = useNavigation();
  const { analysis } = record;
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
    if (!data) return undefined;
    const matches = data.byHeadword.get(item.value.headword) ?? [];
    const active = matches.filter((match) => !match.archived);
    const example = readingExample(record.text, analysis, item.value);
    if (
      (!active.length &&
        (item.kind === "collocation" || matches.length || data.limited)) ||
      (item.kind === "collocation" && !example)
    )
      return undefined;
    const open = (wordId?: string) =>
      push(
        <ReadingSave
          item={item}
          example={example}
          record={record}
          wordId={wordId}
          expectedLibraryId={data.libraryId}
          onSaved={revalidate}
        />,
      );
    return (
      <Action
        title={
          item.kind === "vocabulary"
            ? "Review Vocabulary"
            : "Review Collocation"
        }
        icon={Icon.PlusCircle}
        onAction={() => {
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
        }}
      />
    );
  };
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
  const grammar = analysis.grammar.filter((item) =>
    readingQuoteOccurs(record.text, item.quote),
  );
  const resultText = [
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

  return (
    <List
      navigationTitle="French Reading Analysis"
      isShowingDetail
      isLoading={isLoading}
    >
      <List.Section title="Translation">
        <List.Item
          title="Original and Translation"
          icon={Icon.Document}
          detail={<List.Item.Detail markdown={resultText} />}
          actions={
            <ActionPanel>
              <Action.CopyToClipboard
                title="Copy Translation"
                content={analysis.translation}
              />
              <Action.CopyToClipboard
                title="Copy Original"
                content={record.text}
              />
              {refreshAction}
            </ActionPanel>
          }
        />
      </List.Section>
      {vocabulary.length > 0 && (
        <List.Section title="TCF Study Vocabulary · AI Suggestions">
          {vocabulary.map((item, index) => {
            const status = data
              ? readingWordStatus(
                  item,
                  data.byHeadword.get(item.headword) ?? [],
                  data.limited,
                )
              : "Local Status Unavailable";
            return (
              <List.Item
                key={index}
                title={item.headword}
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
                      readingDescription(
                        item.headword,
                        [item.quote, item.pos, item.ipa, item.zh, item.en].join(
                          " · ",
                        ),
                      ),
                      md(item.reason),
                      md(status),
                      ...(data?.byHeadword.get(item.headword) ?? [])
                        .slice(0, 8)
                        .map((word) =>
                          md(
                            [
                              word.word,
                              word.archived ? "Archived" : "",
                              ...word.senses
                                .slice(0, 4)
                                .map((s) => s.zh || s.en),
                            ]
                              .filter(Boolean)
                              .join(" · "),
                          ),
                        ),
                    ].join("\n\n")}
                  />
                }
                actions={
                  <ActionPanel>
                    {saveAction({ kind: "vocabulary", value: item })}
                    {refreshAction}
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      )}
      {analysis.collocations.length > 0 && (
        <List.Section title="Collocations and Fixed Expressions">
          {analysis.collocations.map((item, index) => {
            const active = data?.byHeadword
              .get(item.headword)
              ?.some((word) => !word.archived);
            const example = readingExample(record.text, analysis, item);
            const original = example?.french ?? record.text;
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
                : !example
                  ? "Source Sentence Not Verified"
                  : "Review Destination Sense";
            return (
              <List.Item
                key={index}
                title={item.pattern}
                accessories={[
                  {
                    icon:
                      status === "Review Destination Sense"
                        ? Icon.PlusCircle
                        : Icon.Info,
                    tooltip: status,
                  },
                ]}
                detail={
                  <List.Item.Detail
                    markdown={[
                      readingDescription(item.pattern, item.meaning),
                      `*(${md(item.usage)})*`,
                      "---",
                      excerpt,
                    ].join("\n\n")}
                  />
                }
                actions={
                  <ActionPanel>
                    {saveAction({ kind: "collocation", value: item })}
                    {refreshAction}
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
