import { ModelAction } from "../ai/model-actions";
import { getTaskConfig } from "../ai/model-preferences";
import { aiTitle, useProvider } from "../ai/use-provider";
import {
  Action,
  ActionPanel,
  confirmAlert,
  Detail,
  LocalStorage,
} from "@raycast/api";
import { useEffect, useRef, useState } from "react";
import { generate } from "../ai/client";
import { providers } from "../ai/core";
import { grammarStore } from "./backup";
import type { GrammarDraft } from "./draft-model";

const planKey = "grammar-library-organization-plan-v1";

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
  const [markdown, setMarkdown] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(!focused);

  async function request(signal: AbortSignal, readCache: boolean) {
    if (readCache) {
      const cached = await LocalStorage.getItem<string>(planKey);
      signal.throwIfAborted();
      if (cached) {
        setMarkdown(cached);
        return;
      }
    }
    const categories = await grammarStore.placementCategories();
    if (categories.length > 500)
      throw Error(
        "The catalogue exceeds 500 categories; no partial plan was requested.",
      );
    const ids = new Map(categories.map((c, i) => [c.id, "c" + i]));
    const entries: unknown[] = [];
    let bytes = 0;
    for (let offset = 0; ; offset += 32) {
      signal.throwIfAborted();
      const page = await grammarStore.placementEntries(offset);
      for (const note of page) {
        const row = [
          entries.length,
          note.title,
          note.aliases,
          note.categories.map((c) => ids.get(c)),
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
    const payload = JSON.stringify({
      categoryColumns: ["id", "parent", "name"],
      categories: categories.map((c) => [
        ids.get(c.id),
        c.parent === null ? null : ids.get(c.parent),
        c.name,
      ]),
      entryColumns: ["id", "title", "aliases", "categories", "selected"],
      entries,
      focus,
    });
    if (Buffer.byteLength(payload) > 96000)
      throw Error(
        "The catalogue and selected note exceed the request budget; nothing was sent.",
      );

    const config = await getTaskConfig("grammar-taxonomy");
    signal.throwIfAborted();
    const destination =
      config.connection === "codex" ? "Codex CLI" : providers[config.provider];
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
    const answer = result.items[0]?.text
      ?.replace(/<[^>]*>/g, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .trim();
    if (!answer) throw Error("No taxonomy proposal returned.");
    signal.throwIfAborted();
    if (!focused) await LocalStorage.setItem(planKey, answer);
    if (!signal.aborted) setMarkdown(answer);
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

  return (
    <Detail
      navigationTitle={
        focused
          ? "Grammar Category Suggestions"
          : "Grammar Library Organization Plan"
      }
      isLoading={busy}
      markdown={[
        error && "Request failed: " + error.replace(/[<>[\]]/g, ""),
        markdown ??
          (busy
            ? "Preparing grammar proposal…"
            : focused && !error
              ? "Request a read-only proposal for this note."
              : ""),
      ]
        .filter(Boolean)
        .join("\n\n")}
      actions={
        <ActionPanel>
          {!busy && (
            <Action
              title={aiTitle(
                markdown ? "Regenerate Proposal" : "Request Proposal",
                aiProvider,
              )}
              onAction={() => start()}
            />
          )}
          {markdown && (
            <Action.CopyToClipboard title="Copy Proposal" content={markdown} />
          )}
          <ModelAction scope="grammar" />
        </ActionPanel>
      }
    />
  );
}
