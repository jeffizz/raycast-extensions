import {
  grammarNavigationTitle,
  grammarPage,
  grammarSelection,
} from "./grammar/list-selection";
import { previewImages } from "./ai/reading-quick-look";
import { grammarImagePath, grammarQuickLook } from "./grammar/source-preview";
import { libraryGrammarPayload } from "./ai/reading-analysis";
import { readingDraftScope } from "./ai/reading-history";
import { readingHistory, autoBackupReading } from "./ai/reading-runtime";
import {
  maxTopicDrafts,
  mergeReadingDrafts,
  removeTopicDraft,
  storedReadingDrafts,
} from "./grammar/draft-model";
import {
  Action,
  ActionPanel,
  Clipboard,
  confirmAlert,
  Detail,
  Form,
  Icon,
  List,
  LocalStorage,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { useLocalStorage, usePromise } from "@raycast/utils";
import { displayExampleTranslations } from "./grammar/presentation";
import { legacyDocument, outline, renderDocument } from "./grammar/document";
import { ContentEditor, JSONEditor } from "./grammar/content-editor";
import { GrammarTaxonomy } from "./grammar/taxonomy";
import { ImageExchangeView, ImageParametersForm } from "./grammar/image-views";
import {
  imageConnection,
  imagePreferences,
  type ImageExchange,
  type ImageSettings,
} from "./grammar/image-settings";
import { ImageDraftResponseError } from "./grammar/image-response";
import { pathToFileURL } from "node:url";
import {
  generate,
  getCodexConfig,
  rememberedConfig,
  getConfig,
  type AIConfig,
} from "./ai/client";
import {
  ReanalysisModelPicker,
  type ModelSelection,
} from "./ai/reanalysis-model-picker";
import { useEffect, useRef, useState } from "react";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  draftFromImage,
  draftFromReading,
  inspectSource,
  type GrammarDraft,
  type SourceImage,
} from "./grammar/draft";
import {
  GrammarStore,
  PAGE,
  MAX_NOTE_CATEGORIES,
  type Category,
  type GrammarNote,
  type Hit,
  type SourceMatch,
} from "./grammar/store";

import {
  grammarStore as store,
  grammarImages as images,
  scheduleGrammarBackup,
} from "./grammar/backup";
const imageModelKey = "grammar-image-model-v1";
const report = async (error: unknown) => {
  await showToast({
    style: Toast.Style.Failure,
    title: "Grammar Library",
    message: error instanceof Error ? error.message : String(error),
    primaryAction:
      error instanceof ImageDraftResponseError
        ? {
            title: "Copy Diagnostics",
            onAction: async () => {
              await Clipboard.copy(error.diagnostics);
            },
          }
        : undefined,
    secondaryAction:
      error instanceof ImageDraftResponseError &&
      error.rawResponse !== undefined
        ? {
            title: "Copy Full Response",
            onAction: async () => {
              if (
                await confirmAlert({
                  title: "Copy Full Model Response?",
                  message:
                    "The response may contain private text extracted from your image. Review it before sharing. Only the response body will be copied, not the request or its headers.",
                  primaryAction: { title: "Copy Response" },
                })
              )
                await Clipboard.copy(error.rawResponse!);
            },
          }
        : undefined,
  });
};
const safe = (s: string) =>
  s.replace(
    /[<>&[\]]/g,
    (c) =>
      ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "[": "&#91;", "]": "&#93;" })[
        c
      ] ?? c,
  );
const subtitle = (value?: string | null) =>
  value?.replace(/\s+/g, " ").slice(0, 125) || undefined;
type Refresh = () => void;
type Draft = GrammarDraft & { source?: SourceImage };

function PageActions({
  page,
  more,
  set,
}: {
  page: number;
  more: boolean;
  set: (p: number) => void;
}) {
  return (
    <ActionPanel.Section title="Pages">
      {page > 0 && (
        <Action
          title="Previous Page"
          icon={Icon.ArrowLeft}
          onAction={() => set(page - 1)}
        />
      )}
      {more && (
        <Action
          title="Next Page"
          icon={Icon.ArrowRight}
          onAction={() => set(page + 1)}
        />
      )}
    </ActionPanel.Section>
  );
}

export default function Command() {
  useEffect(scheduleGrammarBackup, []);
  return <GrammarLibrary />;
}

