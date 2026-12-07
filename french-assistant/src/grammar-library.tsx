import {
  Action,
  ActionPanel,
  Clipboard,
  confirmAlert,
  Detail,
  environment,
  Form,
  Icon,
  List,
  LocalStorage,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { useLocalStorage, usePromise } from "@raycast/utils";
import {
  displayExampleTranslations,
  exampleMarkdown,
} from "./grammar/presentation";
import { legacyDocument, outline, renderDocument } from "./grammar/document";
import { ContentEditor, JSONEditor } from "./grammar/content-editor";
import { suggestPlacement } from "./grammar/placement";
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
import { join } from "node:path";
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
  type Category,
  type Entry,
  type Section,
  type SourceMatch,
} from "./grammar/store";

const store = new GrammarStore(join(environment.supportPath, "grammar-v2"));
const images = join(store.directory, "images");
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
  ) => {
    if (running.current) return;
    running.current = true;
    try {
      const destination = await store.moveSibling(kind, id, step);
      if (destination === undefined) return;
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
        shortcut={{ modifiers: ["opt", "shift"], key: "arrowUp" }}
        onAction={() => move(-1)}
      />
      <Action
        title="Move Later"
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
  onPick?: (id: string, section: string | null) => void;
  initialSearch?: string;
} = {}) {
  const [query, setQuery] = useState(initialSearch);
  const [scope, setScope] = useState<Category[]>([]);
  const [page, setPage] = useState(0);
  const current = scope.at(-1);
  const abortable = useRef<AbortController | undefined>(undefined);
  const { data, isLoading, revalidate } = usePromise(
    async (text: string, parent: string | null, p: number) => {
      const signal = abortable.current?.signal;
      if (text.trim() || selection)
        return {
          hits: await store.search(text, undefined, p, signal),
          categories: [] as Category[],
        };
      const [hits, categories] = await Promise.all([
        store.search("", parent, p, signal),
        store.categories(parent, p, signal),
      ]);
      return { hits, categories };
    },
    [query, current?.id ?? null, page],
    { abortable, onError: report },
  );
  const refresh: Refresh = () => {
    void revalidate();
  };
  const ordering = useGrammarOrdering(page, setPage, refresh);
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
      set={setPage}
    />
  );
  const actions = (
    <>
      {!selection && (
        <ActionPanel.Section>
          <Action.Push
            title="View Hierarchy"
            icon={Icon.List}
            target={<HierarchyView category={current} />}
          />
          <Action.Push
            title="Generate from Image"
            icon={Icon.Image}
            target={<ImageForm changed={refresh} />}
          />
          <Action.Push
            title="New Category"
            icon={Icon.Folder}
            target={<CategoryForm parent={current?.id} changed={refresh} />}
          />
        </ActionPanel.Section>
      )}
      {paging}
    </>
  );
  return (
    <List
      navigationTitle={
        selection
          ? "Choose Grammar Entry"
          : query.trim()
            ? "Search Grammar Library"
            : scope.map((c) => c.name).join(" › ") || "Grammar Library"
      }
      searchBarPlaceholder="Search titles, aliases, rules, or examples"
      searchText={query}
      selectedItemId={ordering.selected}
      onSelectionChange={ordering.setSelected}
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
      {!selection && !query.trim() && current && (
        <List.Item
          title="Parent Category"
          icon={Icon.ArrowUp}
          actions={
            <ActionPanel>
              <Action
                title="Go to Parent Category"
                onAction={() => move(scope.slice(0, -1))}
              />
              {actions}
            </ActionPanel>
          }
        />
      )}
      {!query.trim() &&
        data?.categories.slice(0, PAGE).map((c) => (
          <List.Item
            key={c.id}
            id={"category:" + c.id}
            title={c.name}
            icon={Icon.Folder}
            actions={
              <ActionPanel>
                <Action
                  title="Open Category"
                  onAction={() => move([...scope, c])}
                />
                <Action.Push
                  title="Rename or Move Category"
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
          key={h.id + ":" + (h.section ?? "")}
          id={"hit:" + h.id + ":" + (h.section ?? "")}
          title={h.title}
          subtitle={subtitle([h.label, h.snippet].filter(Boolean).join(" — "))}
          icon={h.section ? Icon.Pencil : Icon.Document}
          actions={
            <ActionPanel>
              {selection ? (
                <Action
                  title="Choose Entry"
                  onAction={() => onPick?.(h.id, h.section)}
                />
              ) : h.section ? (
                <Action.Push
                  title="Open Matching Section"
                  target={<SectionView id={h.section} changed={refresh} />}
                />
              ) : (
                <Action.Push
                  title="Open Grammar Entry"
                  target={<EntryView id={h.id} changed={refresh} />}
                />
              )}
              {!selection && !query.trim() && !h.section && (
                <GrammarOrderActions
                  move={(step) =>
                    ordering.move("entry", h.id, "hit:" + h.id + ":", step)
                  }
                />
              )}
              {h.section && !selection && (
                <Action.Push
                  title="Open Grammar Entry"
                  target={<EntryView id={h.id} changed={refresh} />}
                />
              )}
              {actions}
            </ActionPanel>
          }
        />
      ))}
      <List.EmptyView
        icon={Icon.Folder}
        title={query.trim() ? "No Matching Grammar" : "No Grammar Entries Yet"}
        description={
          query.trim()
            ? "Try another title, rule, or French phrase."
            : "Generate a draft from an image or create a category."
        }
        actions={<ActionPanel>{actions}</ActionPanel>}
      />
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
  const known = await store.imageMatches(fingerprint);
  if (known.length) return known;
  let after = "";
  while (true) {
    signal.throwIfAborted();
    const batch = await store.unindexedImages(after);
    if (!batch.length) break;
    for (const item of batch) {
      signal.throwIfAborted();
      if (!imageURL(item.image)) continue;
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
  return store.imageMatches(fingerprint);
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

function EntryForm({
  entry,
  category,
  draft,
  changed,
  done,
}: {
  entry?: Entry;
  category?: string;
  draft?: Draft;
  changed: Refresh;
  done?: Refresh;
}) {
  const { pop } = useNavigation();
  const [busy, setBusy] = useState(false);
  const [document, setDocument] = useState(() => draftDocument(draft));
  return (
    <Form
      navigationTitle={entry ? "Edit Grammar Entry" : "New Grammar Entry"}
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Grammar Entry"
            onSubmit={async (v: {
              title: string;
              aliases: string;
              category: string;
              heading?: string;
              keep?: boolean;
              sourceNote?: string;
            }) => {
              if (busy) return;
              if (!v.title.trim() || (!entry && !v.heading?.trim())) {
                await report(
                  Error(
                    entry
                      ? "Enter an entry title."
                      : "Enter an entry title and a first section title.",
                  ),
                );
                return;
              }
              setBusy(true);
              let image = "";
              try {
                image = await saveImage(v.keep ? draft?.source : undefined);
                await store.saveEntry(
                  { ...v, category: v.category || null },
                  entry?.id,
                  entry
                    ? undefined
                    : {
                        title: v.heading ?? "Overview",
                        document,
                        image,
                        source: draft?.source?.name ?? "",
                        sourceHash: imageFingerprint(draft?.source),
                        sourceImageFile: image,
                        sourceNote: v.sourceNote,
                      },
                );
              } catch (e) {
                if (image)
                  await rm(join(images, image), { force: true }).catch(
                    () => {},
                  );
                await report(e);
                setBusy(false);
                return;
              }
              changed();
              done?.();
              pop();
            }}
          />
          {!entry && (
            <>
              <Action.Push
                title="Edit Content"
                target={<ContentEditor doc={document} apply={setDocument} />}
              />
              <Action.Push
                title="Edit JSON"
                target={<JSONEditor doc={document} apply={setDocument} />}
              />
            </>
          )}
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
      <CategoryOptions
        id="category"
        title="Category"
        initial={entry?.category ?? category}
      />
      {!entry && (
        <>
          <Form.TextField
            id="heading"
            title="First Section"
            defaultValue={draft?.heading ?? "Overview"}
          />
          <Form.Description
            text={`${document.blocks.length} content blocks. Use Edit Content or Edit JSON in Actions.`}
          />
          {draft?.source && <SourceImageNoteField />}
          {draft?.source && (
            <Form.Checkbox
              id="keep"
              title="Source Image"
              label="Keep a local copy of this image"
              defaultValue={false}
            />
          )}
        </>
      )}
    </Form>
  );
}

function SourceImageNoteField({ note }: { note?: string }) {
  return (
    <Form.TextField
      id="sourceNote"
      title="Source Image Note"
      placeholder="e.g. A1-01"
      defaultValue={note}
    />
  );
}

function SectionForm({
  entry,
  section,
  draft,
  changed,
  done,
}: {
  entry: string;
  section?: Section;
  draft?: Draft;
  changed: Refresh;
  done?: Refresh;
}) {
  const { pop } = useNavigation();
  const [busy, setBusy] = useState(false);
  const [document, setDocument] = useState(
    () => section?.document ?? draftDocument(draft),
  );
  return (
    <Form
      navigationTitle={section ? "Edit Grammar Section" : "Add Grammar Section"}
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Grammar Section"
            onSubmit={async (v: {
              title: string;
              keep?: boolean;
              sourceNote?: string;
            }) => {
              if (busy) return;
              if (!v.title.trim()) {
                await report(Error("Enter a section title."));
                return;
              }
              setBusy(true);
              let image = "";
              try {
                image = await saveImage(v.keep ? draft?.source : undefined);
                await store.saveSection(
                  entry,
                  {
                    ...v,
                    document,
                    image: image || section?.image || "",
                    source: draft?.source?.name ?? section?.source ?? "",
                    sourceHash: imageFingerprint(draft?.source),
                    sourceImageFile: image,
                    sourceNote: v.sourceNote,
                  },
                  section?.id,
                );
              } catch (e) {
                if (image)
                  await rm(join(images, image), { force: true }).catch(
                    () => {},
                  );
                await report(e);
                setBusy(false);
                return;
              }
              changed();
              done?.();
              pop();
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
        title="Section Title"
        defaultValue={section?.title ?? draft?.heading}
      />
      <Form.Description
        text={`${document.blocks.length} content blocks. Use Edit Content or Edit JSON in Actions.`}
      />
      {(draft?.source ||
        section?.source ||
        section?.image ||
        section?.sourceNote) && (
        <SourceImageNoteField note={section?.sourceNote} />
      )}
      {draft?.source && (
        <Form.Checkbox
          id="keep"
          title="Source Image"
          label="Keep a local copy of this image"
          defaultValue={false}
        />
      )}
    </Form>
  );
}

function EntryView({ id, changed }: { id: string; changed: Refresh }) {
  const { push, pop } = useNavigation();
  const [page, setPage] = useState(0);
  const { data, isLoading, revalidate } = usePromise(
    async (id: string, p: number) => {
      const [entry, sections, related] = await Promise.all([
        store.entry(id),
        store.sections(id, p),
        store.related(id, p),
      ]);
      return { entry, sections, related };
    },
    [id, page],
    { onError: report },
  );
  const refresh = () => {
    void revalidate();
    changed();
  };
  const ordering = useGrammarOrdering(page, setPage, refresh);
  const actions = (
    <>
      {data && (
        <Action.Push
          title="Edit Grammar Entry"
          target={<EntryForm entry={data.entry} changed={refresh} />}
        />
      )}
      <Action.Push
        title="Add Section"
        icon={Icon.Plus}
        target={<SectionForm entry={id} changed={refresh} />}
      />
      <Action
        title="Link Related Entry"
        icon={Icon.Link}
        onAction={() =>
          push(
            <GrammarLibrary
              selection
              onPick={(other) =>
                void store
                  .link(id, other)
                  .then(() => {
                    refresh();
                    pop();
                  })
                  .catch(report)
              }
            />,
          )
        }
      />
      <PageActions
        page={page}
        more={
          !!data && (data.sections.length > PAGE || data.related.length > PAGE)
        }
        set={setPage}
      />
    </>
  );
  return (
    <List
      selectedItemId={ordering.selected}
      onSelectionChange={ordering.setSelected}
      navigationTitle={data?.entry.title ?? "Grammar Entry"}
      isLoading={isLoading}
      actions={<ActionPanel>{actions}</ActionPanel>}
    >
      <List.Section title="Sections">
        {data?.sections.slice(0, PAGE).map((s) => (
          <List.Item
            key={s.id}
            id={"section:" + s.id}
            title={s.title}
            icon={Icon.Pencil}
            actions={
              <ActionPanel>
                <Action.Push
                  title="Open Section"
                  target={<SectionView id={s.id} changed={refresh} />}
                />
                <GrammarOrderActions
                  move={(step) =>
                    ordering.move("section", s.id, "section:" + s.id, step)
                  }
                />
                {actions}
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
      <List.Section title="Related Grammar">
        {data?.related.slice(0, PAGE).map((e) => (
          <List.Item
            title={e.title}
            icon={Icon.Link}
            actions={
              <ActionPanel>
                <Action.Push
                  title="Open Related Entry"
                  target={<EntryView id={e.id} changed={refresh} />}
                />
                <Action
                  title="Remove Related Link"
                  onAction={() =>
                    void store.link(id, e.id, true).then(refresh).catch(report)
                  }
                />
                {actions}
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
      <List.EmptyView
        title="No Sections on This Page"
        actions={<ActionPanel>{actions}</ActionPanel>}
      />
    </List>
  );
}

function imageURL(file: string) {
  if (!/^[a-f0-9-]{36}\.(png|jpg|webp)$/.test(file)) return;
  return pathToFileURL(join(images, file)).href;
}

function ReviseSection({
  section,
  changed,
}: {
  section: Section;
  changed: Refresh;
}) {
  const { push } = useNavigation();
  const job = useRef<AbortController | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => job.current?.abort(), []);
  return (
    <Form
      navigationTitle="Revise Grammar Section"
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Generate Revision Draft"
            onSubmit={async ({ guidance }: { guidance: string }) => {
              if (job.current) return;
              if (!guidance.trim() || guidance.length > 1500) {
                await report(
                  Error("Enter 1–1,500 characters of revision guidance."),
                );
                return;
              }
              const controller = new AbortController();
              job.current = controller;
              setBusy(true);
              try {
                const config = await getConfig();
                if (
                  !(await confirmAlert({
                    title: "Send Section for Revision?",
                    message: `Send this section and your instructions to ${config.connection === "codex" ? "Codex CLI" : config.provider} (${config.model}). No image will be sent and nothing will be saved automatically.`,
                    primaryAction: { title: "Generate Revision" },
                  }))
                )
                  return;
                controller.signal.throwIfAborted();
                const document = section.document;
                const draft = (
                  await generate(
                    config,
                    "grammar-revision",
                    JSON.stringify({
                      heading: section.title,
                      document,
                      guidance,
                    }),
                    controller.signal,
                  )
                ).items[0]?.grammarDraft;
                controller.signal.throwIfAborted();
                if (!draft?.document)
                  throw Error(
                    "The model did not return a structured revision.",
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
      <Form.TextArea id="guidance" title="Revision Instructions" />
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

function SectionView({ id, changed }: { id: string; changed: Refresh }) {
  const { value: inline, setValue: setInline } = useLocalStorage(
    "grammar-inline-examples-v2",
    true,
  );
  const visibility = useExampleVisibility();
  const { data, isLoading, revalidate } = usePromise(
    (key: string) => store.section(key),
    [id],
    { onError: report },
  );
  const sourceURL = data?.image ? imageURL(data.image) : undefined;

  const markdown = data
    ? [
        `# ${safe(data.title)}`,
        displayExampleTranslations(
          renderDocument(data.document, inline ?? true, visibility.display),
          visibility.display.translations,
        ),
        (sourceURL || data.sourceNote) &&
          [
            "## Source Image",
            data.sourceNote && safe(data.sourceNote),
            sourceURL && `![Source image](<${sourceURL}>)`,
          ]
            .filter(Boolean)
            .join("\n\n"),
      ]
        .filter(Boolean)
        .join("\n\n")
    : "";
  return (
    <Detail
      navigationTitle={data?.title ?? "Grammar Section"}
      markdown={markdown}
      isLoading={isLoading}
      actions={
        data && (
          <ActionPanel>
            {sourceURL && (
              <Action.Open
                title="Open Source Image"
                target={join(images, data.image)}
              />
            )}
            {sourceURL && (
              <Action.Push
                title="Regenerate from Source Image"
                target={
                  <ImageForm
                    sourcePath={join(images, data.image)}
                    original={data}
                    changed={() => {
                      void revalidate();
                      changed();
                    }}
                  />
                }
              />
            )}
            <Action.Push
              title="Edit Section"
              target={
                <SectionForm
                  entry={data.entry}
                  section={data}
                  changed={() => {
                    void revalidate();
                    changed();
                  }}
                />
              }
            />
            <Action.Push
              title="Revise Section with AI"
              target={
                <ReviseSection
                  section={data}
                  changed={() => {
                    void revalidate();
                    changed();
                  }}
                />
              }
            />
            <Action.Push
              title="Open Grammar Entry"
              target={<EntryView id={data.entry} changed={changed} />}
            />
            <Action
              title={
                inline ? "Show Examples Together" : "Show Examples with Rules"
              }
              onAction={() => setInline(!(inline ?? true))}
            />
            {visibility.actions}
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
      searchBarPlaceholder="Find a saved section"
    >
      <List.Section
        title="This Image Already Has Saved Sections"
        subtitle={
          matches.length > PAGE ? `Showing first ${PAGE} matches` : undefined
        }
      >
        {matches.slice(0, PAGE).map((match) => (
          <List.Item
            key={match.id}
            title={match.title}
            subtitle={[match.entryTitle, match.sourceNote]
              .filter(Boolean)
              .join(" — ")}
            actions={
              <ActionPanel>
                <Action.Push
                  title="Open Saved Section"
                  target={<SectionView id={match.id} changed={changed} />}
                />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
    </List>
  );
}

function ImageForm({
  changed,
  sourcePath,
  original,
}: {
  changed: Refresh;
  sourcePath?: string;
  original?: Section;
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
        sourcePath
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
              if (!sourcePath && v.file?.length !== 1) {
                await report(Error("Choose one image."));
                return;
              }
              const job = new AbortController();
              controller.current = job;
              setBusy(true);
              try {
                const inspected = sourcePath
                  ? undefined
                  : await inspectSource(v.file[0], job.signal);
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
                            sourcePath ?? v.file[0],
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
      {!sourcePath && (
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

export function GenerateReadingGrammar({ text }: { text: string }) {
  const [drafts, setDrafts] = useState<GrammarDraft[]>();
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  async function generateDrafts() {
    if (controller.current) return;
    const job = new AbortController();
    controller.current = job;
    setBusy(true);
    try {
      const items = await draftFromReading(text, job.signal);
      job.signal.throwIfAborted();
      if (items) setDrafts(items);
    } catch (e) {
      if (!job.signal.aborted) await report(e);
    } finally {
      controller.current = undefined;
      if (!job.signal.aborted) setBusy(false);
    }
  }
  const request = (
    <Action
      title={drafts ? "Generate Again" : "Send Excerpt for Grammar Drafts"}
      icon={Icon.Stars}
      onAction={generateDrafts}
    />
  );
  return (
    <List
      navigationTitle="Generate Grammar Drafts"
      isLoading={busy}
      isShowingDetail={!!drafts?.length}
      actions={<ActionPanel>{request}</ActionPanel>}
    >
      {drafts?.map((draft, index) => (
        <List.Item
          key={index}
          title={draft.title}
          subtitle={draft.heading}
          detail={
            <List.Item.Detail
              markdown={
                safe(draft.body) +
                "\n\n" +
                displayExampleTranslations(
                  safe(exampleMarkdown(draft.examples)),
                  true,
                )
              }
            />
          }
          actions={
            <ActionPanel>
              <Action.Push
                title="Review Against Grammar Library"
                target={<DraftReview draft={draft} changed={() => {}} />}
              />
              {request}
            </ActionPanel>
          }
        />
      ))}
      <List.EmptyView
        title={
          drafts ? "No Grammar Drafts Returned" : "Generate Grammar Drafts"
        }
        description={
          drafts
            ? "The model found no reusable grammar points in this excerpt."
            : "Make a separate AI request for grammar notes. The existing reading analysis will remain unchanged."
        }
        actions={<ActionPanel>{request}</ActionPanel>}
      />
    </List>
  );
}

function DraftReview({
  draft,
  changed,
  original,
  sourcePath,
  imageExchange,
}: {
  draft: Draft;
  changed: Refresh;
  original?: Section;
  sourcePath?: string;
  imageExchange?: ImageExchange;
}) {
  const visibility = useExampleVisibility();
  const [saved, setSaved] = useState(false);
  const { push } = useNavigation();
  const running = useRef<AbortController | undefined>(undefined);
  const [placing, setPlacing] = useState(false);
  useEffect(() => () => running.current?.abort(), []);
  async function place() {
    if (running.current) return;
    const job = new AbortController();
    running.current = job;
    setPlacing(true);
    try {
      const result = await suggestPlacement(store, draft, job.signal);
      job.signal.throwIfAborted();
      if (result)
        push(
          <Detail
            navigationTitle="Suggested Grammar Placement"
            markdown={[
              result.entry
                ? "Add a section to **" + safe(result.entry.title) + "**"
                : result.kind === "entry"
                  ? "Create an entry in **" +
                    safe(result.category?.name ?? "Top Level") +
                    "**"
                  : "**No confident suggestion**",
              safe(result.reason),
              result.truncated && "The request used a reduced catalog.",
            ]
              .filter(Boolean)
              .join("\n\n")}
            actions={
              <ActionPanel>
                {result.entry && (
                  <Action.Push
                    title="Review as New Section"
                    target={
                      <SectionForm
                        entry={result.entry.id}
                        draft={draft}
                        changed={done}
                      />
                    }
                  />
                )}
                {result.kind === "entry" && (
                  <Action.Push
                    title="Review as New Entry"
                    target={
                      <EntryForm
                        category={result.category?.id}
                        draft={draft}
                        changed={done}
                      />
                    }
                  />
                )}
              </ActionPanel>
            }
          />,
        );
    } catch (e) {
      if (!job.signal.aborted) await report(e);
    } finally {
      running.current = undefined;
      if (!job.signal.aborted) setPlacing(false);
    }
  }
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
      const results = new Map<
        string,
        {
          id: string;
          title: string;
          section: string | null;
          label: string | null;
        }
      >();
      for (const term of terms.filter(Boolean))
        for (const h of (await store.search(term, undefined)).slice(0, 5))
          if (!results.has(h.id + ":" + h.section))
            results.set(h.id + ":" + h.section, h);
      return [...results.values()].slice(0, 12);
    },
    [draft.title, draft.aliases],
    { onError: report },
  );
  const done = () => {
    setSaved(true);
    changed();
    if (draft.source) draft.source = undefined;
  };
  const preview = [
    `# ${safe(draft.title || "Untitled Grammar Draft")}`,
    !draft.title &&
      "The model returned content without a title. Enter titles before saving as a new entry, or review a replacement for the existing section.",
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
  if (saved)
    return (
      <Detail
        markdown="# Grammar Draft Saved"
        navigationTitle="Grammar Draft Saved"
      />
    );
  const create = (
    <Action.Push
      title="Review as New Entry"
      target={<EntryForm draft={draft} changed={done} />}
    />
  );
  return (
    <List
      navigationTitle="Review Grammar Draft"
      isShowingDetail
      isLoading={isLoading || placing}
    >
      <List.Item
        title="Draft Preview"
        subtitle={
          data?.length ? "Possible matches below" : "No local match found"
        }
        detail={<List.Item.Detail markdown={preview} />}
        actions={
          <ActionPanel>
            {original && (
              <Action.Push
                title="Review Replacement for This Section"
                target={
                  <SectionForm
                    entry={original.entry}
                    section={{
                      ...original,
                      document: draftDocument(draft),
                    }}
                    changed={done}
                  />
                }
              />
            )}
            {original && (
              <Action.Push
                title="Compare Saved Section"
                target={<SectionView id={original.id} changed={changed} />}
              />
            )}
            {original && (
              <Action.Push
                title="Add as a Separate Section"
                target={
                  <SectionForm
                    entry={original.entry}
                    draft={draft}
                    changed={done}
                  />
                }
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
                  />
                }
              />
            )}
            {create}
            <Action title="Suggest Placement" onAction={place} />
            {imageExchange && (
              <Action.Push
                title="View Image Request Details"
                target={<ImageExchangeView exchange={imageExchange} />}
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
            key={h.id + ":" + h.section}
            title={h.title}
            subtitle={h.label ?? undefined}
            detail={<List.Item.Detail markdown={preview} />}
            actions={
              <ActionPanel>
                {h.section && (
                  <Action.Push
                    title="Compare Saved Section"
                    target={<SectionView id={h.section} changed={changed} />}
                  />
                )}
                <Action.Push
                  title="Open Existing Entry"
                  target={<EntryView id={h.id} changed={changed} />}
                />
                <Action.Push
                  title="Add Draft as a New Section"
                  target={
                    <SectionForm entry={h.id} draft={draft} changed={done} />
                  }
                />
                {h.section && (
                  <Action.Push
                    title="Review Update to Existing Section"
                    target={
                      <DraftMerge id={h.section} draft={draft} changed={done} />
                    }
                  />
                )}
                {create}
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
}: {
  id: string;
  draft: Draft;
  changed: Refresh;
}) {
  const { data, isLoading } = usePromise(
    (key: string) => store.section(key),
    [id],
    { onError: report },
  );
  return data ? (
    <SectionForm
      entry={data.entry}
      section={{
        ...data,
        document: {
          version: 1,
          blocks: [...data.document.blocks, ...draftDocument(draft).blocks],
        },
      }}
      draft={draft}
      changed={changed}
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
          ? "Linked: " + link.title + (link.heading ? " › " + link.heading : "")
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
                    target={
                      link.section ? (
                        <SectionView id={link.section} changed={revalidate} />
                      ) : (
                        <EntryView id={link.entry} changed={revalidate} />
                      )
                    }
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
                          onPick={(entry, section) => {
                            void store
                              .bindReading(key, entry, section)
                              .then(() => {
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
                        .then(() => revalidate())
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
