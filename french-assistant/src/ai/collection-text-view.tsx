import { ModelAction, ModelMenu } from "./model-actions";
import { getTaskConfig } from "./model-preferences";
import { aiTitle, useProvider } from "./use-provider";
import {
  Action,
  ActionPanel,
  Detail,
  Form,
  List,
  confirmAlert,
  showToast,
  useNavigation,
  Icon,
} from "@raycast/api";
import { usePromise, useLocalStorage } from "@raycast/utils";
import { memo, useMemo, useEffect, useRef, useState } from "react";
import { rm } from "node:fs/promises";
import { uid } from "../core/model";
import { md } from "../core/presentation";
import { report } from "../runtime";
import { speakTexts } from "../speech";
import { excerptSpeechRoute } from "../tts/segments";
import {
  autoBackupReading,
  readingHistory as db,
  removeCollectionText,
} from "./reading-runtime";
import type { AnalysisCollection } from "./reading-history";
import {
  renderText,
  sentencePage,
  sentenceIndex,
  moveSentence,
  paragraphContext,
  verifyOriginal,
  validateText,
  type CollectionSentence,
  type CollectionText,
  type Layout,
} from "./collection-text";
import { ImportText } from "./collection-text-import";
import { previewImages } from "./reading-quick-look";
import { inspectReadingInput } from "./reading-analysis";
import { generate } from "./client";

