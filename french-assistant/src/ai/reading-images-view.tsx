import { pastedImage } from "./reading-image-paste";
import {
  Action,
  ActionPanel,
  Detail,
  Form,
  environment,
  Icon,
  List,
  confirmAlert,
  useNavigation,
} from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { pathToFileURL } from "node:url";
import { importCollectionImage } from "./reading-image-import";
import { report } from "../runtime";
import { readingHistory, autoBackupReading } from "./reading-runtime";
import { useState, useRef, useEffect } from "react";
const images = readingHistory.images;
function AddImages({
  remaining,
  save,
}: {
  remaining: number;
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
        text={`Choose up to ${remaining} PNG, JPEG or WebP files up to 16 MiB and 25 megapixels each. PNG screenshots are compressed losslessly when possible. Images follow automatic WebDAV backup settings.`}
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
  async function save(next: string[]) {
    await images.set(id, next, data?.files);
    void autoBackupReading().catch(() => {});
    await revalidate();
    setSelected(next.at(-1));
  }
  const add =
    files.length < 5 && !isLoading && !pasting && !error ? (
      <>
        <Action
          title="Paste Image"
          icon={Icon.Clipboard}
          shortcut={{ modifiers: ["cmd", "shift"], key: "v" }}
          onAction={paste}
        />
        <Action.Push
          title="Choose Image Files"
          icon={Icon.Plus}
          target={
            <AddImages
              remaining={5 - files.length}
              save={(names) => save([...files, ...names])}
            />
          }
        />
      </>
    ) : null;
  return (
    <List
      navigationTitle="Collection Images"
      isLoading={isLoading || pasting}
      isShowingDetail={!!files.length}
      selectedItemId={selected}
      onSelectionChange={(value) => setSelected(value ?? undefined)}
    >
      <List.EmptyView
        title={error ? "Could Not Load Images" : "No Collection Images"}
        description="Press Return to paste a copied image. Add up to five images. Automatic WebDAV backup applies."
        actions={
          <ActionPanel>
            {error ? (
              <Action title="Retry" onAction={() => void revalidate()} />
            ) : (
              add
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
            icon={Icon.Image}
            title={`Image ${index + 1}`}
            detail={
              (selected ?? files[0]) === file ? (
                <List.Item.Detail markdown={markdown} />
              ) : undefined
            }
            actions={
              <ActionPanel>
                {add}
                <Action.Push
                  title="View Full Image"
                  target={<Detail markdown={markdown} />}
                />
                <Action
                  title="Remove from Collection"
                  style={Action.Style.Destructive}
                  onAction={async () => {
                    if (
                      await confirmAlert({
                        title: "Remove Image from Collection?",
                        message: "The original file on your Mac will be kept.",
                      })
                    )
                      await save(files.filter((f) => f !== file)).catch(report);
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
