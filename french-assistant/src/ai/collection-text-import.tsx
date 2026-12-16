import {
  Action,
  ActionPanel,
  Form,
  environment,
  confirmAlert,
  useNavigation,
  List,
} from "@raycast/api";
import { useLocalStorage, usePromise } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { basename, join } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { report } from "../runtime";
import { generate, getConfig, rememberedConfig } from "./client";
import {
  ReanalysisModelPicker,
  type ModelSelection,
} from "./reanalysis-model-picker";
import {
  validateText,
  alignPastedParagraphs,
  type CollectionText,
  type CollectionSentence,
} from "./collection-text";
import { imageFormat } from "./reading-images";
import { pastedImage } from "./reading-image-paste";
import { importCollectionImage } from "./reading-image-import";
import { previewImages } from "./reading-quick-look";

function OrderImages({
  paths,
  change,
}: {
  paths: string[];
  change: (paths: string[]) => void;
}) {
  const [items, setItems] = useState(paths);
  function update(i: number, d: number) {
    const next = [...items];
    if (d && (i + d < 0 || i + d >= next.length)) return;
    const removed = next.splice(i, 1);
    if (d) next.splice(i + d, 0, ...removed);
    setItems(next);
    change(next);
  }
  return (
    <List navigationTitle="Image Order">
      {items.map((p, i) => (
        <List.Item
          id={p}
          key={p}
          title={basename(p)}
          accessories={[{ text: String(i + 1) }]}
          actions={
            <ActionPanel>
              <Action
                title="Quick Look"
                onAction={() => previewImages([p]).catch(report)}
              />
              <Action
                title="Move up"
                shortcut={{ modifiers: ["opt", "shift"], key: "arrowUp" }}
                onAction={() => update(i, -1)}
              />
              <Action
                title="Move Down"
                shortcut={{ modifiers: ["opt", "shift"], key: "arrowDown" }}
                onAction={() => update(i, 1)}
              />
              <Action title="Remove Image" onAction={() => update(i, 0)} />
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
export function ImportText({
  initialPaste,
  text,
  setText,
  scope,
  setScope,
  review,
  paths,
  setPaths,
  staged,
}: {
  initialPaste: boolean;
  text: string;
  scope: string;
  setText: (v: string) => void;
  setScope: (v: string) => void;
  staged: Set<string>;
  review: (doc: CollectionText) => void;
  paths: string[];
  setPaths: (p: string[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  const { data: active, error } = usePromise(getConfig);
  const images = paths.length > 0;
  const imageModel = useLocalStorage<ModelSelection>("collection-image-model");
  const textModel = useLocalStorage<ModelSelection>("collection-text-model");
  const {
    value: remembered,
    setValue: remember,
    isLoading: loadingChoice,
  } = images ? imageModel : textModel;
  const {
    data: chosen,
    error: missing,
    isLoading: loadingModel,
  } = usePromise(
    async (selection: ModelSelection | undefined) =>
      selection ? rememberedConfig(selection) : undefined,
    [remembered],
  );
  const config =
    loadingChoice || loadingModel ? undefined : remembered ? chosen : active;
  const { push } = useNavigation();
  function select() {
    if (!active) return;
    push(
      <ReanalysisModelPicker
        active={active}
        collectionText
        vision={images}
        remembered={remembered}
        onChoose={(c) => {
          void remember({
            connection: c.connection === "codex" ? "codex" : c.provider,
            model: c.model,
          });
        }}
      />,
    );
  }
  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (job.current) return;
    const c = new AbortController();
    job.current = c;
    setBusy(true);
    try {
      await task(c.signal);
    } catch (e) {
      if (!c.signal.aborted) await report(e);
    } finally {
      job.current = null;
      setBusy(false);
    }
  }
  const [hint, setHint] = useState("");
  const current = useRef({ paths, text });
  current.current = { paths, text };
  async function paste(signal: AbortSignal) {
    if (paths.length >= 5) throw Error("Use up to five images.");
    const bytes = await pastedImage(signal, environment.assetsPath, 100, "ocr");
    signal.throwIfAborted();
    if (bytes.length > 6 * 1024 * 1024)
      throw Error("Crop the clipboard image to 6 MiB or less.");
    const dir = await mkdtemp(join(tmpdir(), "reading-ocr-"));
    try {
      const path = join(
        dir,
        "Screenshot-" + (paths.length + 1) + "." + imageFormat(bytes),
      );
      await writeFile(path, bytes, { mode: 0o600, signal });
      signal.throwIfAborted();
      if (current.current.paths !== paths || current.current.text !== text) {
        await rm(dir, { recursive: true, force: true });
        return;
      }
      staged.add(dir);
      setPaths([...paths, path]);
      setHint("");
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
      throw e;
    }
  }
  useEffect(() => {
    if (!initialPaste) return;
    // Only the initial Add Text screen may try the clipboard automatically.
    const timer = setTimeout(
      () =>
        void run(async (signal) => {
          try {
            await paste(signal);
          } catch (e) {
            if (!signal.aborted)
              setHint(
                e instanceof Error ? e.message : "No clipboard image found.",
              );
          }
        }),
      0,
    );
    return () => clearTimeout(timer);
  }, []);
  async function submit(signal: AbortSignal) {
    if (!images && !text.trim()) {
      await paste(signal);
      return;
    }
    if (missing) {
      select();
      return;
    }
    if (!config) throw Error("Configure AI Settings & Keys first.");

    if (images && text.trim()) throw Error("Choose either text or images.");
    if (paths.length > 5 || scope.length > 1000 || text.length > 10000)
      throw Error(
        "Use up to five images, 1,000 scope characters or 10,000 text characters.",
      );
    const provider =
      config.connection === "codex" ? "Codex CLI" : config.provider;
    if (
      !(await confirmAlert({
        title: images ? "Extract and Translate?" : "Format and Translate?",
        message: `Send ${images ? paths.length + " image(s) in order, one request each, and the recognition scope" : text.length + " characters"} to ${provider} (${config.model}). Review before saving. The provider may retain inputs.`,
        primaryAction: { title: "Send" },
      }))
    )
      return;
    const sentences: CollectionSentence[] = [];
    for (const path of images ? paths : [""]) {
      signal.throwIfAborted();
      const bytes = path
        ? await importCollectionImage(
            path,
            signal,
            environment.assetsPath,
            100,
            false,
          )
        : undefined;
      if (bytes && bytes.length > 6 * 1024 * 1024)
        throw Error("Crop each image to 6 MiB or less for AI input.");
      const result = await generate(
        config,
        bytes ? "collection-image" : "collection-text",
        JSON.stringify(bytes ? { scope } : { text }),
        signal,
        false,
        false,
        undefined,
        bytes ? { bytes, extension: imageFormat(bytes) } : undefined,
      );
      signal.throwIfAborted();
      const doc = result.items[0]?.collectionText;
      if (!doc) throw Error("Missing formatted text.");
      if (!bytes) return review(alignPastedParagraphs(text, doc));
      if (sentences.length) doc.sentences[0].uncertain = true;
      sentences.push(...doc.sentences);
    }
    review(validateText({ version: 1, sentences }));
  }
  return (
    <Form
      navigationTitle="Import Text"
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={
              images
                ? "Extract and Translate"
                : text.trim()
                  ? "Format and Translate"
                  : "Paste Image"
            }
            onSubmit={() => run(submit)}
          />
          {images && (
            <Action title="Paste Another Image" onAction={() => run(paste)} />
          )}
          {images && (
            <Action title="Enter Text Instead" onAction={() => setPaths([])} />
          )}
          {images && (
            <Action.Push
              title="Preview and Reorder Images"
              target={<OrderImages paths={paths} change={setPaths} />}
            />
          )}
          <Action title="Choose AI Model" onAction={select} />
          {busy && (
            <Action
              title="Cancel Request"
              onAction={() => job.current?.abort()}
            />
          )}
        </ActionPanel>
      }
    >
      {!images && hint && <Form.Description title="Clipboard" text={hint} />}
      <Form.FilePicker
        id="paths"
        title="Images"
        allowMultipleSelection
        canChooseDirectories={false}
        value={paths}
        onChange={(p) => {
          setHint("");
          setPaths(p);
        }}
      />
      {(!images || text.length > 0) && (
        <Form.TextArea
          id="original"
          title="French Text"
          value={text}
          onChange={setText}
          placeholder="Paste French text here to format it instead."
        />
      )}
      {images && (
        <Form.TextField
          id="scope"
          title="Recognition Scope"
          placeholder="Main French text, excluding page numbers"
          value={scope}
          onChange={setScope}
        />
      )}
      <Form.Description
        title="AI Model"
        text={
          missing
            ? "Choose AI Model to reconnect."
            : error
              ? "Configure AI Settings & Keys."
              : config
                ? (config.connection === "codex"
                    ? "Codex CLI"
                    : config.provider) +
                  " · " +
                  config.model
                : "Loading…"
        }
      />
      <Form.Description text="Add Text checks the clipboard once. Use Actions to paste another image, preview images, reorder or choose a model. Remove all images to paste French text. Up to five PNG, JPEG or WebP images (6 MiB each). Review page breaks and OCR before saving. Only the text and Chinese translation are saved." />
    </Form>
  );
}