type Props = {
  present: boolean;
  collectionActions: React.ReactNode;
  collection: AnalysisCollection;
  launch: (
    text: string,
    id: string,
    reuse: boolean,
    controller: AbortController,
    push: ReturnType<typeof useNavigation>["push"],
    refresh: () => void,
  ) => Promise<void>;
};
export function TextLoader(props: Props) {
  const { pop } = useNavigation();
  const { data, error, isLoading, revalidate } = usePromise(
    async (id: string) => ({ text: await db.library.read(id) }),
    [props.collection.id],
  );
  // A removed Text must never turn a read-only open into a clipboard import.
  const missing = props.present && !!data && !data.text;
  useEffect(() => {
    if (missing) pop();
  }, [missing, pop]);
  return data && !missing ? (
    <Reader {...props} saved={data.text} />
  ) : (
    <Detail
      isLoading={isLoading}
      markdown={error ? "Could not load text." : ""}
      actions={
        <ActionPanel>
          <Action title="Retry" onAction={() => revalidate()} />
        </ActionPanel>
      }
    />
  );
}
function EditSentence({
  sentence,
  save,
}: {
  sentence: CollectionSentence;
  save: (p: CollectionSentence) => void;
}) {
  const { pop } = useNavigation();
  const aiProvider = useProvider("translation");
  const [original, setOriginal] = useState(sentence.original),
    [translation, setTranslation] = useState(sentence.translation);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  return (
    <Form
      navigationTitle="Edit Sentence"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Apply Changes"
            onSubmit={({ start }: { start: CollectionSentence["start"] }) => {
              if (!original.trim() || !translation.trim())
                return report(Error("Enter both original and translation."));
              save({
                ...sentence,
                original: original.trim(),
                translation: translation.trim(),
                start,
                uncertain: false,
              });
              pop();
            }}
          />
          <Action
            title={aiTitle("Retranslate Sentence", aiProvider)}
            onAction={async () => {
              if (job.current) return;
              const c = new AbortController();
              job.current = c;
              try {
                const config = await getTaskConfig("collection-text");
                if (
                  !(await confirmAlert({
                    title: "Retranslate Sentence?",
                    message:
                      "Send this sentence to " +
                      (config.connection === "codex"
                        ? "Codex CLI"
                        : config.provider) +
                      " (" +
                      config.model +
                      ")?",
                  }))
                )
                  return;
                const result = await generate(
                  config,
                  "collection-text",
                  JSON.stringify({ text: original }),
                  c.signal,
                );
                const doc = result.items[0]?.collectionText;
                if (doc) {
                  verifyOriginal(original, doc);
                  setTranslation(renderText(doc).translation);
                }
              } catch (e) {
                if (!c.signal.aborted) await report(e);
              } finally {
                job.current = null;
              }
            }}
          />
          <ModelAction scope="translation" named />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="original"
        title="Original"
        value={original}
        onChange={setOriginal}
      />
      <Form.TextArea
        id="translation"
        title="Chinese"
        value={translation}
        onChange={setTranslation}
      />
      <Form.Dropdown id="start" title="Layout" defaultValue={sentence.start}>
        {["paragraph", "continue", "heading", "dialogue", "list"].map((s) => (
          <Form.Dropdown.Item
            key={s}
            value={s}
            title={s[0].toUpperCase() + s.slice(1)}
          />
        ))}
      </Form.Dropdown>
    </Form>
  );
}
const Copies = memo(function Copies({
  doc,
  layout,
}: {
  doc: CollectionText;
  layout: Layout;
}) {
  const output = renderText(doc, layout);
  return (
    <ActionPanel.Section>
      <Action.CopyToClipboard title="Copy Original" content={output.original} />
      <Action.CopyToClipboard
        title="Copy Translation"
        content={output.translation}
      />
      <Action.CopyToClipboard
        title="Copy Bilingual Text"
        content={output.bilingual}
      />
      <Action.CopyToClipboard
        title="Copy as Markdown"
        content={output.markdown}
      />
    </ActionPanel.Section>
  );
});
function Excerpt({
  aiProvider,
  text,
  analyze,
}: {
  aiProvider: ReturnType<typeof useProvider>;
  text: string;
  analyze: (text: string) => Promise<void>;
}) {
  const { pop } = useNavigation();
  return (
    <Form
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={aiTitle("Analyze Excerpt", aiProvider)}
            onSubmit={({ excerpt }: { excerpt: string }) => {
              const input = inspectReadingInput(excerpt);
              if (!input.sentences) return report(Error(input.error));
              pop();
              void analyze(excerpt.trim());
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description text="Keep the part you want to analyze. This does not edit the saved sentence." />
      <Form.TextArea id="excerpt" title="Excerpt" defaultValue={text} />
    </Form>
  );
}
function SentenceActions({
  aiProvider,
  sentence: p,
  done,
  controls,
  analyze,
}: {
  aiProvider: ReturnType<typeof useProvider>;
  sentence: CollectionSentence;
  done: boolean;
  controls?: React.ReactNode;
  analyze: (text: string, reuse?: boolean) => Promise<void>;
}) {
  const speak = (
    <Action
      title="Speak Original Text"
      icon={Icon.SpeakerHigh}
      onAction={() => {
        const route = excerptSpeechRoute(p.original);
        if (route === "too-long")
          return report(Error("Choose a sentence of up to 250 characters."));
        return speakTexts([p.original], {
          elevenOnly: route === "elevenlabs",
        }).catch(report);
      }}
    />
  );
  return (
    <>
      {!controls && speak}
      <Action
        title={
          done ? "Open Analysis" : aiTitle("Analyze French Text", aiProvider)
        }
        shortcut={!controls ? { modifiers: ["cmd"], key: "return" } : undefined}
        onAction={() => analyze(p.original)}
      />
      {controls}
      {controls && speak}
      <Action.Push
        title={aiTitle("Analyze Selected Excerpt", aiProvider)}
        target={
          <Excerpt
            aiProvider={aiProvider}
            text={p.original}
            analyze={analyze}
          />
        }
      />
      {done && (
        <Action
          title={aiTitle("Analyze as New", aiProvider)}
          onAction={() => analyze(p.original, false)}
        />
      )}
    </>
  );
}

function SentenceNavigation({
  move,
  enter = false,
}: {
  move: (direction: 1 | -1) => void;
  enter?: boolean;
}) {
  return (
    <>
      <Action
        title={enter ? "Start Forward Selection" : "Next Sentence"}
        // Keep the literal Control-N / Control-P navigation pair across platforms.
        // eslint-disable-next-line @raycast/prefer-common-shortcut
        shortcut={{ modifiers: ["ctrl"], key: "n" }}
        onAction={() => move(1)}
      />
      <Action
        title={enter ? "Start Backward Selection" : "Previous Sentence"}
        shortcut={{ modifiers: ["ctrl"], key: "p" }}
        onAction={() => move(-1)}
      />
    </>
  );
}

function nextLayout(layout: Layout): Layout {
  return layout === "interleaved"
    ? "separate"
    : layout === "separate"
      ? "original"
      : "interleaved";
}
type Saved = { revision: string; document: CollectionText };
function Reader({
  collection,
  launch,
  saved,
  collectionActions,
}: Props & { saved?: Saved }) {
  const { id, name } = collection;
  const aiProvider = useProvider("reading");
  const { push, pop } = useNavigation();
  const [record, setRecord] = useState(saved);
  const [mode, setMode] = useState<
    "add" | "append" | "replace" | "edit" | undefined
  >(saved ? undefined : "add");
  const [source, setSource] = useState("");
  const [scope, setScope] = useState("");
  const [draft, setDraft] = useState<CollectionText>();
  const [paths, setPaths] = useState<string[]>([]);
  const staged = useRef(new Set<string>());
  const [tryClipboard, setTryClipboard] = useState(!saved);
  const job = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, search] = useState("");
  const [filter, setFilter] = useState("all");
  const [draftList, setDraftList] = useState(false);
  const [activeId, selectActive] = useState<string>();
  const [reviewId, selectReview] = useState<string>();
  const [list, setList] = useState(false);
  const { value: layout = "interleaved", setValue: setLayout } =
    useLocalStorage<Layout>("collection-text-layout", "interleaved");
  const { value: visible, setValue: setVisible } = useLocalStorage<boolean>(
    "collection-text-translation",
    true,
  );
  const {
    value: position,
    setValue: setPosition,
    isLoading: loadingPosition,
  } = useLocalStorage<string>("collection-text-position-" + id);
  const [page, setPage] = useState<number>();
  const doc = draft ?? record?.document;
  const sentences = doc?.sentences ?? [];
  const [cursor, setCursor] = useState<number>();
  const pendingWrap = useRef<1 | -1 | undefined>(undefined);
  const { value: follow = false, setValue: setFollow } =
    useLocalStorage<boolean>("collection-text-follow-paragraph", false);
  const currentSentence = cursor === undefined ? undefined : sentences[cursor];
  const abortable = useRef<AbortController>(null);
  const {
    data: matches,
    revalidate,
    error: matchError,
    isLoading: matching,
  } = usePromise(
    async (revision: string) => {
      const originals = record?.document.sentences.map((p) => p.original) ?? [];
      return {
        revision,
        ids: await db.sentenceMatches(id, originals, abortable.current?.signal),
      };
    },
    [record?.revision ?? ""],
    {
      execute: !!record && !mode && (!!list || cursor !== undefined),
      abortable,
    },
  );
  const analyzed =
    matches?.revision === record?.revision ? matches?.ids : undefined;
  const reading = useMemo(() => {
    if (!doc || (draft ? draftList : list))
      return { key: "full", markdown: "" };
    const context =
      follow && cursor !== undefined
        ? paragraphContext(doc, cursor, layout)
        : undefined;
    const focus = currentSentence
      ? { id: currentSentence.id, analyzed }
      : undefined;
    return {
      key: context ? "paragraph-" + context.anchor : "full",
      markdown: renderText(context?.document ?? doc, layout, focus).markdown,
    };
  }, [
    doc,
    draft,
    draftList,
    list,
    follow,
    cursor,
    layout,
    currentSentence,
    analyzed,
  ]);
  useEffect(() => {
    const dirs = staged.current;
    return () => {
      job.current?.abort();
      for (const dir of dirs)
        void rm(dir, { recursive: true, force: true }).catch(() => {});
    };
  }, []);
  function clear() {
    setCursor(undefined);
    setDraft(undefined);
    setDraftList(false);
    setSource("");
    setScope("");
    setMode(undefined);
    setPaths([]);
    selectReview(undefined);
    setPage(undefined);
    search("");
    setFilter("all");
    for (const dir of staged.current)
      void rm(dir, { recursive: true, force: true }).catch(report);
    staged.current.clear();
  }
  async function run(task: (controller: AbortController) => Promise<void>) {
    if (job.current) return;
    const c = new AbortController();
    job.current = c;
    setBusy(true);
    try {
      await task(c);
    } catch (e) {
      if (!c.signal.aborted) await report(e);
    } finally {
      job.current = null;
      setBusy(false);
    }
  }
  function analyze(text: string, reuse = true) {
    return run((c) =>
      launch(text, id, reuse, c, push, () => void revalidate()),
    );
  }
  if (mode && !draft)
    return (
      <ImportText
        initialPaste={mode === "add" && tryClipboard}
        text={source}
        setText={setSource}
        scope={scope}
        setScope={setScope}
        paths={paths}
        setPaths={setPaths}
        staged={staged.current}
        review={(d) => {
          setTryClipboard(false);
          setDraftList(false);
          selectReview(undefined);
          setDraft(d);
          setPage(0);
        }}
      />
    );
  if (!doc) return null;
  if (!draft && !activeId && loadingPosition) return <List isLoading />;
  const showList = draft ? draftList : list;
  const toggle = (
    <Action
      title={showList ? "Reading View" : "List View"}
      onAction={() => (draft ? setDraftList(!draftList) : setList(!list))}
    />
  );
  const manage = (
    <ActionPanel.Section title="Text">
      <Action
        title="Append Text"
        onAction={() => {
          clear();
          setMode("append");
        }}
      />
      <Action
        title="Edit Text"
        onAction={() => {
          clear();
          setDraftList(true);
          selectReview(activeId ?? position);
          setDraft(doc);
          setMode("edit");
        }}
      />
      <Action
        title="Replace Text"
        onAction={() => {
          clear();
          setMode("replace");
        }}
      />
      <Action
        title="Remove Text"
        style={Action.Style.Destructive}
        onAction={() =>
          run(async () => {
            if (
              record &&
              (await confirmAlert({
                title: "Remove Text?",
                message:
                  "Remove this text and its configured WebDAV backup? Images and analyses will be kept.",
              }))
            ) {
              await removeCollectionText(id, record.revision);
              pop();
            }
          })
        }
      />
    </ActionPanel.Section>
  );
  const review = draft && (
    <>
      <Action
        title="Save Text"
        shortcut={{ modifiers: ["cmd"], key: "return" }}
        onAction={() =>
          run(async () => {
            if (
              mode === "replace" &&
              !(await confirmAlert({
                title: "Replace Existing Text?",
                message:
                  "All previous sentences will be replaced. Analyses and images will be kept.",
              }))
            )
              return;
            const document = validateText({
              version: 1,
              sentences:
                mode === "append"
                  ? [...(record?.document.sentences ?? []), ...draft.sentences]
                  : draft.sentences,
            });
            const revision = await db.library.save(
              id,
              document,
              record?.revision,
            );
            setList(false);
            setRecord({ revision, document });
            clear();
            void autoBackupReading().catch(report);
          })
        }
      />
      {paths.length > 0 && (
        <Action
          title="Quick Look Images"
          onAction={() => previewImages(paths).catch(report)}
        />
      )}
      {mode !== "edit" && (
        <Action
          title="Return to Import"
          onAction={() => {
            setDraft(undefined);
            search("");
          }}
        />
      )}
      <Action
        title="Discard Draft"
        onAction={() => {
          if (record) clear();
          else pop();
        }}
      />
    </>
  );
  function rememberSentence(next: string) {
    selectActive(next);
    void setPosition(next).catch(report);
  }
  function startSelection(direction: 1 | -1) {
    if (!doc || draft) return;
    const initial = sentenceIndex(doc, activeId ?? position, direction);
    rememberSentence(sentences[initial].id);
    setPage(undefined);
    search("");
    setFilter("all");
    pendingWrap.current = undefined;
    setCursor(initial);
  }
  function move(direction: 1 | -1) {
    if (cursor === undefined || job.current) return;
    const next = moveSentence(
      cursor,
      direction,
      sentences.length,
      follow,
      pendingWrap.current,
    );
    if (next === undefined) {
      pendingWrap.current = direction;
      void showToast({
        title: direction === 1 ? "Last Sentence" : "First Sentence",
        message:
          direction === 1
            ? "Press Control-N again to go to the first sentence."
            : "Press Control-P again to go to the last sentence.",
      }).catch(report);
      return;
    }
    pendingWrap.current = undefined;
    if (next === cursor) return;
    setCursor(next);
    rememberSentence(sentences[next].id);
  }
  const followAction = !draft && (
    <Action
      title={follow ? "Use Full Text" : "Follow Current Paragraph"}
      onAction={() => {
        pendingWrap.current = undefined;
        return setFollow(!follow);
      }}
    />
  );
  if (!showList)
    return (
      <Detail
        key={reading.key}
        isLoading={busy || (!!currentSentence && matching)}
        navigationTitle={
          cursor !== undefined
            ? name +
              " · Sentence " +
              (cursor + 1) +
              " / " +
              sentences.length +
              (follow ? " · Follow Paragraph" : "")
            : (draft ? "Review Text · " : "") +
              name +
              (draft ? " · " + sentences.length + " sentences" : " · Text")
        }
        markdown={
          (draft && sentences.some((p) => p.uncertain)
            ? "**Check OCR or image boundaries in List View.**\n\n"
            : "") + reading.markdown
        }
        actions={
          <ActionPanel>
            {currentSentence ? (
              <>
                <SentenceActions
                  aiProvider={aiProvider}
                  sentence={currentSentence}
                  done={!!analyzed?.has(currentSentence.original)}
                  analyze={analyze}
                />
                <ActionPanel.Section>
                  <SentenceNavigation move={move} />
                  <Action
                    title="Exit Sentence Selection"
                    shortcut={{ modifiers: ["ctrl"], key: "[" }}
                    onAction={() => setCursor(undefined)}
                  />
                  {matchError && (
                    <Action
                      title="Retry Analysis Status"
                      onAction={() => revalidate()}
                    />
                  )}
                </ActionPanel.Section>
              </>
            ) : (
              !draft && (
                <Action
                  title="Select Sentence"
                  onAction={() => startSelection(1)}
                />
              )
            )}
            <Action
              title="Cycle Translation Display"
              shortcut={{ modifiers: ["cmd"], key: "t" }}
              onAction={() => setLayout(nextLayout(layout))}
            />
            {review}
            {followAction}
            {!draft && !currentSentence && (
              <SentenceNavigation enter move={startSelection} />
            )}
            {!currentSentence && toggle}
            <ActionPanel.Submenu title="Translation Display">
              {(["interleaved", "separate", "original"] as const).map(
                (l, i) => (
                  <Action
                    key={l}
                    title={
                      [
                        "Interleaved",
                        "Original Then Translation",
                        "Original Only",
                      ][i]
                    }
                    icon={l === layout ? Icon.Check : undefined}
                    onAction={() => setLayout(l)}
                  />
                ),
              )}
            </ActionPanel.Submenu>
            <Copies
              doc={
                currentSentence
                  ? { version: 1, sentences: [currentSentence] }
                  : doc
              }
              layout={layout}
            />
            <ModelMenu items={["reading", "translation", "ocr"]} />
            {!draft && collectionActions}
            {!draft && !currentSentence && manage}
          </ActionPanel>
        }
      />
    );
  const filtered = sentences.filter(
    (p) =>
      (draft ||
        filter === "all" ||
        analyzed?.has(p.original) === (filter === "analyzed")) &&
      (!query ||
        (p.original + " " + p.translation)
          .toLowerCase()
          .includes(query.toLowerCase())),
  );
  const transient = !!draft || !!query || filter !== "all";
  const { current, rows, selected } = sentencePage(
    filtered,
    page,
    transient ? reviewId : activeId,
    transient ? undefined : position,
  );
  function selectSentence(next: string) {
    if (transient) {
      selectReview(next);
      return;
    }
    // Raycast needs a synchronous controlled selection. Storage is only a
    // resume point and must never drive the cursor during keyboard navigation.
    rememberSentence(next);
  }
  function go(n: number) {
    const first = filtered[n * 30];
    if (!first) return;
    setPage(n);
    selectSentence(first.id);
  }
  const pages = (
    <ActionPanel.Section>
      {current > 0 && (
        <Action title="Previous Page" onAction={() => go(current - 1)} />
      )}
      {filtered.length > (current + 1) * 30 && (
        <Action title="Next Page" onAction={() => go(current + 1)} />
      )}
    </ActionPanel.Section>
  );
  function update(i: number, count: number, ...items: CollectionSentence[]) {
    const next = [...sentences];
    next.splice(i, count, ...items);
    if (next[0]?.start === "continue")
      next[0] = { ...next[0], start: "paragraph" };
    setDraft({ version: 1, sentences: next });
  }
  const controls = (
    <>
      {toggle}
      <Action
        title={visible ? "Hide Translation" : "Show Translation"}
        shortcut={{ modifiers: ["cmd"], key: "t" }}
        onAction={() => setVisible(!visible)}
      />
    </>
  );
  return (
    <List
      isShowingDetail={rows.length > 0}
      isLoading={busy}
      navigationTitle={
        (draft ? "Review Text · " : "") +
        name +
        " · " +
        filtered.length +
        " sentences · Page " +
        (current + 1)
      }
      filtering={false}
      searchText={query}
      onSearchTextChange={(s) => {
        if (s === query) return;
        search(s);
        setPage(s ? 0 : undefined);
      }}
      searchBarPlaceholder="Search sentences"
      selectedItemId={selected}
      onSelectionChange={(s) => {
        if (s && s !== selected && rows.some((p) => p.id === s)) {
          selectSentence(s);
        }
      }}
      searchBarAccessory={
        draft ? undefined : (
          <List.Dropdown
            tooltip="Sentences"
            value={filter}
            onChange={(f) => {
              if (f !== filter) {
                setFilter(f);
                setPage(f === "all" ? undefined : 0);
              }
            }}
          >
            <List.Dropdown.Item title="All Sentences" value="all" />
            <List.Dropdown.Item title="Unanalyzed" value="new" />
            <List.Dropdown.Item title="Analyzed" value="analyzed" />
          </List.Dropdown>
        )
      }
    >
      <List.EmptyView
        title="No Matching Sentences"
        actions={
          <ActionPanel>
            {draft ? (
              <>
                {toggle}
                {review}
              </>
            ) : (
              controls
            )}
          </ActionPanel>
        }
      />
      {rows.map((p) => {
        const i = sentences.indexOf(p),
          next = sentences[i + 1],
          done = !draft && analyzed?.has(p.original);
        return (
          <List.Item
            key={p.id}
            id={p.id}
            title={p.original}
            icon={p.start === "continue" ? undefined : Icon.Paragraph}
            accessories={[
              { text: String(i + 1) },
              ...(done ? [{ icon: Icon.Check, tooltip: "Analyzed" }] : []),
              ...(p.uncertain
                ? [
                    {
                      icon: Icon.Warning,
                      tooltip: "Check OCR or image boundary",
                    },
                  ]
                : []),
            ]}
            detail={
              <List.Item.Detail
                markdown={
                  (p.uncertain ? "**Check OCR or image boundary**\n\n" : "") +
                  md(p.original) +
                  (visible || draft ? "\n\n---\n\n" + md(p.translation) : "")
                }
              />
            }
            actions={
              <ActionPanel>
                {draft ? (
                  <>
                    <Action.Push
                      title="Edit Sentence"
                      target={
                        <EditSentence
                          sentence={p}
                          save={(item) => update(i, 1, item)}
                        />
                      }
                    />
                    {review}
                    {toggle}
                    {i > 0 &&
                      (p.start === "paragraph" || p.start === "continue") && (
                        <Action
                          title={
                            p.start === "continue"
                              ? "Start New Paragraph"
                              : "Join Previous Paragraph"
                          }
                          onAction={() =>
                            update(i, 1, {
                              ...p,
                              start:
                                p.start === "continue"
                                  ? "paragraph"
                                  : "continue",
                            })
                          }
                        />
                      )}
                    {next && (
                      <Action
                        title="Merge with Next"
                        onAction={() =>
                          update(i, 2, {
                            ...p,
                            original: p.original + " " + next.original,
                            translation: p.translation + next.translation,
                            uncertain: p.uncertain || next.uncertain,
                          })
                        }
                      />
                    )}
                    <Action.Push
                      title="Split Sentence"
                      target={
                        <Split
                          sentence={p}
                          save={(a, b) => update(i, 1, a, b)}
                        />
                      }
                    />
                    {sentences.length > 1 && (
                      <Action
                        title="Remove Sentence"
                        onAction={() => update(i, 1)}
                      />
                    )}
                  </>
                ) : (
                  <SentenceActions
                    aiProvider={aiProvider}
                    sentence={p}
                    done={!!done}
                    controls={controls}
                    analyze={analyze}
                  />
                )}
                <ModelMenu items={["reading", "translation", "ocr"]} />
                {pages}
                <Copies
                  doc={{ version: 1, sentences: [p] }}
                  layout="interleaved"
                />
                {!draft && manage}
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}
function Split({
  sentence: p,
  save,
}: {
  sentence: CollectionSentence;
  save: (a: CollectionSentence, b: CollectionSentence) => void;
}) {
  const { pop } = useNavigation();
  return (
    <Form
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Split Sentence"
            onSubmit={({ fr, zh }: { fr: string; zh: string }) => {
              const [a, b, ...extra] = fr.split("\n"),
                [x, y, ...more] = zh.split("\n");
              if (
                extra.length ||
                more.length ||
                ![a, b, x, y].every((v) => v?.trim())
              )
                return report(Error("Use exactly two lines in each field."));
              save(
                { ...p, original: a.trim(), translation: x.trim() },
                {
                  ...p,
                  id: uid(),
                  start: "continue",
                  original: b.trim(),
                  translation: y.trim(),
                },
              );
              pop();
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description text="Insert a newline at the split in each language." />
      <Form.TextArea id="fr" title="Original" defaultValue={p.original} />
      <Form.TextArea id="zh" title="Chinese" defaultValue={p.translation} />
    </Form>
  );
}
