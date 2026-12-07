import {
  Action,
  ActionPanel,
  Form,
  List,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import {
  outline,
  parseDocument,
  type GrammarDocument,
  type Example,
  type Block,
} from "./document";

function failure(error: unknown) {
  void showToast({
    style: Toast.Style.Failure,
    title: "Invalid Grammar Content",
    message: String(error),
  });
}

export function JSONEditor({
  doc,
  apply,
}: {
  doc: GrammarDocument;
  apply: (doc: GrammarDocument) => void;
}) {
  const { pop } = useNavigation();
  return (
    <Form
      navigationTitle="Edit Grammar JSON"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Apply JSON to Form"
            onSubmit={({ json }: { json: string }) => {
              try {
                apply(parseDocument(JSON.parse(json)));
                pop();
              } catch (e) {
                failure(e);
              }
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="json"
        title="Section Document"
        defaultValue={JSON.stringify(doc, null, 2)}
      />
    </Form>
  );
}

export function ContentEditor({
  doc,
  apply,
}: {
  doc: GrammarDocument;
  apply: (doc: GrammarDocument) => void;
}) {
  const { push, pop } = useNavigation();
  function update(path: number[], block: Block) {
    const replace = (blocks: Block[], at: number): Block[] =>
      blocks.map((b, i) =>
        i !== path[at]
          ? b
          : at === path.length - 1
            ? block
            : { ...b, children: replace(b.children ?? [], at + 1) },
      );
    const next = {
      ...doc,
      blocks: replace(doc.blocks, 0),
    };
    try {
      parseDocument(next);
      apply(next);
      pop();
    } catch (e) {
      failure(e);
    }
  }
  function editExample(
    title: string,
    item: Example,
    onSave: (value: Example) => void,
  ) {
    push(
      <Form
        navigationTitle={title}
        actions={
          <ActionPanel>
            <Action.SubmitForm
              title="Apply Text"
              onSubmit={(v: Example) => onSave({ ...item, ...v })}
            />
          </ActionPanel>
        }
      >
        <Form.TextArea id="fr" title="Source Text" defaultValue={item.fr} />
        <Form.TextArea
          id="zh"
          title="Chinese Translation"
          defaultValue={item.zh}
        />
        <Form.TextArea
          id="note"
          title="Grammar Note"
          defaultValue={item.note}
        />
      </Form>,
    );
  }
  return (
    <List navigationTitle="Edit Grammar Content" isShowingDetail>
      {outline(doc.blocks).map(({ block, path, number }) => (
        <List.Section
          key={path.join(".")}
          title={block.title ? number + " " + block.title : block.kind}
        >
          <List.Item
            title={block.title || "Block Text"}
            detail={<List.Item.Detail markdown={plain(block.text || "")} />}
            actions={
              <ActionPanel>
                <Action.Push
                  title="Edit Block Text"
                  target={
                    <Form
                      actions={
                        <ActionPanel>
                          <Action.SubmitForm
                            title="Apply Text"
                            onSubmit={(v: { title: string; text: string }) =>
                              update(path, { ...block, ...v })
                            }
                          />
                        </ActionPanel>
                      }
                    >
                      <Form.TextField
                        id="title"
                        title="Title"
                        defaultValue={block.title}
                      />
                      <Form.TextArea
                        id="text"
                        title="Text"
                        defaultValue={block.text}
                      />
                    </Form>
                  }
                />
              </ActionPanel>
            }
          />
          {block.examples?.map((example, j) => (
            <List.Item
              key={"e" + j}
              title={example.fr}
              detail={
                <List.Item.Detail
                  markdown={[example.zh, example.note]
                    .filter(Boolean)
                    .map((value) => plain(value!))
                    .join("\n\n")}
                />
              }
              actions={
                <ActionPanel>
                  <Action
                    title="Edit Example"
                    onAction={() =>
                      editExample("Edit Example", example, (value) =>
                        update(path, {
                          ...block,
                          examples: block.examples?.map((e, k) =>
                            k === j ? value : e,
                          ),
                        }),
                      )
                    }
                  />
                </ActionPanel>
              }
            />
          ))}
          {block.table?.rows.map((row, j) => (
            <List.Item
              key={"r" + j}
              title={"Table Row " + (j + 1)}
              detail={
                <List.Item.Detail
                  markdown={row
                    .map(
                      (e, k) =>
                        plain(block.table?.headers[k] || "") +
                        ": " +
                        plain(e.fr) +
                        (e.zh ? " — " + plain(e.zh) : "") +
                        (e.note ? "（" + plain(e.note) + "）" : ""),
                    )
                    .join("\n\n")}
                />
              }
              actions={
                <ActionPanel>
                  {row.map((e, k) => (
                    <Action
                      key={k}
                      title={"Edit " + (block.table?.headers[k] || "Cell")}
                      onAction={() =>
                        editExample("Edit Table Cell", e, (value) => {
                          const table = block.table!;
                          update(path, {
                            ...block,
                            table: {
                              ...table,
                              rows: table.rows.map((r, i) =>
                                i === j
                                  ? r.map((c, l) => (l === k ? value : c))
                                  : r,
                              ),
                            },
                          });
                        })
                      }
                    />
                  ))}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ))}
    </List>
  );
}

function plain(text: string) {
  return text.replace(/[&<>`[\]!*_~]/g, (c) => "&#" + c.charCodeAt(0) + ";");
}
