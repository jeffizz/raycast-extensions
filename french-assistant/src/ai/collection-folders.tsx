import {
  Action,
  ActionPanel,
  Form,
  List,
  useNavigation,
  confirmAlert,
} from "@raycast/api";
import { useState } from "react";
import { usePromise } from "@raycast/utils";
import { uid } from "../core/model";
import { report } from "../runtime";
import { readingHistory, autoBackupReading } from "./reading-runtime";
import { compareNodes, type LibraryNode } from "./collection-library";

const library = readingHistory.library;
export function updateNodes(
  edit: (nodes: LibraryNode[]) => void,
  done: () => void,
) {
  return library
    .change(edit)
    .then(() => {
      void autoBackupReading().catch(report);
      done();
    })
    .catch(report);
}
export function FolderForm({
  parent,
  node,
  refresh,
}: {
  parent: string;
  node?: LibraryNode;
  refresh: () => void;
}) {
  const { pop } = useNavigation();
  return (
    <Form
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={node ? "Rename Folder" : "Create Folder"}
            onSubmit={({ name }: { name: string }) =>
              updateNodes(
                (nodes) => {
                  if (node)
                    nodes.find((n) => n.id === node.id)!.name = name.trim();
                  else
                    nodes.push({
                      id: uid(),
                      name: name.trim(),
                      parent,
                      position: 0,
                      folder: true,
                    });
                },
                () => {
                  refresh();
                  pop();
                },
              )
            }
          />
        </ActionPanel>
      }
    >
      <Form.TextField id="name" title="Folder Name" defaultValue={node?.name} />
    </Form>
  );
}
function Destination({
  node,
  refresh,
}: {
  node: LibraryNode;
  refresh: () => void;
}) {
  const { pop } = useNavigation();
  const { data, isLoading, error } = usePromise(() => library.tree());
  const [query, search] = useState("");
  const [page, setPage] = useState(0);
  const options = [
    { id: "", name: "Root" },
    ...(data?.nodes
      .filter((n) => n.folder && n.id !== node.id)
      .map((n) => ({
        id: n.id,
        name: [data.paths.get(n.id), n.name].filter(Boolean).join(" / "),
      })) ?? []),
  ].filter((n) => n.name.toLowerCase().includes(query.toLowerCase()));
  return (
    <List
      isLoading={isLoading}
      navigationTitle={"Move " + node.name}
      filtering={false}
      onSearchTextChange={(s) => {
        search(s);
        setPage(0);
      }}
    >
      {error ? (
        <List.EmptyView title="Could Not Load Folders" />
      ) : (
        options.slice(page * 30, page * 30 + 30).map((o) => (
          <List.Item
            key={o.id}
            title={o.name}
            actions={
              <ActionPanel>
                <Action
                  title="Move Here"
                  onAction={() =>
                    updateNodes(
                      (nodes) => {
                        const n = nodes.find((n) => n.id === node.id)!;
                        n.parent = o.id;
                        n.position = 0;
                      },
                      () => {
                        refresh();
                        pop();
                      },
                    )
                  }
                />
                {page > 0 && (
                  <Action
                    title="Previous Page"
                    onAction={() => setPage(page - 1)}
                  />
                )}
                {options.length > (page + 1) * 30 && (
                  <Action
                    title="Next Page"
                    onAction={() => setPage(page + 1)}
                  />
                )}
              </ActionPanel>
            }
          />
        ))
      )}
    </List>
  );
}
export function NodeActions({
  node,
  refresh,
}: {
  node: LibraryNode;
  refresh: () => void;
}) {
  const shift = (delta: number) =>
    updateNodes((nodes) => {
      const siblings = nodes
        .filter((n) => n.parent === node.parent && n.folder === node.folder)
        .sort(compareNodes);
      const i = siblings.findIndex((n) => n.id === node.id);
      if (i < 0 || !siblings[i + delta]) return;
      siblings.splice(i + delta, 0, ...siblings.splice(i, 1));
      siblings.forEach((n, i) => (n.position = i + 1));
    }, refresh);
  return (
    <>
      {node.folder && (
        <Action.Push
          title="Rename Folder"
          target={
            <FolderForm parent={node.parent} node={node} refresh={refresh} />
          }
        />
      )}
      <Action.Push
        title={node.folder ? "Move Folder" : "Move Collection"}
        target={<Destination node={node} refresh={refresh} />}
      />
      <Action
        title="Move up"
        shortcut={{ modifiers: ["opt", "shift"], key: "arrowUp" }}
        onAction={() => shift(-1)}
      />
      <Action
        title="Move Down"
        shortcut={{ modifiers: ["opt", "shift"], key: "arrowDown" }}
        onAction={() => shift(1)}
      />
      {node.folder && (
        <Action
          title="Delete Empty Folder"
          style={Action.Style.Destructive}
          onAction={async () => {
            if (await confirmAlert({ title: "Delete " + node.name + "?" }))
              await updateNodes((nodes) => {
                if (nodes.some((n) => n.parent === node.id))
                  throw Error("Move all contents out of this folder first.");
                const i = nodes.findIndex((n) => n.id === node.id);
                if (i >= 0) nodes.splice(i, 1);
              }, refresh);
          }}
        />
      )}
    </>
  );
}
