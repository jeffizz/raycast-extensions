import { stat } from "node:fs/promises";
import { backupSize } from "./reading-backup";
import { previewImages } from "./reading-quick-look";
import { moveImage, previewOrder } from "./reading-images";
import { pastedImage } from "./reading-image-paste";
import {
  Action,
  ActionPanel,
  Form,
  environment,
  Icon,
  List,
  confirmAlert,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { usePromise, useLocalStorage } from "@raycast/utils";
import { pathToFileURL } from "node:url";
import {
  importCollectionImage,
  imageQuality,
  imageQualities,
  qualityLabel,
  type ImageQuality,
} from "./reading-image-import";
import { report } from "../runtime";
import {
  readingHistory,
  autoBackupReading,
  removeSavedImage,
} from "./reading-runtime";
import { useState, useRef, useEffect } from "react";
const images = readingHistory.images;
function AddImages({
  remaining,
  quality,
  save,
}: {
  remaining: number;
  quality: ImageQuality;
  save: (names: string[]) => Promise<void>;
}) {
  const { pop } = useNavigation();
  const [busy, setBusy] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  return (
    <Form
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Add Images"
            onSubmit={async ({ paths }: { paths: string[] }) => {
              if (job.current) return;
              const controller = new AbortController();
              job.current = controller;
              setBusy(true);
              try {
                if (!paths.length || paths.length > remaining)
                  throw Error(`Choose 1–${remaining} images.`);
                const names: string[] = [];
                for (const path of paths) {
                  const bytes = await importCollectionImage(
                    path,
                    controller.signal,
                    environment.assetsPath,
                    quality,
                  );
                  names.push(await images.store(bytes));
                }
                controller.signal.throwIfAborted();
                await save(names);
                pop();
              } catch (error) {
                if (!controller.signal.aborted) await report(error);
              } finally {
                job.current = null;
                if (!controller.signal.aborted) setBusy(false);
              }
            }}
          />
        </ActionPanel>
      }
    >
      <Form.FilePicker
        id="paths"
        title="Images"
        allowMultipleSelection={remaining > 1}
        canChooseDirectories={false}
      />
      <Form.Description
        text={`Choose up to ${remaining} PNG, JPEG or WebP files up to 16 MiB and 25 megapixels each. PNG compression: ${qualityLabel(quality)}. JPEG and WebP files stay unchanged. Images follow automatic WebDAV backup settings.`}
      />
    </Form>
  );
}
export function CollectionImages({ id }: { id: string }) {
  const { data, isLoading, revalidate, error } = usePromise(
    (id: string) => images.get(id),
    [id],
    { onError: report },
  );
  const files = data?.files ?? [];
  const {
    value,
    setValue,
    isLoading: loadingQuality,
  } = useLocalStorage<number>("reading-image-quality-v1", 100);
  const quality = imageQuality(value);
  const compression = !loadingQuality && (
    <ActionPanel.Submenu
      title={`Image Compression · ${qualityLabel(quality)}`}
      icon={Icon.Gear}
    >
      {imageQualities.map((option) => (
        <Action
          key={option}
          title={qualityLabel(option)}
          icon={option === quality ? Icon.Checkmark : undefined}
          onAction={async () => {
            await setValue(option);
            await showToast({
              style: Toast.Style.Success,
              title: qualityLabel(option),
              message:
                "Applies to new PNG images in all collections on this Mac.",
            });
          }}
        />
      ))}
    </ActionPanel.Submenu>
  );
  const { data: sizes } = usePromise(
    async (names: string[]) =>
      Object.fromEntries(
        await Promise.all(
          names.map(
            async (name) =>
              [
                name,
                await stat(images.file(name))
                  .then((info) => info.size)
                  .catch(() => undefined),
              ] as const,
          ),
        ),
      ),
    [files],
  );

  const [selected, setSelected] = useState<string>();
  const job = useRef<AbortController | null>(null);
  const [pasting, setPasting] = useState(false);
  useEffect(() => () => job.current?.abort(), []);
  async function paste() {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setPasting(true);
    try {
      const bytes = await pastedImage(
        controller.signal,
        environment.assetsPath,
        quality,
      );
      controller.signal.throwIfAborted();
      const name = await images.store(bytes);
      controller.signal.throwIfAborted();
      if (files.includes(name))
        throw Error("This image is already in the collection.");
      await save([...files, name]);
    } catch (error) {
      if (!controller.signal.aborted) await report(error);
    } finally {
      job.current = null;
      if (!controller.signal.aborted) setPasting(false);
    }
  }
  const moving = useRef(false);
  async function move(file: string, delta: -1 | 1) {
    if (moving.current || isLoading || job.current) return;
    const next = moveImage(files, file, delta);
    if (!next) return;
    moving.current = true;
    try {
      await save(next, file);
      await showToast({
        style: Toast.Style.Success,
        title: `Moved to position ${next.indexOf(file) + 1} of ${next.length}`,
      });
    } catch (error) {
      await report(error);
    } finally {
      moving.current = false;
    }
  }
  function preview(file: string) {
    // Use an independent preview even for one image so Raycast can regain focus.
    const paths = previewOrder(files, file).map((name) => images.file(name));
    return previewImages(paths).catch(report);
  }
  async function save(next: string[], selection = next.at(-1)) {
    await images.set(id, next, data?.files);
    void autoBackupReading().catch(() => {});
    await revalidate();
    setSelected(selection);
  }
  const add =
    files.length < 5 && !loadingQuality && !isLoading && !pasting && !error ? (
      <ActionPanel.Submenu title="Add Image" icon={Icon.Plus}>
        <Action title="Paste Image" icon={Icon.Clipboard} onAction={paste} />
        <Action.Push
          title="Choose Image Files"
          icon={Icon.Plus}
          target={
            <AddImages
              remaining={5 - files.length}
              quality={quality}
              save={(names) => save([...files, ...names])}
            />
          }
        />
      </ActionPanel.Submenu>
    ) : null;
  return (
    <List
      navigationTitle="Images"
      filtering={false}
      searchBarPlaceholder="Move image with ⌥⇧↑ or ⌥⇧↓"
      isLoading={isLoading || loadingQuality || pasting}
      isShowingDetail={!!files.length}
      selectedItemId={selected}
      onSelectionChange={(value) => setSelected(value ?? undefined)}
    >
      <List.EmptyView
        title={error ? "Could Not Load Images" : "No Collection Images"}
        description="Use Add Image to paste an image or choose files. Add up to five images. Automatic WebDAV backup applies."
        actions={
          <ActionPanel>
            {error ? (
              <Action title="Retry" onAction={() => void revalidate()} />
            ) : (
              <>
                {add}
                {compression}
              </>
            )}
          </ActionPanel>
        }
      />
      {files.map((file, index) => {
        const markdown = `![Collection image](<${pathToFileURL(images.file(file)).href}>)`;
        return (
          <List.Item
            key={file}
            id={file}
            icon={{ source: pathToFileURL(images.file(file)).href }}
            title={`Image ${index + 1}`}
            accessories={
              sizes?.[file] !== undefined
                ? [{ text: backupSize(sizes[file]) }]
                : undefined
            }
            detail={
              (selected ?? files[0]) === file ? (
                <List.Item.Detail markdown={markdown} />
              ) : undefined
            }
            actions={
              <ActionPanel>
                <Action
                  title="View in Quick Look"
                  icon={Icon.Eye}
                  onAction={() => preview(file)}
                />
                {add}
                {compression}
                {index > 0 && (
                  <Action
                    title="Move Image Earlier"
                    icon={Icon.ArrowUp}
                    shortcut={{ modifiers: ["opt", "shift"], key: "arrowUp" }}
                    onAction={() => move(file, -1)}
                  />
                )}
                {index < files.length - 1 && (
                  <Action
                    title="Move Image Later"
                    icon={Icon.ArrowDown}
                    shortcut={{ modifiers: ["opt", "shift"], key: "arrowDown" }}
                    onAction={() => move(file, 1)}
                  />
                )}
                <Action
                  title="Remove from Collection"
                  style={Action.Style.Destructive}
                  onAction={async () => {
                    if (
                      await confirmAlert({
                        title: "Remove Image from Collection?",
                        message:
                          "The WebDAV copy will also be deleted if no other backed-up collection uses it. The original file on your Mac will be kept.",
                      })
                    )
                      try {
                        await removeSavedImage(id, file, files);
                        await revalidate();
                        setSelected(files.filter((f) => f !== file).at(-1));
                        void autoBackupReading().catch(() => {});
                      } catch (error) {
                        await report(error);
                      }
                  }}
                />
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}
