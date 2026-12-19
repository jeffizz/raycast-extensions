import { ModelAction } from "../ai/model-actions";
import { getTaskConfig } from "../ai/model-preferences";
import { aiTitle, useProvider } from "../ai/use-provider";
import {
  Action,
  ActionPanel,
  confirmAlert,
  List,
  LocalStorage,
} from "@raycast/api";
import { useEffect, useMemo, useRef, useState } from "react";
import { generate } from "../ai/client";
import { providers } from "../ai/core";
import { grammarStore } from "./backup";
import type { GrammarDraft } from "./draft-model";

import { createHash } from "node:crypto";
import { md } from "../core/presentation";
import {
  planRows,
  taxonomyInstruction,
  type Catalog,
  type EntryRow,
  type PlanRow,
} from "./taxonomy-plan";
const planKey = "grammar-library-organization-plan-v2";
const filters = {
  category: "Proposed Structure",
  fresh: "New Categories",
  assignment: "Suggested Assignments",
  unassigned: "Unassigned Notes",
  review: "Needs Review",
};
const pageSize = 50;

export function GrammarTaxonomy({
  id,
  draft,
}: {
  id?: string;
  draft?: GrammarDraft;
}) {
  const aiProvider = useProvider("grammar");
  const focused = !!(id || draft);
  const job = useRef<AbortController | undefined>(undefined);
  const [rows, setRows] = useState<PlanRow[]>();
  const [source, setSource] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("category");
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(!focused);

  async function request(signal: AbortSignal, readCache: boolean) {
    const categories = await grammarStore.placementCategories();
    if (categories.length > 500)
      throw Error(
        "The catalogue exceeds 500 categories; no partial plan was requested.",
      );
    const ids = new Map(categories.map((c, i) => [c.id, "c" + i]));
    const entries: EntryRow[] = [];
    let bytes = 0;
    for (let offset = 0; ; offset += 32) {
      signal.throwIfAborted();
      const page = await grammarStore.placementEntries(offset);
      for (const note of page) {
        const row: EntryRow = [
          entries.length,
          note.title,
          note.aliases,
          note.categories.map((c) => ids.get(c)!),
          note.id === id || undefined,
        ];
        bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
        if (bytes > 80000)
          throw Error(
            "The full catalogue exceeds the request budget; nothing was sent.",
          );
        entries.push(row);
      }
      if (page.length < 32) break;
    }
    const note = id ? await grammarStore.entry(id) : draft;
    const focus = note && {
      title: note.title,
      aliases: note.aliases,
      document: note.document,
      ...(!note.document && draft
        ? { body: draft.body, examples: draft.examples }
        : {}),
    };
    const catalog: Catalog & {
      categoryColumns: string[];
      entryColumns: string[];
    } = {
      categoryColumns: ["id", "parent", "name"],
      categories: categories.map((c) => [
        ids.get(c.id)!,
        c.parent === null ? null : ids.get(c.parent)!,
        c.name,
      ]),
      entryColumns: ["id", "title", "aliases", "categories", "selected"],
      entries,
      focus,
    };
    const payload = JSON.stringify(catalog);
    if (Buffer.byteLength(payload) > 96000)
      throw Error(
        "The catalogue and selected note exceed the request budget; nothing was sent.",
      );

    const config = await getTaskConfig("grammar-taxonomy");
    signal.throwIfAborted();
    const destination =
      config.connection === "codex" ? "Codex CLI" : providers[config.provider];
    const hash = createHash("sha256")
      .update(
        JSON.stringify([
          destination,
          config.model,
          taxonomyInstruction,
          payload,
        ]),
      )
      .digest("hex");
    const display = (answer: string, at: number) => {
      const next = planRows(catalog, answer);
      signal.throwIfAborted();
      setRows(next);
      setSource(
        destination +
          " · " +
          config.model +
          " · " +
          new Date(at).toLocaleString(),
      );
      setQuery("");
      setPage(0);
    };
    if (readCache && !focused) {
      const cached = await LocalStorage.getItem<string>(planKey);
      if (cached) {
        const plan = JSON.parse(cached);
        if (plan.hash === hash) {
          display(plan.answer, plan.at);
          return;
        }
      }
    }
    if (
      focused &&
      !(await confirmAlert({
        title: "Suggest Grammar Categories?",
        message: `Send the grammar catalogue and selected note text to ${destination} (${config.model}). No original images or links are sent. Nothing will be changed.`,
        primaryAction: { title: "Generate Suggestions" },
      }))
    )
      return;
    signal.throwIfAborted();
    const result = await generate(config, "grammar-taxonomy", payload, signal);
    const answer = result.items[0]?.text;
    if (!answer) throw Error("No category proposal returned.");
    const at = Date.now();
    display(answer, at);
    if (!focused)
      await LocalStorage.setItem(planKey, JSON.stringify({ hash, at, answer }));
  }

  function start(readCache = false) {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setBusy(true);
    setError(undefined);
    void request(controller.signal, readCache)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (job.current !== controller) return;
        job.current = undefined;
        setBusy(false);
      });
  }

  const initialLoad = useRef(() => {
    if (!focused) start(true);
  });
  useEffect(() => {
    initialLoad.current();
    return () => {
      job.current?.abort();
      job.current = undefined;
    };
  }, []);

  const visible = useMemo(
    () =>
      (rows ?? []).filter(
        (row) =>
          (focused || (filter === "fresh" ? row.fresh : row.kind === filter)) &&
          (row.path ?? row.title)
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      ),
    [rows, filter, focused, query],
  );
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  const actions = (
    <ActionPanel>
      {page + 1 < pages && (
        <Action title="Next Page" onAction={() => setPage(page + 1)} />
      )}
      {page > 0 && (
        <Action title="Previous Page" onAction={() => setPage(page - 1)} />
      )}
      {!busy && (
        <Action
          title={aiTitle(
            rows ? "Regenerate Proposal" : "Request Proposal",
            aiProvider,
          )}
          onAction={() => start()}
        />
      )}
      {rows && (
        <Action.CopyToClipboard
          title="Copy Proposal"
          content={rows
            .filter((r) => r.kind !== "unassigned")
            .map((r) => r.title + "\n" + r.detail)
            .join("\n\n")}
        />
      )}
      <ModelAction scope="grammar" />
    </ActionPanel>
  );
  return (
    <List
      navigationTitle={
        focused
          ? "Grammar Category Suggestions"
          : "Grammar Library Organization Plan"
      }
      isLoading={busy}
      isShowingDetail={visible.length > 0}
      actions={actions}
      filtering={false}
      searchBarPlaceholder="Filter this read-only proposal…"
      searchText={query}
      onSearchTextChange={(q) => {
        setQuery(q);
        setPage(0);
      }}
      searchBarAccessory={
        focused ? undefined : (
          <List.Dropdown
            tooltip="View"
            value={filter}
            onChange={(f) => {
              setFilter(f);
              setPage(0);
            }}
          >
            {Object.entries(filters).map(([k, title]) => (
              <List.Dropdown.Item key={k} title={title} value={k} />
            ))}
          </List.Dropdown>
        )
      }
    >
      <List.EmptyView
        title={
          error
            ? "Proposal Unavailable"
            : busy
              ? "Preparing Proposal…"
              : rows
                ? "No Matching Suggestions"
                : "Request a Category Suggestion"
        }
        description={
          error ?? (rows ? source : "Review before making any changes.")
        }
        actions={actions}
      />
      <List.Section
        title={
          error ?? (focused ? "Suggested Placement" : "Read-only Proposal")
        }
        subtitle={pages > 1 ? page + 1 + " / " + pages : undefined}
      >
        {visible.slice(page * pageSize, (page + 1) * pageSize).map((row) => (
          <List.Item
            key={row.key}
            id={row.key}
            title={
              (row.depth ? "　".repeat(row.depth - 1) + "└ " : "") + row.title
            }
            accessories={
              row.fresh
                ? [{ text: "+ New" }]
                : row.kind === "review"
                  ? [{ text: "Review" }]
                  : []
            }
            actions={actions}
            detail={
              <List.Item.Detail
                markdown={
                  "## " +
                  md(row.title) +
                  "\n\n" +
                  row.detail.split("\n").map(md).join("  \n") +
                  "\n\n---\n\n" +
                  md(source)
                }
              />
            }
          />
        ))}
      </List.Section>
    </List>
  );
}
