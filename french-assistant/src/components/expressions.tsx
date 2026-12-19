import {
  Action,
  ActionPanel,
  Form,
  List,
  confirmAlert,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { useRef, useState } from "react";
import { usePromise } from "@raycast/utils";
import { type Word } from "../core/model";
import {
  setRelatedHeadword,
  changeEntryType,
  expressionMatches,
  selectExpressionExamples,
  spellingKey,
  expressionsOverlap,
} from "../core/expressions";
import { autoBackup, report, store } from "../runtime";
import { md } from "../core/presentation";

type EditProps = {
  word: Word;
  libraryId: string;
  refresh: () => Promise<unknown>;
};
function HeadwordForm({ word, libraryId, refresh }: EditProps) {
  const { pop } = useNavigation();
  return (
    <Form
      navigationTitle="Edit Related Headwords"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Related Headwords"
            onSubmit={async ({
              head,
              origin,
            }: {
              head: string;
              origin: string;
            }) => {
              try {
                await setRelatedHeadword(store, word, libraryId, head, origin);
                void autoBackup();
                await refresh();
                pop();
              } catch (error) {
                await report(error);
              }
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description title="Expression" text={word.word} />
      <Form.TextField
        id="head"
        title="Related Headword"
        defaultValue={word.relatedHeadword ?? ""}
        placeholder="e.g. décision"
      />
      <Form.TextField
        id="origin"
        title="Source Headword"
        defaultValue={word.sourceHeadword ?? ""}
        placeholder="e.g. prendre"
      />
      <Form.Description text="Use distinct dictionary headwords, even if they are not yet in your library. Leave either field blank to remove that link." />
    </Form>
  );
}
export function HeadwordAction(props: EditProps) {
  return props.word.entryType === "expression" ? (
    <Action.Push
      title="Edit Related Headwords"
      target={<HeadwordForm {...props} />}
    />
  ) : null;
}
export function ConvertAction({ word, libraryId, refresh }: EditProps) {
  const title =
    word.entryType === "expression"
      ? "Convert to Word"
      : "Convert to Expression";
  return (
    <Action
      title={title}
      onAction={async () => {
        try {
          if (
            !(await confirmAlert({
              title: title + "?",
              message:
                word.word +
                "\nKeep meanings, examples, collections and learning history. Expressions participate in Recall Meaning only.",
            }))
          )
            return;
          await changeEntryType(store, word, libraryId);
          void autoBackup();
          await refresh();
          await showToast({
            title: "Entry Type Updated",
            style: Toast.Style.Success,
          });
        } catch (error) {
          await report(error);
        }
      }}
    />
  );
}

type SaveContext = Pick<EditProps, "libraryId" | "refresh"> & {
  onComplete?: () => void;
};
async function saved(refresh: SaveContext["refresh"]) {
  void autoBackup();
  await refresh();
  await showToast({ style: Toast.Style.Success, title: "Expression Saved" });
}
export function ExpressionOptions({
  drafts,
  libraryId,
  refresh,
  initialCollections = [],
  existing = [],
  onComplete,
}: SaveContext & {
  drafts: Word[];
  initialCollections?: string[];
  existing?: string[];
}) {
  const { push, pop } = useNavigation();
  const lock = useRef(false);
  const [saving, setSaving] = useState(false);
  const { data, error, isLoading } = usePromise(
    (id: string) => store.vocabularyCollectionOptions(id),
    [libraryId],
  );
  const finish = () => {
    pop();
    onComplete?.();
  };
  const submit = async (
    values: { collections?: string[] } & Record<string, unknown>,
  ) => {
    if (lock.current || isLoading) return;
    lock.current = true;
    setSaving(true);
    try {
      const words = selectExpressionExamples(drafts, values);
      const collections = values.collections ?? [];
      if (
        words.some((w, i) =>
          words
            .slice(0, i)
            .some((other) => expressionsOverlap(other.word, w.word)),
        )
      )
        throw Error(
          "Possible duplicates in selection. Review these expressions individually.",
        );
      const { matches, revision } = await expressionMatches(
        store,
        words.map((w) => w.word),
        libraryId,
      );
      const index = matches.findIndex((m) => m.length);
      if (index >= 0) {
        if (words.length > 1 || words[index].senses.length > 1)
          throw Error(
            "Review one meaning of " +
              words[index].word +
              " separately. No entries were saved.",
          );
        push(
          <ExpressionReview
            libraryId={libraryId}
            refresh={refresh}
            collections={collections}
            draft={words[0]}
            ids={matches[index].map((m) => m.id)}
            revision={revision}
            onComplete={finish}
          />,
        );
        return;
      }
      await store.insertWordContent(words, libraryId, revision, collections);
      await saved(refresh);
      finish();
    } catch (error) {
      await report(error);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  const title = existing.length
    ? "Review Existing Entry"
    : drafts.length === 1
      ? "Save Expression"
      : "Save Expressions";
  return (
    <Form
      navigationTitle={title}
      isLoading={isLoading || saving}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={title} onSubmit={submit} />
        </ActionPanel>
      }
    >
      {!!existing.length && (
        <Form.Description
          title="Library Matches"
          text={existing.slice(0, 3).join("\n")}
        />
      )}
      {data?.length ? (
        <Form.TagPicker
          id="collections"
          title="Vocabulary Collections"
          placeholder="Optional"
          defaultValue={initialCollections}
        >
          {data.map((c) => (
            <Form.TagPicker.Item key={c.id} value={c.id} title={c.name} />
          ))}
        </Form.TagPicker>
      ) : error ? (
        <Form.Description text="Could not load collections. You can still save without a collection." />
      ) : null}
      {drafts.flatMap((draft, index) => [
        ...(index ? [<Form.Separator key={"separator-" + draft.id} />] : []),
        <Form.Description
          key={draft.id}
          title="Expression"
          text={[
            draft.word,
            ...draft.senses.map((s) =>
              [s.zh, s.en].filter(Boolean).join(" · "),
            ),
            draft.relatedHeadword &&
              "Related Headword · " + draft.relatedHeadword,
            draft.sourceHeadword && "Source Headword · " + draft.sourceHeadword,
          ]
            .filter(Boolean)
            .join("\n")}
        />,
        ...draft.examples.flatMap((example) => [
          <Form.Description
            key={"text-" + example.id}
            title="Example"
            text={example.french + "\n" + example.translation}
          />,
          <Form.Checkbox
            key={example.id}
            id={example.id}
            label="Save Example"
            defaultValue={false}
          />,
        ]),
      ])}
    </Form>
  );
}
function ExpressionReview({
  draft,
  ids,
  libraryId,
  refresh,
  revision,
  collections,
  onComplete,
}: SaveContext & {
  draft: Word;
  ids: string[];
  revision: number;
  collections: string[];
}) {
  const { pop } = useNavigation();
  const finish = async () => {
    await saved(refresh);
    pop();
    onComplete?.();
  };
  const [index, setIndex] = useState(0);
  const { data, error, isLoading, revalidate } = usePromise(
    async (id: string) => {
      const lib = await store.loadWordContent(id, 1024 * 1024);
      if (lib.libraryId !== libraryId) throw Error("Library changed.");
      return lib.words[0];
    },
    [ids[index]],
  );
  const [sense] = draft.senses;
  const [example] = draft.examples;
  const separate = async () => {
    try {
      if (
        !(await confirmAlert({
          title: "Save as Separate Expression?",
          message: draft.word + "\nKeep both entries.",
        }))
      )
        return;
      await store.insertWordContent(draft, libraryId, revision, collections);
      await finish();
    } catch (error) {
      await report(error);
    }
  };
  const add = async (
    word: Word,
    action: "meaning" | "example" | "collections",
    id?: string,
  ) => {
    try {
      const title =
        action === "collections"
          ? "Add to Selected Collections"
          : id
            ? "Add Example"
            : "Add Meaning";
      if (
        !(await confirmAlert({
          title: title + "?",
          message:
            action === "collections"
              ? word.word
              : [
                  word.word,
                  id ? word.senses.find((s) => s.id === id)?.zh : sense.zh,
                  example?.french,
                  example?.translation,
                ]
                  .filter(Boolean)
                  .join("\n"),
        }))
      )
        return;
      await store.updateWord(
        word.id,
        (current) => {
          if (
            current.archived ||
            current.entryType !== "expression" ||
            current.updatedAt !== word.updatedAt
          )
            throw Error("Entry changed. Refresh the review.");
          if (action === "collections") return;
          if (!id) {
            if (
              current.senses.some(
                (s) => spellingKey(s.zh) === spellingKey(sense.zh),
              )
            )
              throw Error("This meaning is already saved.");
            current.senses.push(sense);
          }
          if (example) {
            if (
              current.examples.some(
                (e) =>
                  e.senseId === (id ?? sense.id) &&
                  spellingKey(e.french) === spellingKey(example.french),
              )
            )
              throw Error("Example already saved.");
            current.examples.push({ ...example, senseId: id ?? sense.id });
          }
        },
        libraryId,
        undefined,
        undefined,
        collections,
      );
      await finish();
    } catch (error) {
      await report(error);
    }
  };
  return (
    <List
      isLoading={isLoading}
      isShowingDetail
      navigationTitle="Review Existing Entry"
    >
      {!data && (
        <List.EmptyView title={error ? "Could Not Load Entry" : "Loading…"} />
      )}
      {data &&
        data.id === ids[index] &&
        data.senses.map((s) => (
          <List.Item
            key={s.id}
            title={data.word}
            subtitle={s.zh || s.en}
            detail={
              <List.Item.Detail
                markdown={[
                  "## Existing " +
                    (data.entryType === "expression" ? "Expression" : "Word") +
                    (data.archived ? " (Archived)" : ""),
                  md(data.word),
                  md(s.zh),
                  md(s.en),
                  "## Candidate",
                  md(draft.word),
                  md(sense.zh),
                  md(sense.en),
                  md(example?.french ?? ""),
                  md(example?.translation ?? ""),
                  data.archived
                    ? "Restore this entry from the archive before editing."
                    : "",
                ].join("\n\n")}
              />
            }
            actions={
              <ActionPanel>
                {!data.archived &&
                  (data.entryType === "expression" ? (
                    <>
                      {example && (
                        <Action
                          title="Add Example to Selected Meaning"
                          onAction={() => add(data, "example", s.id)}
                        />
                      )}
                      {!data.senses.some(
                        (old) => spellingKey(old.zh) === spellingKey(sense.zh),
                      ) && (
                        <Action
                          title="Add Meaning"
                          onAction={() => add(data, "meaning")}
                        />
                      )}
                      {collections.length > 0 && (
                        <Action
                          title="Add to Selected Collections"
                          onAction={() => add(data, "collections")}
                        />
                      )}
                      <HeadwordAction
                        word={data}
                        libraryId={libraryId}
                        refresh={async () => {
                          await refresh();
                          await revalidate();
                        }}
                      />
                    </>
                  ) : (
                    <ConvertAction
                      word={data}
                      libraryId={libraryId}
                      refresh={async () => {
                        await refresh();
                        await revalidate();
                      }}
                    />
                  ))}
                {ids.length === 1 &&
                  spellingKey(data.word) !== spellingKey(draft.word) && (
                    <Action
                      title="Save as Separate Expression"
                      onAction={separate}
                    />
                  )}
                {ids.length > 1 && (
                  <Action
                    title="Next Matching Entry"
                    onAction={() => setIndex((index + 1) % ids.length)}
                  />
                )}
                <Action title="Back" onAction={pop} />
              </ActionPanel>
            }
          />
        ))}
    </List>
  );
}