function HierarchyView({ category }: { category?: Category }) {
  const abortable = useRef<AbortController | undefined>(undefined);
  const { data, isLoading, error } = usePromise(
    (id: string | null) => store.hierarchy(id, abortable.current?.signal),
    [category?.id ?? null],
    { abortable, onError: report },
  );
  const title = category?.name ?? "Grammar Library";
  const lines = data?.slice(0, 120).map(({ title, depth }) => {
    const label = safe(title.replace(/\s+/g, " ")).replace(
      /[\\`*_~!]/g,
      "\\$&",
    );
    return "  ".repeat(depth) + "- " + label;
  });
  const markdown = lines?.length
    ? [
        lines.join("\n"),
        (data?.length ?? 0) > 120
          ? "Showing the first 120 items. Open a subcategory to see more of that branch."
          : "",
      ]
        .filter(Boolean)
        .join("\n\n")
    : error
      ? "Could not load the hierarchy."
      : isLoading
        ? ""
        : "No items in this category.";
  return (
    <Detail
      navigationTitle={title + " · Hierarchy"}
      markdown={markdown}
      isLoading={isLoading}
    />
  );
}

function useGrammarOrdering(
  page: number,
  setPage: (page: number) => void,
  refresh: Refresh,
) {
  const running = useRef(false);
  const [selected, setSelected] = useState<string>();
  const move = async (
    kind: Parameters<GrammarStore["moveSibling"]>[0],
    id: string,
    rowId: string,
    step: -1 | 1,
    scope: string | null = null,
  ) => {
    if (running.current) return;
    running.current = true;
    try {
      const destination = await store.moveSibling(kind, id, step, scope);
      if (destination === undefined) return;
      scheduleGrammarBackup();
      setSelected(rowId);
      if (destination !== page) setPage(destination);
      else refresh();
    } catch (error) {
      await report(error);
    } finally {
      running.current = false;
    }
  };
  return {
    selected,
    setSelected: (id: string | null | undefined) =>
      setSelected(id ?? undefined),
    move,
  };
}

function GrammarOrderActions({
  move,
}: {
  move: (step: -1 | 1) => Promise<void>;
}) {
  return (
    <>
      <Action
        title="Move Earlier"
        icon={Icon.ArrowUp}
        shortcut={{ modifiers: ["opt", "shift"], key: "arrowUp" }}
        onAction={() => move(-1)}
      />
      <Action
        title="Move Later"
        icon={Icon.ArrowDown}
        shortcut={{ modifiers: ["opt", "shift"], key: "arrowDown" }}
        onAction={() => move(1)}
      />
    </>
  );
}

function GrammarLibrary({
  selection,
  onPick,
  initialSearch = "",
}: {
  selection?: boolean;
  onPick?: (id: string) => void;
  initialSearch?: string;
} = {}) {
  const imageBatch = useRef<BatchRow[] | undefined>(undefined);
  const [query, setQuery] = useState(initialSearch);
  const [showPreview, setShowPreview] = useState(false);
  const [scope, setScope] = useState<Category[]>([]);
  const [page, setPage] = useState(0);
  const current = scope.at(-1);
  const abortable = useRef<AbortController | undefined>(undefined);
  const {
    data: result,
    isLoading,
    error,
    revalidate,
  } = usePromise(
    async (text: string, parent: string | null, p: number) => {
      const key = { text, parent, page: p };
      const signal = abortable.current?.signal;
      if (text.trim() || selection)
        return {
          ...key,
          hits: await store.search(text, undefined, p, signal),
          categories: [] as Category[],
        };
      const [hits, categories] = await Promise.all([
        store.search("", parent, p, signal),
        store.categories(parent, p, signal),
      ]);
      return { ...key, hits, categories };
    },
    [query, current?.id ?? null, page],
    { abortable, onError: report },
  );
  const data = grammarPage(result, current?.id ?? null, query, page);
  const ordering = useGrammarOrdering(page, setPage, refresh);
  const selected = grammarSelection(data, ordering.selected);
  const activeHit = showPreview
    ? data?.hits.slice(0, PAGE).find((hit) => "hit:" + hit.id === selected)
    : undefined;
  const preview = useGrammarEntry(activeHit?.id);

  function refresh() {
    void revalidate();
    if (activeHit) void preview.revalidate();
  }
  const move = (value: Category[]) => {
    ordering.setSelected(undefined);
    setPage(0);
    setQuery("");
    setScope(value);
  };
  const paging = (
    <PageActions
      page={page}
      more={
        !!data && (data.hits.length > PAGE || data.categories.length > PAGE)
      }
      set={(value) => {
        ordering.setSelected(undefined);
        setPage(value);
      }}
    />
  );
  const actions = (
    <>
      {!selection && (
        <>
          {current && (
            <Action
              title="Go to Parent Category"
              icon={Icon.ArrowLeft}
              shortcut={{ modifiers: ["opt", "shift"], key: "arrowLeft" }}
              onAction={() => move(scope.slice(0, -1))}
            />
          )}
          <ActionPanel.Section title="Library">
            <Action.Push
              title="View Hierarchy"
              icon={Icon.List}
              target={<HierarchyView category={current} />}
            />
            <Action.Push
              title="New Category"
              icon={Icon.NewFolder}
              target={<CategoryForm parent={current?.id} changed={refresh} />}
            />
            <Action.Push
              title="Plan Grammar Library Organization"
              icon={Icon.Network}
              target={<GrammarTaxonomy />}
            />
          </ActionPanel.Section>
          <ActionPanel.Section title="Create Notes">
            <Action.Push
              title="Generate from Topic"
              icon={Icon.Stars}
              target={<GrammarDraftForm changed={refresh} />}
            />
            <Action.Push
              title="Generate from Image"
              icon={Icon.Image}
              target={<ImageForm changed={refresh} />}
            />
            <Action.Push
              title="Generate from Image (Batch)"
              icon={Icon.AppWindowGrid2x2}
              target={<ImageBatch changed={refresh} session={imageBatch} />}
            />
          </ActionPanel.Section>
        </>
      )}
      {paging}
    </>
  );
  return (
    <List
      navigationTitle={
        selection
          ? "Choose Grammar Entry"
          : grammarNavigationTitle(scope, query)
      }
      isShowingDetail={showPreview}
      searchBarPlaceholder="Search titles, aliases, rules, or examples"
      searchText={query}
      selectedItemId={selected}
      onSelectionChange={(id) => {
        if (id && data && grammarSelection(data, id) === id)
          ordering.setSelected(id);
      }}
      onSearchTextChange={(value) => {
        ordering.setSelected(undefined);
        setQuery(value);
        setPage(0);
      }}
      filtering={false}
      throttle
      isLoading={isLoading}
      actions={<ActionPanel>{actions}</ActionPanel>}
    >
      {!query.trim() &&
        data?.categories.slice(0, PAGE).map((c) => (
          <List.Item
            key={c.id}
            id={"category:" + c.id}
            title={`${c.name} (${c.entryCount ?? 0})`}
            icon={Icon.Folder}
            actions={
              <ActionPanel>
                <Action
                  title="Open Category"
                  icon={Icon.Folder}
                  onAction={() => move([...scope, c])}
                />
                <Action.Push
                  title="Rename or Move Category"
                  icon={Icon.Pencil}
                  target={<CategoryForm category={c} changed={refresh} />}
                />
                {!selection && (
                  <GrammarOrderActions
                    move={(step) =>
                      ordering.move("category", c.id, "category:" + c.id, step)
                    }
                  />
                )}
                {actions}
              </ActionPanel>
            }
          />
        ))}
      {data?.hits.slice(0, PAGE).map((h) => (
        <List.Item
          key={h.id}
          id={"hit:" + h.id}
          title={h.title}
          subtitle={subtitle(h.snippet)}
          icon={Icon.Document}
          detail={
            showPreview && activeHit?.id === h.id ? (
              <List.Item.Detail
                isLoading={preview.isLoading}
                markdown={preview.markdown}
              />
            ) : undefined
          }
          accessories={[
            ...h.tags.map((tag) => ({ tag })),
            ...(h.hasImage
              ? [{ icon: Icon.Image, tooltip: "Retained source image" }]
              : []),
          ]}
          actions={
            <ActionPanel>
              {selection ? (
                <Action
                  title="Choose Grammar Note"
                  onAction={() => onPick?.(h.id)}
                />
              ) : (
                <>
                  {!showPreview && (
                    <Action
                      title="Open Grammar Note"
                      icon={Icon.Document}
                      onAction={() => {
                        ordering.setSelected("hit:" + h.id);
                        setShowPreview(true);
                      }}
                    />
                  )}
                  <Action.Push
                    title="Open Full Detail"
                    icon={Icon.Maximize}
                    shortcut={grammarDetailShortcut}
                    target={
                      <EntryView
                        id={h.id}
                        changed={refresh}
                        returnToSplitView
                      />
                    }
                    onPush={() => {
                      ordering.setSelected("hit:" + h.id);
                      setShowPreview(true);
                    }}
                  />
                  <Action.Push
                    title="Related Grammar Notes"
                    icon={Icon.Link}
                    target={<RelatedNotes id={h.id} changed={refresh} />}
                  />
                  {preview.sourceActions(h.id)}
                  <ActionPanel.Section title="Note">
                    <Action.Push
                      title="Edit Grammar Note"
                      icon={Icon.Pencil}
                      target={<EditNoteById id={h.id} changed={refresh} />}
                    />
                    {!query.trim() && (
                      <GrammarOrderActions
                        move={(step) =>
                          ordering.move(
                            "entry",
                            h.id,
                            "hit:" + h.id,
                            step,
                            current?.id ?? null,
                          )
                        }
                      />
                    )}
                  </ActionPanel.Section>
                  <ActionPanel.Section title="Categories">
                    <Action.Push
                      title="Manage Categories"
                      icon={Icon.Folder}
                      target={<ManageCategories id={h.id} changed={refresh} />}
                    />
                    <Action.Push
                      title="Suggest Categories with AI"
                      icon={Icon.Stars}
                      target={<GrammarTaxonomy id={h.id} />}
                    />
                    {current && !query.trim() && (
                      <Action
                        title="Remove from This Category"
                        icon={Icon.MinusCircle}
                        onAction={async () => {
                          try {
                            await store.removeEntryCategory(h.id, current.id);
                            scheduleGrammarBackup();
                            refresh();
                          } catch (error) {
                            await report(error);
                          }
                        }}
                      />
                    )}
                  </ActionPanel.Section>
                </>
              )}
              {actions}
              {!selection && (
                <ActionPanel.Section>
                  <DeleteNoteAction
                    id={h.id}
                    title={h.title}
                    changed={refresh}
                  />
                </ActionPanel.Section>
              )}
            </ActionPanel>
          }
        />
      ))}
      {data || error ? (
        <List.EmptyView
          icon={Icon.Folder}
          title={
            error
              ? "Could Not Load Grammar"
              : query.trim()
                ? "No Matching Grammar"
                : "No Grammar Entries Yet"
          }
          description={
            query.trim()
              ? "Try another title, rule, or French phrase."
              : "Generate a draft from an image or create a category."
          }
          actions={<ActionPanel>{actions}</ActionPanel>}
        />
      ) : null}
    </List>
  );
}

function CategoryOptions({
  id,
  title,
  initial,
  exclude,
}: {
  id: string;
  title: string;
  initial?: string | null;
  exclude?: string;
}) {
  const { data, isLoading } = usePromise(() => store.categoryOptions(), [], {
    onError: report,
  });
  return (
    <Form.Dropdown
      id={id}
      title={title}
      defaultValue={initial ?? ""}
      isLoading={isLoading}
    >
      <Form.Dropdown.Item value="" title="Top Level" />
      {data
        ?.filter((c) => c.id !== exclude)
        .map((c) => (
          <Form.Dropdown.Item key={c.id} value={c.id} title={c.name} />
        ))}
    </Form.Dropdown>
  );
}

function CategoryForm({
  category,
  parent,
  changed,
}: {
  category?: Category;
  parent?: string;
  changed: Refresh;
}) {
  const { pop } = useNavigation();
  const [busy, setBusy] = useState(false);
  return (
    <Form
      navigationTitle={category ? "Rename or Move Category" : "New Category"}
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Category"
            onSubmit={async (v: { name: string; parent: string }) => {
              if (busy) return;
              setBusy(true);
              try {
                await store.saveCategory(
                  v.name,
                  v.parent || null,
                  category?.id,
                );
                scheduleGrammarBackup();
                changed();
                pop();
              } catch (e) {
                await report(e);
              } finally {
                setBusy(false);
              }
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextField id="name" title="Name" defaultValue={category?.name} />
      <CategoryOptions
        id="parent"
        title="Parent Category"
        initial={category?.parent ?? parent}
        exclude={category?.id}
      />
    </Form>
  );
}

function imageFingerprint(source?: SourceImage) {
  return source && createHash("sha256").update(source.bytes).digest("hex");
}

async function findImageImports(source: SourceImage, signal: AbortSignal) {
  const fingerprint = imageFingerprint(source)!;
  await indexRetainedImages(signal);
  return store.imageMatches(fingerprint);
}

async function indexRetainedImages(signal: AbortSignal) {
  let after = "";
  while (true) {
    signal.throwIfAborted();
    const batch = await store.unindexedImages(after);
    if (!batch.length) break;
    for (const item of batch) {
      signal.throwIfAborted();
      if (!grammarImagePath(images, item.image)) continue;
      const hash = createHash("sha256");
      const limit = 3 * 1024 * 1024;
      let bytes = 0;
      try {
        for await (const chunk of createReadStream(join(images, item.image), {
          end: limit,
          signal,
        })) {
          hash.update(chunk);
          bytes += chunk.length;
        }
      } catch (error) {
        signal.throwIfAborted();
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        continue;
      }
      if (bytes && bytes <= limit)
        await store.rememberRetainedImage(
          item.id,
          hash.digest("hex"),
          item.image,
        );
    }
    after = batch[batch.length - 1].id;
  }
}

async function saveImage(source?: SourceImage) {
  if (!source) return "";
  await mkdir(images, { recursive: true, mode: 0o700 });
  const name = randomUUID() + "." + source.extension;
  await writeFile(join(images, name), source.bytes, {
    mode: 0o600,
    flag: "wx",
  });
  return name;
}

function draftDocument(draft?: Draft) {
  return (
    draft?.document ?? legacyDocument(draft?.body ?? "", draft?.examples ?? "")
  );
}

function NoteCategoryPicker({ initial }: { initial: string[] }) {
  const { data, isLoading } = usePromise(() => store.categoryOptions(), [], {
    onError: report,
  });
  if (!data)
    return (
      <Form.Description
        text={isLoading ? "Loading categories…" : "Could not load categories."}
      />
    );
  return (
    <>
      <Form.TagPicker id="categories" title="Categories" defaultValue={initial}>
        {data?.map((c) => (
          <Form.TagPicker.Item key={c.id} value={c.id} title={c.name} />
        ))}
      </Form.TagPicker>
      <Form.Description
        text={`Choose up to ${MAX_NOTE_CATEGORIES} categories. Leave empty to show the note at the top level.`}
      />
    </>
  );
}

function ManageCategories({ id, changed }: { id: string; changed: Refresh }) {
  const { pop } = useNavigation();
  const { data, isLoading, error } = usePromise(
    (id: string) => store.entry(id),
    [id],
    { onError: report },
  );
  const busy = useRef(false);
  if (!data)
    return (
      <Detail
        isLoading={isLoading}
        markdown={error ? "Could not load the note." : ""}
      />
    );
  return (
    <Form
      navigationTitle="Manage Categories"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Categories"
            onSubmit={async ({ categories }: { categories: string[] }) => {
              if (busy.current) return;
              busy.current = true;
              try {
                if (!Array.isArray(categories))
                  throw Error("Categories are not ready.");
                await store.setEntryCategories(id, categories);
                scheduleGrammarBackup();
                changed();
                pop();
              } catch (error) {
                await report(error);
              } finally {
                busy.current = false;
              }
            }}
          />
        </ActionPanel>
      }
    >
      <NoteCategoryPicker initial={data.categories} />
    </Form>
  );
}

const tagIds = ["tag1", "tag2", "tag3"] as const;
type NoteFormValues = {
  title: string;
  aliases: string;
  categories: string[];
  keep?: boolean;
} & Partial<Record<(typeof tagIds)[number], string>>;

function EditNoteById({ id, changed }: { id: string; changed: Refresh }) {
  const { data, isLoading, error } = usePromise(
    (key: string) => store.entry(key),
    [id],
    { onError: report },
  );
  return data ? (
    <EntryForm entry={data} changed={changed} />
  ) : (
    <Detail
      isLoading={isLoading}
      markdown={error ? "Could not load the note." : ""}
    />
  );
}

function DeleteNoteAction({
  id,
  title,
  changed,
}: {
  id: string;
  title: string;
  changed: Refresh;
}) {
  const running = useRef(false);
  return (
    <Action
      title="Delete Grammar Note"
      icon={Icon.Trash}
      style={Action.Style.Destructive}
      onAction={async () => {
        if (running.current) return;
        running.current = true;
        try {
          if (
            !(await confirmAlert({
              title: "Delete Grammar Note?",
              message: `Delete “${title}” and its grammar links? This cannot be undone in the library. Original image files are not deleted.`,
              primaryAction: { title: "Delete Note" },
            }))
          )
            return;
          await store.deleteEntry(id);
          scheduleGrammarBackup();
          changed();
        } catch (error) {
          await report(error);
        } finally {
          running.current = false;
        }
      }}
    />
  );
}

function EntryForm({
  entry,
  category,
  draft,
  changed,
  onDraftSaved,
}: {
  entry?: GrammarNote;
  category?: string;
  draft?: Draft;
  changed: Refresh;
  onDraftSaved?: (id: string) => boolean;
}) {
  const { pop } = useNavigation();
  const [busy, setBusy] = useState(false);
  const [document, setDocument] = useState(
    () => entry?.document ?? draftDocument(draft),
  );
  const [savedId, setSavedId] = useState<string>();
  if (savedId) return <EntryView id={savedId} changed={changed} />;
  return (
    <Form
      navigationTitle={entry ? "Edit Grammar Note" : "New Grammar Note"}
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Grammar Note"
            onSubmit={async (v: NoteFormValues) => {
              if (busy) return;
              if (!Array.isArray(v.categories)) {
                await report(Error("Categories are not ready."));
                return;
              }
              if (!v.title.trim()) {
                await report(Error("Enter a grammar note title."));
                return;
              }
              let image = "";
              let savedId: string;
              setBusy(true);
              try {
                image = await saveImage(v.keep ? draft?.source : undefined);
                savedId = await store.saveEntry(
                  {
                    title: v.title,
                    aliases: v.aliases ?? "",
                    categories: v.categories,
                    document,
                    image: image || entry?.image || "",
                    source: draft?.source?.name ?? entry?.source ?? "",
                    sourceHash: imageFingerprint(draft?.source),
                    sourceImageFile: image,
                    tags: tagIds.map((id) => v[id] ?? ""),
                  },
                  entry?.id,
                );
              } catch (error) {
                if (image)
                  await rm(join(images, image), { force: true }).catch(
                    () => {},
                  );
                await report(error);
                setBusy(false);
                return;
              }
              changed();
              scheduleGrammarBackup();
              if (onDraftSaved) {
                if (!onDraftSaved(savedId)) setSavedId(savedId);
              } else pop();
            }}
          />
          <Action.Push
            title="Edit Content"
            target={<ContentEditor doc={document} apply={setDocument} />}
          />
          <Action.Push
            title="Edit JSON"
            target={<JSONEditor doc={document} apply={setDocument} />}
          />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="title"
        title="Title"
        defaultValue={entry?.title ?? draft?.title}
      />
      <Form.TextField
        id="aliases"
        title="Search Aliases"
        defaultValue={entry?.aliases ?? draft?.aliases}
        placeholder="Separate aliases with commas"
      />
      <NoteCategoryPicker
        initial={entry?.categories ?? (category ? [category] : [])}
      />
      {tagIds.map((id, index) => (
        <Form.TextField
          key={id}
          id={id}
          title={`Tag ${index + 1}`}
          placeholder="Optional, up to 10 characters"
          defaultValue={entry?.tags[index]}
        />
      ))}
      {draft?.source && (
        <Form.Checkbox
          id="keep"
          title="Source Image"
          label="Keep a local copy of this image"
          defaultValue={true}
        />
      )}
    </Form>
  );
}

function RelatedNotes({ id, changed }: { id: string; changed: Refresh }) {
  const { push, pop } = useNavigation();
  const [page, setPage] = useState(0);
  const { data, isLoading, revalidate } = usePromise(
    (p: number) => store.related(id, p),
    [page],
    { onError: report },
  );
  const actions = (
    <>
      <Action
        title="Link Related Note"
        onAction={() =>
          push(
            <GrammarLibrary
              selection
              onPick={(other) => {
                void store
                  .link(id, other)
                  .then(() => {
                    scheduleGrammarBackup();
                    void revalidate();
                    pop();
                  })
                  .catch(report);
              }}
            />,
          )
        }
      />
      <PageActions
        page={page}
        more={(data?.length ?? 0) > PAGE}
        set={setPage}
      />
    </>
  );
  return (
    <List
      navigationTitle="Related Grammar Notes"
      isLoading={isLoading}
      actions={<ActionPanel>{actions}</ActionPanel>}
    >
      {data?.slice(0, PAGE).map((note) => (
        <List.Item
          key={note.id}
          title={note.title}
          actions={
            <ActionPanel>
              <Action.Push
                title="Open Grammar Note"
                icon={Icon.Document}
                target={<EntryView id={note.id} changed={changed} />}
              />
              <Action
                title="Remove Related Link"
                onAction={() =>
                  void store
                    .link(id, note.id, true)
                    .then(() => {
                      scheduleGrammarBackup();
                      return revalidate();
                    })
                    .catch(report)
                }
              />
              {actions}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}

function GrammarDraftForm({
  section,
  changed,
}: {
  section?: GrammarNote;
  changed: Refresh;
}) {
  const { push } = useNavigation();
  const job = useRef<AbortController | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => job.current?.abort(), []);
  return (
    <Form
      navigationTitle={section ? "Revise Grammar Note" : "Generate from Topic"}
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={
              section ? "Generate Revision Draft" : "Generate Grammar Draft"
            }
            onSubmit={async ({ guidance }: { guidance: string }) => {
              if (job.current) return;
              if (section && (!guidance.trim() || guidance.length > 1500)) {
                await report(
                  Error("Enter 1–1,500 characters of revision guidance."),
                );
                return;
              }
              const controller = new AbortController();
              job.current = controller;
              setBusy(true);
              try {
                const input = section
                  ? JSON.stringify({
                      heading: section.title,
                      document: section.document,
                      guidance,
                    })
                  : libraryGrammarPayload(guidance);
                const config = await getConfig();
                controller.signal.throwIfAborted();
                const model = `${config.connection === "codex" ? "Codex CLI" : config.provider} (${config.model})`;
                if (
                  !(await confirmAlert({
                    title: section
                      ? "Send Note for Revision?"
                      : "Send Grammar Topic?",
                    message: section
                      ? `Send this note and your instructions to ${model}. No image will be sent and nothing will be saved automatically.`
                      : `Send only your topic to ${model}. You can review the draft before saving.`,
                    primaryAction: {
                      title: section ? "Generate Revision" : "Generate Draft",
                    },
                  }))
                )
                  return;
                controller.signal.throwIfAborted();
                const draft = (
                  await generate(
                    config,
                    section ? "grammar-revision" : "library-grammar",
                    input,
                    controller.signal,
                  )
                ).items[0]?.grammarDraft;
                controller.signal.throwIfAborted();
                if (!draft?.document)
                  throw Error(
                    "The model did not return a structured grammar draft.",
                  );
                push(
                  <DraftReview
                    draft={draft}
                    original={section}
                    changed={changed}
                  />,
                );
              } catch (e) {
                if (!controller.signal.aborted) await report(e);
              } finally {
                job.current = undefined;
                if (!controller.signal.aborted) setBusy(false);
              }
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="guidance"
        title={section ? "Revision Instructions" : "Grammar Topic"}
        placeholder={
          section
            ? undefined
            : "Enter a question, expression or rule of thumb (up to 1,000 characters)"
        }
      />
    </Form>
  );
}

function useExampleVisibility() {
  const { value: translations, setValue: setTranslations } = useLocalStorage(
    "grammar-example-translations-v1",
    true,
  );
  const { value: notes, setValue: setNotes } = useLocalStorage(
    "grammar-example-notes-v1",
    true,
  );
  return {
    display: {
      notes: notes ?? true,
      translations: translations ?? true,
      escape: safe,
    },
    actions: (
      <>
        <Action
          title={
            (translations ?? true)
              ? "Hide Example Translations"
              : "Show Example Translations"
          }
          onAction={() => setTranslations(!(translations ?? true))}
        />
        <Action
          title={(notes ?? true) ? "Hide Example Notes" : "Show Example Notes"}
          onAction={() => setNotes(!(notes ?? true))}
        />
      </>
    ),
  };
}

function useGrammarEntry(id?: string) {
  const abortable = useRef<AbortController | undefined>(undefined);
  const { value: showUpdated, setValue: setShowUpdated } = useLocalStorage(
    "grammar-show-updated-v1",
    false,
  );
  const { value: inline, setValue: setInline } = useLocalStorage(
    "grammar-inline-examples-v2",
    true,
  );
  const visibility = useExampleVisibility();
  const { data, isLoading, revalidate } = usePromise(
    (key?: string) =>
      key
        ? store.entry(key, abortable.current?.signal)
        : Promise.resolve(undefined),
    [id],
    { abortable, execute: Boolean(id), onError: report },
  );
  const entry = data?.id === id ? data : undefined;
  const sourcePath = entry && grammarImagePath(images, entry.image);
  const sourceURL = sourcePath ? pathToFileURL(sourcePath).href : undefined;
  const sourceActions = (rowId: string) => {
    const source = grammarQuickLook(images, rowId, entry);
    if (!source) return null;
    return (
      <ActionPanel.Section title="Source Image">
        <Action
          title="Quick Look"
          icon={Icon.AppWindow}
          onAction={() => previewImages([source.path]).catch(report)}
        />
      </ActionPanel.Section>
    );
  };

  const markdown = entry
    ? [
        `# ${safe(entry.title)}`,
        showUpdated &&
          `Last updated: ${entry.updatedAt ? new Date(entry.updatedAt).toLocaleString("en-CA") : "Unknown"}`,
        displayExampleTranslations(
          renderDocument(entry.document, inline ?? true, visibility.display),
          visibility.display.translations,
        ),
        sourceURL && `## Source Image\n\n![Source image](<${sourceURL}>)`,
      ]
        .filter(Boolean)
        .join("\n\n")
    : "";
  return {
    data: entry,
    sourceActions,
    sourcePath,
    markdown,
    isLoading,
    revalidate,
    inline,
    setInline,
    showUpdated,
    setShowUpdated,
    visibility,
  };
}

function EntryView({
  id,
  changed,
  returnToSplitView,
}: {
  id: string;
  changed: Refresh;
  returnToSplitView?: boolean;
}) {
  const {
    data,
    sourceActions,
    sourcePath,
    markdown,
    isLoading,
    revalidate,
    inline,
    setInline,
    showUpdated,
    setShowUpdated,
    visibility,
  } = useGrammarEntry(id);
  function refreshEntry() {
    void revalidate();
    changed();
  }
  return (
    <Detail
      navigationTitle={data?.title ?? "Grammar Note"}
      markdown={markdown}
      isLoading={isLoading}
      actions={
        data && (
          <ActionPanel>
            {returnToSplitView && <ReturnToSplitView />}
            <Action.Push
              title="Related Grammar Notes"
              icon={Icon.Link}
              target={<RelatedNotes id={data.id} changed={changed} />}
            />
            <Action.Push
              title="Edit Grammar Note"
              icon={Icon.Pencil}
              target={<EntryForm entry={data} changed={refreshEntry} />}
            />
            {sourceActions(id)}
            <ActionPanel.Section title="Display">
              <Action
                title={
                  inline ? "Show Examples Together" : "Show Examples with Rules"
                }
                icon={Icon.List}
                onAction={() => setInline(!(inline ?? true))}
              />
              {visibility.actions}
              <Action
                title={showUpdated ? "Hide Last Updated" : "Show Last Updated"}
                icon={Icon.Clock}
                onAction={() => setShowUpdated(!showUpdated)}
              />
            </ActionPanel.Section>
            <ActionPanel.Section title="AI">
              <Action.Push
                title="Revise Grammar Note with AI"
                icon={Icon.Stars}
                target={
                  <GrammarDraftForm section={data} changed={refreshEntry} />
                }
              />
              {sourcePath && (
                <Action.Push
                  title="Regenerate from Source Image"
                  icon={Icon.Image}
                  target={
                    <ImageForm
                      sourcePath={sourcePath}
                      original={data}
                      changed={refreshEntry}
                    />
                  }
                />
              )}
              <Action.Push
                title="Suggest Categories with AI"
                icon={Icon.Stars}
                target={<GrammarTaxonomy id={id} />}
              />
            </ActionPanel.Section>
          </ActionPanel>
        )
      }
    />
  );
}

function ExistingImageImports({
  matches,
  changed,
}: {
  matches: SourceMatch[];
  changed: Refresh;
}) {
  return (
    <List
      navigationTitle="Image Already Imported"
      searchBarPlaceholder="Find a saved note"
    >
      <List.Section
        title="This Image Already Has Saved Notes"
        subtitle={
          matches.length > PAGE ? `Showing first ${PAGE} matches` : undefined
        }
      >
        {matches.slice(0, PAGE).map((match) => (
          <List.Item
            key={match.id}
            title={match.title}
            accessories={match.tags.map((tag) => ({ tag }))}
            actions={
              <ActionPanel>
                <Action.Push
                  title="Open Saved Note"
                  target={<EntryView id={match.id} changed={changed} />}
                />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
    </List>
  );
}

type BatchRow = {
  path: string;
  fingerprint?: string;
  matches: SourceMatch[];
  error?: string;
  skipped?: boolean;
};

function ImageBatch({
  changed,
  session,
}: {
  changed: Refresh;
  session: { current: BatchRow[] | undefined };
}) {
  const [rows, setRows] = useState(session.current);
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => running.current?.abort(), []);
  const update = (value: BatchRow[] | undefined) => {
    session.current = value;
    setRows(value);
  };
  const pending = (row: BatchRow) => !row.skipped && !row.matches.length;
  async function scan(paths: string[]) {
    if (running.current) return;
    const unique = [...new Set(paths ?? [])];
    if (!unique.length || unique.length > 100) {
      await report(Error("Choose 1–100 images."));
      return;
    }
    const job = new AbortController();
    running.current = job;
    setBusy(true);
    try {
      await indexRetainedImages(job.signal);
      const result: BatchRow[] = [];
      for (const path of unique) {
        job.signal.throwIfAborted();
        try {
          const source = await inspectSource(path, job.signal);
          const fingerprint = imageFingerprint(source)!;
          result.push({
            path,
            fingerprint,
            matches: await store.imageMatches(fingerprint),
          });
        } catch (error) {
          job.signal.throwIfAborted();
          result.push({
            path,
            matches: [],
            error:
              error instanceof Error ? error.message : "Could not check image.",
          });
        }
      }
      job.signal.throwIfAborted();
      update(result);
    } catch (error) {
      if (!job.signal.aborted) await report(error);
    } finally {
      running.current = undefined;
      if (!job.signal.aborted) setBusy(false);
    }
  }
  const refreshMatches = async () => {
    const current = session.current;
    if (!current) return;
    try {
      const next = [];
      for (const row of current)
        next.push(
          row.fingerprint
            ? { ...row, matches: await store.imageMatches(row.fingerprint) }
            : row,
        );
      if (session.current === current) update(next);
    } catch (error) {
      await report(error);
    }
  };
  if (!rows)
    return (
      <Form
        navigationTitle="Generate from Image (Batch)"
        isLoading={busy}
        actions={
          <ActionPanel>
            <Action.SubmitForm
              title="Check Images"
              onSubmit={({ files }: { files: string[] }) => scan(files)}
            />
          </ActionPanel>
        }
      >
        <Form.FilePicker
          id="files"
          title="Study Images"
          allowMultipleSelection
          canChooseDirectories={false}
        />
        <Form.Description text="Check up to 100 images locally. Generate one draft at a time. Files are not copied or sent during the check." />
      </Form>
    );
  const status = (row: BatchRow) =>
    row.matches.length
      ? row.matches.map((match) => match.title).join(", ")
      : row.skipped
        ? "Skipped"
        : row.error
          ? "Could Not Check: " + row.error
          : "Not Yet Imported";
  const cell = (value: string) =>
    safe(value)
      .replace(/[\\|`*_~]/g, "\\$&")
      .replace(/[\r\n]+/g, " ");
  const summary = [
    "| Image File Path | Grammar Note / Status |",
    "| --- | --- |",
    ...rows.map(
      (row) => "| " + cell(row.path) + " | " + cell(status(row)) + " |",
    ),
  ].join("\n");
  const complete = !rows.some(pending);
  return (
    <List navigationTitle="Image Batch Results" isShowingDetail>
      <List.Item
        title="Batch Summary"
        detail={<List.Item.Detail markdown={summary} />}
        actions={
          <ActionPanel>
            {complete && (
              <Action
                title="Start Next Batch"
                onAction={() => update(undefined)}
              />
            )}
            <Action title="Refresh Matches" onAction={refreshMatches} />
          </ActionPanel>
        }
      />
      {rows.map((row) => (
        <List.Item
          key={row.path}
          title={basename(row.path)}
          subtitle={status(row)}
          detail={
            <List.Item.Detail
              markdown={cell(row.path) + "\n\n" + cell(status(row))}
            />
          }
          actions={
            <ActionPanel>
              {row.matches.map((match) => (
                <Action.Push
                  key={match.id}
                  title={"Open Note: " + match.title}
                  target={<EntryView id={match.id} changed={changed} />}
                />
              ))}
              {pending(row) && !row.error && (
                <Action.Push
                  title="Generate from This Image"
                  target={
                    <ImageForm
                      changed={changed}
                      batchPath={row.path}
                      onSaved={(id) => {
                        void store
                          .entry(id)
                          .then((note) => {
                            if (!session.current) return;
                            update(
                              session.current.map((item) =>
                                item.path === row.path
                                  ? {
                                      ...item,
                                      matches: [
                                        {
                                          id,
                                          title: note.title,
                                          tags: note.tags,
                                        },
                                      ],
                                    }
                                  : item,
                              ),
                            );
                            void refreshMatches();
                          })
                          .catch(report);
                      }}
                    />
                  }
                />
              )}
              {pending(row) && (
                <Action
                  title="Skip Image"
                  onAction={() =>
                    update(
                      (session.current ?? rows).map((item) =>
                        item.path === row.path
                          ? { ...item, skipped: true }
                          : item,
                      ),
                    )
                  }
                />
              )}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}

function ImageForm({
  changed,
  sourcePath,
  original,
  batchPath,
  onSaved,
  batchDepth = batchPath ? 1 : 0,
}: {
  batchPath?: string;
  batchDepth?: number;
  onSaved?: (id: string) => void;
  changed: Refresh;
  sourcePath?: string;
  original?: GrammarNote;
}) {
  const { push } = useNavigation();
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  const {
    value: customize,
    setValue: setCustomize,
    isLoading: loadingSettings,
  } = useLocalStorage("grammar-image-customize-v1", false);
  async function generateImage(
    path: string,
    config: AIConfig,
    guidance: string,
    settings: ImageSettings,
    inspected?: SourceImage,
  ) {
    if (controller.current) return;
    const job = new AbortController();
    controller.current = job;
    setBusy(true);
    let exchange: ImageExchange | undefined;
    try {
      const source = inspected ?? (await inspectSource(path, job.signal));
      const draft = await draftFromImage(
        source,
        config,
        job.signal,
        guidance,
        settings,
        (value) => {
          exchange = value;
        },
      );
      job.signal.throwIfAborted();
      if (draft)
        push(
          <DraftReview
            draft={{ ...draft, source }}
            changed={changed}
            original={original}
            sourcePath={path}
            imageExchange={exchange}
            onSaved={onSaved}
            batchDepth={batchDepth}
          />,
        );
    } catch (e) {
      if (!job.signal.aborted)
        push(<ImageExchangeView exchange={exchange} error={e} />);
    } finally {
      controller.current = undefined;
      if (!job.signal.aborted) setBusy(false);
    }
  }
  return (
    <Form
      navigationTitle={
        sourcePath && !batchPath
          ? "Regenerate Grammar from Image"
          : "Generate Grammar from Image"
      }
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Choose Vision Model"
            onSubmit={async (v: { file: string[]; guidance?: string }) => {
              if (busy || controller.current || loadingSettings) return;
              if (!sourcePath && !batchPath && v.file?.length !== 1) {
                await report(Error("Choose one image."));
                return;
              }
              const job = new AbortController();
              controller.current = job;
              setBusy(true);
              try {
                const inspected = sourcePath
                  ? undefined
                  : await inspectSource(batchPath ?? v.file[0], job.signal);
                if (inspected) {
                  const matches = await findImageImports(inspected, job.signal);
                  job.signal.throwIfAborted();
                  if (matches.length) {
                    push(
                      <ExistingImageImports
                        matches={matches}
                        changed={changed}
                      />,
                    );
                    return;
                  }
                }
                const [active, raw] = await Promise.all([
                  getConfig().catch(getCodexConfig),
                  LocalStorage.getItem<string>(imageModelKey),
                ]);
                job.signal.throwIfAborted();
                let remembered: ModelSelection | undefined;
                try {
                  remembered = raw
                    ? (JSON.parse(raw) as ModelSelection)
                    : undefined;
                } catch {
                  /* Ignore invalid saved preferences. */
                }
                push(
                  <ReanalysisModelPicker
                    vision
                    active={active}
                    remembered={remembered}
                    onChoose={async (config) => {
                      const selection: ModelSelection = {
                        connection:
                          config.connection === "codex"
                            ? "codex"
                            : config.provider,
                        model: config.model,
                      };
                      void LocalStorage.setItem(
                        imageModelKey,
                        JSON.stringify(selection),
                      ).catch(report);
                      try {
                        const key =
                          "grammar-image-parameters-v1:" +
                          JSON.stringify([
                            imageConnection(config),
                            config.model,
                          ]);
                        const raw = await LocalStorage.getItem<string>(key);
                        const saved = imagePreferences(
                          config,
                          raw ? JSON.parse(raw) : undefined,
                        );
                        const generate = (settings: ImageSettings) =>
                          void generateImage(
                            sourcePath ?? batchPath ?? v.file[0],
                            config,
                            v.guidance ?? "",
                            settings,
                            inspected,
                          );
                        if (customize)
                          push(
                            <ImageParametersForm
                              config={config}
                              saved={saved}
                              save={(settings) =>
                                LocalStorage.setItem(
                                  key,
                                  JSON.stringify(settings),
                                )
                              }
                              generate={generate}
                            />,
                          );
                        else generate(saved);
                      } catch (error) {
                        await report(error);
                      }
                    }}
                  />,
                );
              } catch (e) {
                if (!job.signal.aborted) await report(e);
              } finally {
                controller.current = undefined;
                if (!job.signal.aborted) setBusy(false);
              }
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Checkbox
        id="customize"
        title="Request Parameters"
        label="Customize after choosing a model"
        value={customize ?? false}
        onChange={(value) => void setCustomize(value).catch(report)}
      />
      {sourcePath && (
        <Form.TextArea
          id="guidance"
          title="Revision Instructions"
          placeholder="Optional: describe what to keep or change"
        />
      )}
      {batchPath && <Form.Description text={batchPath} />}
      {!sourcePath && !batchPath && (
        <Form.FilePicker
          id="file"
          title="Study Image"
          allowMultipleSelection={false}
          canChooseDirectories={false}
        />
      )}
      <Form.Description
        text={
          sourcePath
            ? "Choose a model to create a fresh draft. Saved notes will not change unless you save an edit."
            : "Choose a PNG or JPEG up to 3 MiB, then select a model that accepts images. Your last choice is remembered for images only."
        }
      />
    </Form>
  );
}

const readingModelKey = "reading-grammar-model-v1";
export async function readingModel() {
  const raw = await LocalStorage.getItem<string>(readingModelKey);
  return raw ? (JSON.parse(raw) as ModelSelection) : undefined;
}
function readingParameters(config: AIConfig) {
  return (
    "reading-grammar-parameters-v1:" +
    JSON.stringify([imageConnection(config), config.model])
  );
}
export function GenerateReadingGrammar({
  text,
  recordId,
  temporary,
  onModelChange,
}: {
  text: string;
  recordId?: string;
  temporary?: boolean;
  onModelChange: () => void;
}) {
  const scope = readingDraftScope(temporary ? "" : (recordId ?? ""), text);
  const cacheKey = "reading-grammar-drafts-v1:" + scope;
  const linkKey = (title: string) =>
    "reading-grammar:" +
    createHash("sha256")
      .update(
        JSON.stringify([scope, title.normalize("NFKC").trim().toLowerCase()]),
      )
      .digest("hex");
  const [input, setInput] = useState("");
  const topic = input.trim();
  const [drafts, setDrafts] = useState<GrammarDraft[]>();
  const [loadingCache, setLoadingCache] = useState(true);
  async function persist(items: GrammarDraft[]) {
    if (recordId) {
      await readingHistory.saveGrammarDrafts(recordId, text, items);
      if (!temporary) void autoBackupReading(recordId).catch(() => {});
    } else await LocalStorage.setItem(cacheKey, JSON.stringify(items));
    setDrafts(items);
  }
  const { push } = useNavigation();
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  const { data: matches, revalidate } = usePromise(
    async (titles: string) => {
      const items = JSON.parse(titles) as { title: string; aliases: string }[];
      const links = await store.readingLinks(
        items.map((item) => linkKey(item.title)),
      );
      return Promise.all(
        items.map(async ({ title, aliases }) => {
          const linked = links.find((link) => link.key === linkKey(title));
          const found = new Map<string, string>();
          for (const term of [title, ...aliases.split(/[,，\n]/)]
            .map((value) => value.trim())
            .filter(Boolean)
            .slice(0, 5))
            for (const hit of (await store.search(term, undefined)).slice(0, 4))
              if (hit.id !== linked?.entry) found.set(hit.id, hit.title);
          return { linked, found: [...found].slice(0, 5) };
        }),
      );
    },
    [
      JSON.stringify(
        (drafts ?? []).map(({ title, aliases }) => ({ title, aliases })),
      ),
    ],
    { onError: report },
  );

  async function deleteManualDraft(index: number) {
    const draft = drafts?.[index];
    if (!drafts || !draft?.supplemental || controller.current) return;
    const job = new AbortController();
    controller.current = job;
    setBusy(true);
    try {
      if (
        !(await confirmAlert({
          title: "Delete Manual Draft?",
          message: `Remove “${draft.title}” from this reading? Saved Grammar Library notes will remain unchanged.`,
          primaryAction: { title: "Delete Draft" },
        })) ||
        job.signal.aborted
      )
        return;
      const next = removeTopicDraft(drafts, index);
      await persist(next);
      setSelected(
        next.length ? "draft:" + Math.min(index, next.length - 1) : undefined,
      );
    } catch (error) {
      if (!job.signal.aborted) await report(error);
    } finally {
      controller.current = undefined;
      if (!job.signal.aborted) setBusy(false);
    }
  }

  async function generateDrafts(
    config: AIConfig,
    settings: ImageSettings,
    subject?: string,
  ) {
    if (controller.current) return;
    const job = new AbortController();
    controller.current = job;
    setBusy(true);
    try {
      const items = await draftFromReading(
        text,
        job.signal,
        config,
        settings,
        subject,
      );
      job.signal.throwIfAborted();
      const next = mergeReadingDrafts(drafts ?? [], items, !!subject);
      await persist(next);
      if (subject)
        setInput((current) => (current.trim() === subject ? "" : current));
      setSelected(next.length ? "draft:0" : undefined);
    } catch (e) {
      if (!job.signal.aborted) await report(e);
    } finally {
      controller.current = undefined;
      if (!job.signal.aborted) setBusy(false);
    }
  }
  async function choose(subject?: string) {
    if (controller.current) return;
    try {
      const active = await getConfig().catch(getCodexConfig);
      push(
        <ReanalysisModelPicker
          remembered={await readingModel()}
          grammar
          active={active}
          onChoose={async (config) => {
            try {
              const key = readingParameters(config);
              const raw = await LocalStorage.getItem<string>(key);
              const saved = imagePreferences(
                config,
                raw ? JSON.parse(raw) : undefined,
              );
              push(
                <ImageParametersForm
                  navigationTitle="Reading Grammar Parameters"
                  config={config}
                  saved={saved}
                  save={async (settings) => {
                    await LocalStorage.setItem(key, JSON.stringify(settings));
                    await LocalStorage.setItem(
                      readingModelKey,
                      JSON.stringify({
                        connection: imageConnection(config),
                        model: config.model,
                      }),
                    );
                    onModelChange();
                  }}
                  generate={(settings) =>
                    void generateDrafts(config, settings, subject)
                  }
                />,
              );
            } catch (error) {
              await report(error);
            }
          }}
        />,
      );
    } catch (error) {
      await report(error);
    }
  }

  async function regenerate(signal?: AbortSignal, subject?: string) {
    try {
      if (
        subject &&
        (drafts ?? []).filter((item) => item.supplemental).length >=
          maxTopicDrafts
      )
        throw Error(
          `Limit of ${maxTopicDrafts} manual drafts. Delete a manual draft before adding another.`,
        );
      const model = await readingModel();
      if (signal?.aborted) return;
      if (!model) return choose(subject);
      const config = await rememberedConfig(model);
      const raw = await LocalStorage.getItem<string>(readingParameters(config));
      if (!signal?.aborted)
        await generateDrafts(
          config,
          imagePreferences(config, raw ? JSON.parse(raw) : undefined),
          subject,
        );
    } catch (error) {
      await report(error);
    }
  }
  useEffect(() => {
    const job = new AbortController();
    async function load() {
      const saved = recordId
        ? (await readingHistory.read(recordId)).grammarDrafts
        : undefined;
      const legacy =
        saved === undefined
          ? await LocalStorage.getItem<string>(cacheKey)
          : undefined;
      if (job.signal.aborted) return;
      if (saved) setDrafts(saved);
      else if (legacy) await persist(storedReadingDrafts(JSON.parse(legacy)));
      else await regenerate(job.signal);
    }
    void load()
      .catch(report)
      .finally(() => {
        if (!job.signal.aborted) setLoadingCache(false);
      });
    return () => job.abort();
  }, []);
  const topicAction = (returnToList?: () => void) =>
    !busy && !loadingCache ? (
      <Action
        title="Generate Grammar Draft for Topic"
        icon={Icon.Stars}
        shortcut={{ modifiers: ["cmd"], key: "return" }}
        onAction={() => {
          returnToList?.();
          if (!topic) return report(Error("Enter a grammar topic first."));
          return regenerate(undefined, topic);
        }}
      />
    ) : null;
  const request =
    busy || loadingCache ? null : (
      <>
        <Action
          title={drafts ? "Regenerate with AI" : "Generate Related Grammar"}
          icon={Icon.Stars}
          onAction={() => regenerate()}
        />
        <Action
          title={
            drafts
              ? "Regenerate with AI (Choose Model)"
              : "Choose Model and Parameters"
          }
          icon={Icon.Gear}
          onAction={() => choose()}
        />
      </>
    );
  const possible = new Map<string, string>();
  const saved = new Map<string, string>();
  drafts?.forEach((_, index) => {
    const related = matches?.[index];
    if (related?.linked) saved.set(related.linked.entry, related.linked.title);
    for (const [id, title] of related?.found ?? []) possible.set(id, title);
  });
  for (const id of saved.keys()) possible.delete(id);
  const [selected, setSelected] = useState<string>();
  const selectedNote = [...saved.keys(), ...possible.keys()].find(
    (id) => "note:" + id === selected,
  );
  const note = useGrammarEntry(selectedNote);
  const visibility = useExampleVisibility();
  const noteDetail = (id: string) =>
    id === selectedNote ? (
      <List.Item.Detail isLoading={note.isLoading} markdown={note.markdown} />
    ) : undefined;
  const refreshNotes = () => {
    void revalidate();
    if (selectedNote) void note.revalidate();
  };
  const noteActions = (id: string) => (
    <ActionPanel>
      <Action.Push
        title="Open Full Detail"
        icon={Icon.Maximize}
        shortcut={grammarDetailShortcut}
        target={<EntryView id={id} changed={refreshNotes} returnToSplitView />}
      />
      {topicAction()}
      <Action.Push
        title="Related Grammar Notes"
        icon={Icon.Link}
        target={<RelatedNotes id={id} changed={refreshNotes} />}
      />
      {note.sourceActions(id)}
      <ActionPanel.Section title="AI">{request}</ActionPanel.Section>
    </ActionPanel>
  );
  return (
    <List
      navigationTitle="Related Grammar"
      filtering={false}
      searchBarPlaceholder="Enter a grammar topic and press ⌘Return to generate a draft…"
      searchText={input}
      onSearchTextChange={setInput}
      isShowingDetail
      selectedItemId={selected}
      onSelectionChange={(id) => setSelected(id ?? undefined)}
      isLoading={busy || loadingCache}
      actions={
        <ActionPanel>
          {topicAction()}
          {request}
        </ActionPanel>
      }
    >
      <List.Section title="Grammar Drafts">
        {drafts?.map((draft, index) => {
          const review = (
            <Action.Push
              title="Review as New Note"
              target={
                <EntryForm
                  draft={draft}
                  changed={revalidate}
                  onDraftSaved={(id) => {
                    void store
                      .bindReading(linkKey(draft.title), id)
                      .then(() => {
                        scheduleGrammarBackup();
                        void revalidate();
                      })
                      .catch(report);
                    return false;
                  }}
                />
              }
            />
          );
          return (
            <List.Item
              key={index}
              id={"draft:" + index}
              accessories={
                draft.supplemental
                  ? [{ icon: Icon.Pencil, tooltip: "Manually Generated Draft" }]
                  : undefined
              }
              title={draft.title}
              icon={Icon.Document}
              detail={
                (selected ?? "draft:0") === "draft:" + index ? (
                  <List.Item.Detail
                    markdown={readingDraftMarkdown(draft, visibility)}
                  />
                ) : undefined
              }
              actions={
                <ActionPanel>
                  <Action.Push
                    title="Open Full Detail"
                    icon={Icon.Maximize}
                    shortcut={grammarDetailShortcut}
                    target={
                      <ReadingGrammarDetail
                        draft={draft}
                        review={review}
                        topicAction={topicAction}
                      />
                    }
                  />
                  {topicAction()}
                  {review}
                  {visibility.actions}
                  {request}
                  {draft.supplemental && !busy && !loadingCache && (
                    <Action
                      title="Delete Manual Draft"
                      icon={Icon.Trash}
                      style={Action.Style.Destructive}
                      onAction={() => deleteManualDraft(index)}
                    />
                  )}
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>
      <List.Section title="Saved Grammar Notes">
        {[...saved].map(([id, title]) => (
          <List.Item
            key={id}
            id={"note:" + id}
            detail={noteDetail(id)}
            title={title}
            icon={Icon.Document}
            actions={noteActions(id)}
          />
        ))}
      </List.Section>
      <List.Section title="Possible Local Matches">
        {[...possible].map(([id, title]) => (
          <List.Item
            key={id}
            id={"note:" + id}
            detail={noteDetail(id)}
            title={title}
            icon={Icon.MagnifyingGlass}
            actions={noteActions(id)}
          />
        ))}
      </List.Section>
      <List.EmptyView
        title={
          drafts ? "No Grammar Drafts Returned" : "Explore Related Grammar"
        }
        description="Analyze the original excerpt separately. The existing reading analysis will not change."
        actions={
          <ActionPanel>
            {topicAction()}
            {request}
          </ActionPanel>
        }
      />
    </List>
  );
}

const grammarDetailShortcut: NonNullable<
  React.ComponentProps<typeof Action>["shortcut"]
> = { modifiers: ["cmd"], key: "h" };

function ReturnToSplitView() {
  const { pop } = useNavigation();
  return (
    <Action
      title="Return to Split View"
      icon={Icon.Sidebar}
      shortcut={grammarDetailShortcut}
      onAction={pop}
    />
  );
}

function readingDraftMarkdown(
  draft: GrammarDraft,
  visibility: ReturnType<typeof useExampleVisibility>,
) {
  return displayExampleTranslations(
    renderDocument(draftDocument(draft), true, visibility.display),
    visibility.display.translations,
  );
}

function ReadingGrammarDetail({
  topicAction,
  draft,
  review,
}: {
  draft: GrammarDraft;
  review: React.ReactNode;
  topicAction: (returnToList: () => void) => React.ReactNode;
}) {
  const { pop } = useNavigation();
  const visibility = useExampleVisibility();
  return (
    <Detail
      navigationTitle={draft.title}
      markdown={readingDraftMarkdown(draft, visibility)}
      actions={
        <ActionPanel>
          <ReturnToSplitView />
          {topicAction(pop)}
          {review}
          {visibility.actions}
        </ActionPanel>
      }
    />
  );
}

function DraftReview({
  draft,
  changed,
  original,
  sourcePath,
  imageExchange,
  onSaved,
  batchDepth = 0,
}: {
  draft: Draft;
  batchDepth?: number;
  onSaved?: (id: string) => void;
  changed: Refresh;
  original?: GrammarNote;
  sourcePath?: string;
  imageExchange?: ImageExchange;
}) {
  const visibility = useExampleVisibility();
  const [saved, setSaved] = useState<string>();
  const { push, pop } = useNavigation();
  const { data, isLoading } = usePromise(
    async (title: string, aliases: string) => {
      const terms = [
        ...new Set([
          title,
          ...aliases
            .split(/[,\n]/)
            .map((x) => x.trim())
            .filter(Boolean),
        ]),
      ].slice(0, 5);
      const results = new Map<string, Hit>();
      for (const term of terms.filter(Boolean))
        for (const h of (await store.search(term, undefined)).slice(0, 5))
          if (!results.has(h.id)) results.set(h.id, h);
      return [...results.values()].slice(0, 12);
    },
    [draft.title, draft.aliases],
    { onError: report },
  );
  const finishSave = (id: string, extraViews: number) => {
    draft.source = undefined;
    onSaved?.(id);
    if (batchDepth > 0) {
      // Remove the save form, draft preview, and all image-flow views.
      for (let i = 0; i < batchDepth + 2 + extraViews; i++) pop();
      push(<EntryView id={id} changed={changed} />);
      return true;
    }
    setSaved(id);
    return false;
  };
  const done = (id: string) => finishSave(id, 0);
  const preview = [
    `# ${safe(draft.title || "Untitled Grammar Draft")}`,
    draft.aliases && `**Search Aliases:** ${safe(draft.aliases)}`,
    !draft.title &&
      "The model returned content without a title. Enter a title before saving as a new note, or review a replacement for the existing note.",
    displayExampleTranslations(
      renderDocument(draftDocument(draft), true, visibility.display),
      visibility.display.translations,
    ),
    draft.document &&
      outline(draft.document.blocks).some(({ block }) =>
        block.examples?.some((example) => !example.zh?.trim()),
      ) &&
      "Some examples have no Chinese translation. Check before saving.",
    draft.notes && `## Check Before Saving\n\n${safe(draft.notes)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  if (saved) return <EntryView id={saved} changed={changed} />;
  const create = (
    <Action.Push
      title="Review as New Note"
      target={<EntryForm draft={draft} changed={changed} onDraftSaved={done} />}
    />
  );
  return (
    <List
      navigationTitle="Review Grammar Draft"
      isShowingDetail
      isLoading={isLoading}
    >
      <List.Item
        title="Draft Preview"
        subtitle={
          data?.length ? "Possible matches below" : "No local match found"
        }
        detail={<List.Item.Detail markdown={preview} />}
        actions={
          <ActionPanel>
            {create}
            {original && (
              <Action.Push
                title="Review Replacement for This Note"
                target={
                  <EntryForm
                    entry={{
                      ...original,
                      document: draftDocument(draft),
                    }}
                    changed={changed}
                    onDraftSaved={done}
                  />
                }
              />
            )}
            {original && (
              <Action.Push
                title="Compare Saved Note"
                target={<EntryView id={original.id} changed={changed} />}
              />
            )}
            <Action.Push
              title="Suggest Categories with AI"
              icon={Icon.Stars}
              target={<GrammarTaxonomy draft={draft} />}
            />
            {imageExchange && (
              <Action.Push
                title="View Image Request Details"
                target={<ImageExchangeView exchange={imageExchange} />}
              />
            )}
            {sourcePath && (
              <Action.Push
                title="Regenerate from Source Image"
                target={
                  <ImageForm
                    sourcePath={sourcePath}
                    original={original}
                    changed={changed}
                    onSaved={onSaved}
                    batchDepth={batchDepth ? batchDepth + 2 : 0}
                  />
                }
              />
            )}
            {visibility.actions}
            <Action.Push
              title="Search Grammar Library"
              target={<GrammarLibrary initialSearch={draft.title} />}
            />
          </ActionPanel>
        }
      />
      <List.Section title="Possible Local Matches">
        {data?.map((h) => (
          <List.Item
            key={h.id}
            title={h.title}
            subtitle={subtitle(h.snippet)}
            detail={<List.Item.Detail markdown={preview} />}
            actions={
              <ActionPanel>
                {create}
                <Action.Push
                  title="Open Existing Note"
                  target={<EntryView id={h.id} changed={changed} />}
                />
                <Action.Push
                  title="Review Merge into Existing Note"
                  target={
                    <DraftMerge
                      id={h.id}
                      draft={draft}
                      changed={changed}
                      onDraftSaved={done}
                    />
                  }
                />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
    </List>
  );
}

function DraftMerge({
  id,
  draft,
  changed,
  onDraftSaved,
}: {
  id: string;
  draft: Draft;
  changed: Refresh;
  onDraftSaved: (id: string) => boolean;
}) {
  const { data, isLoading } = usePromise(
    (key: string) => store.entry(key),
    [id],
    { onError: report },
  );
  return data ? (
    <EntryForm
      entry={{
        ...data,
        document: {
          version: 1,
          blocks: [...data.document.blocks, ...draftDocument(draft).blocks],
        },
      }}
      draft={draft}
      changed={changed}
      onDraftSaved={onDraftSaved}
    />
  ) : (
    <Detail markdown="" isLoading={isLoading} />
  );
}

export function ReadingGrammar({
  items,
  recordId,
}: {
  items: { quote: string; label: string; explanation: string }[];
  recordId?: string;
}) {
  const { push, pop } = useNavigation();
  const keys = items.map((i) =>
    recordId
      ? createHash("sha256")
          .update(JSON.stringify([recordId, i.label, i.quote]))
          .digest("hex")
      : "",
  );
  const { data, isLoading, revalidate } = usePromise(
    async (serialized: string, labels: string) => {
      const links = await store.readingLinks(JSON.parse(serialized));
      const matches: Record<string, boolean> = {};
      for (const name of new Set<string>(JSON.parse(labels)))
        matches[name] = (await store.search(name, undefined)).length > 0;
      return { links, matches };
    },
    [
      JSON.stringify(keys.filter(Boolean)),
      JSON.stringify(items.map((i) => i.label)),
    ],
    { onError: report },
  );
  return (
    <List
      navigationTitle="Grammar from Reading"
      isShowingDetail
      isLoading={isLoading}
    >
      {items.map((item, index) => {
        const key = keys[index];
        const link = data?.links.find((value) => value.key === key);
        const status = link
          ? "Linked: " + link.title
          : data
            ? data.matches[item.label]
              ? "Possible local match"
              : "No title or rule match found"
            : undefined;
        return (
          <List.Item
            key={index}
            title={item.label}
            subtitle={status}
            detail={
              <List.Item.Detail
                markdown={safe(item.quote) + "\n\n" + safe(item.explanation)}
              />
            }
            actions={
              <ActionPanel>
                {link && (
                  <Action.Push
                    title="Open Linked Grammar"
                    target={<EntryView id={link.entry} changed={revalidate} />}
                  />
                )}
                <Action.Push
                  title="Find in Grammar Library"
                  target={<GrammarLibrary initialSearch={item.label} />}
                />
                {key && (
                  <Action
                    title={
                      link ? "Change Grammar Link" : "Link to Saved Grammar"
                    }
                    icon={Icon.Link}
                    onAction={() =>
                      push(
                        <GrammarLibrary
                          selection
                          initialSearch={item.label}
                          onPick={(entry) => {
                            void store
                              .bindReading(key, entry)
                              .then(() => {
                                scheduleGrammarBackup();
                                void revalidate();
                                pop();
                              })
                              .catch(report);
                          }}
                        />,
                      )
                    }
                  />
                )}
                {link && (
                  <Action
                    title="Remove Grammar Link"
                    onAction={() =>
                      void store
                        .bindReading(key, "")
                        .then(() => {
                          scheduleGrammarBackup();
                          return revalidate();
                        })
                        .catch(report)
                    }
                  />
                )}
                <Action.Push
                  title="Review Grammar Draft"
                  target={
                    <DraftReview
                      draft={{
                        title: item.label,
                        aliases: "",
                        heading: "Usage",
                        body: item.explanation,
                        examples: item.quote,
                        notes:
                          "Check that this is a reusable grammar rule, not a vocabulary collocation. The quoted text may be a fragment.",
                      }}
                      changed={() => void revalidate()}
                    />
                  }
                />
              </ActionPanel>
            }
          />
        );
      })}
      <List.EmptyView title="No Grammar Candidates in This Analysis" />
    </List>
  );
}
