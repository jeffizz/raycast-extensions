import { confirmAlert } from "@raycast/api";
import { generate, getConfig } from "../ai/client";
import { providers } from "../ai/core";
import type { GrammarDraft } from "./draft-model";
import type { Entry, GrammarStore } from "./store";

const budget = 80000;

export async function suggestPlacement(
  store: GrammarStore,
  draft: GrammarDraft,
  signal: AbortSignal,
) {
  const config = await getConfig();
  const categories = await store.placementCategories();
  const categoryIDs = new Map(categories.map((c, i) => [c.id, "c" + i]));
  const sentCategories = categories
    .slice(0, 500)
    .map((c) => [
      categoryIDs.get(c.id)!,
      c.parent ? (categoryIDs.get(c.parent) ?? null) : null,
      c.name,
    ]);
  const matched = new Set<string>();
  for (const term of [
    draft.title,
    draft.heading,
    ...draft.aliases.split(/[,\n]/),
  ]
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10)) {
    signal.throwIfAborted();
    for (const hit of (await store.search(term, undefined, 0, signal)).slice(
      0,
      8,
    ))
      matched.add(hit.id);
  }
  const sections = [];
  for (const id of [...matched].slice(0, 12))
    sections.push([
      id,
      (await store.sections(id, 0)).slice(0, 8).map(({ title }) => title),
    ]);
  const entries: Entry[] = [];
  let truncated = categories.length > sentCategories.length;
  for (let at = 0; at < 4096; at += 32) {
    signal.throwIfAborted();
    const page = await store.placementEntries(at);
    entries.push(...page);
    if (page.length < 32) break;
    if (at === 4064) truncated = true;
  }
  entries.sort((a, b) => Number(matched.has(b.id)) - Number(matched.has(a.id)));
  const entryIDs = new Map(entries.map((e, i) => [e.id, "e" + i]));
  const preferred = new Set([...matched].map((id) => entryIDs.get(id)));
  const rowFor = (e: Entry, aliases: string) => [
    entryIDs.get(e.id)!,
    e.category ? (categoryIDs.get(e.category) ?? null) : null,
    e.title,
    aliases,
  ];
  const header = {
    draft: {
      title: draft.title,
      aliases: draft.aliases,
      heading: draft.heading,
      outline: draft.document?.blocks.map((b) => b.title).filter(Boolean),
    },
    categoryColumns: ["id", "parent", "name"],
    entryColumns: ["id", "category", "title", "aliases"],
    categories: sentCategories,
    candidateSectionTitles: sections.map(([id, titles]) => [
      typeof id === "string" ? entryIDs.get(id) : null,
      titles,
    ]),
  };
  const packet = (rows: unknown[], partial: boolean) =>
    JSON.stringify({ ...header, partial, entries: rows });
  let rows = entries.map((e) => rowFor(e, e.aliases));
  if (Buffer.byteLength(packet(rows, truncated)) > budget) {
    truncated = true;
    rows = entries.map((e) =>
      rowFor(e, matched.has(e.id) ? e.aliases : e.aliases.slice(0, 60)),
    );
  }
  if (Buffer.byteLength(packet(rows, truncated)) > budget) {
    rows = rows.map(([id, c, t, a]) => [
      id,
      c,
      t,
      typeof id === "string" && preferred.has(id) ? a : "",
    ]);
  }
  let used = Buffer.byteLength(packet([], true));
  while (used > budget / 2 && sentCategories.length) {
    sentCategories.pop();
    truncated = true;
    used = Buffer.byteLength(packet([], true));
  }
  const included = rows.filter((row) => {
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (used + size > budget) {
      truncated = true;
      return false;
    }
    used += size;
    return true;
  });
  const provider =
    config.connection === "codex" ? "Codex CLI" : providers[config.provider];
  if (
    !(await confirmAlert({
      title: "Suggest Grammar Placement?",
      message: `Send draft headings, ${sentCategories.length} categories, ${included.length} entry titles and available aliases, and ${sections.length} candidate section lists to ${provider} (${config.model}). No images, rules, or examples are sent.${truncated ? " The directory was reduced to fit the request budget." : ""}`,
      primaryAction: { title: "Suggest Placement" },
    }))
  )
    return;
  signal.throwIfAborted();
  const result = (
    await generate(
      config,
      "grammar-placement",
      packet(included, truncated),
      signal,
    )
  ).items[0]?.placement;
  if (!result) throw Error("No placement suggestion returned.");
  const entry =
    result.kind === "section"
      ? entries.find(
          (e) =>
            entryIDs.get(e.id) === result.id &&
            included.some(([id]) => id === result.id),
        )
      : undefined;
  const category =
    result.kind === "entry"
      ? categories.find(
          (c) =>
            categoryIDs.get(c.id) === result.id &&
            sentCategories.some(([id]) => id === result.id),
        )
      : undefined;
  if (
    (result.kind === "section" && !entry) ||
    (result.kind === "entry" && result.id && !category)
  )
    throw Error("The model suggested an unknown destination.");
  return {
    kind: result.kind,
    reason: result.reason,
    entry,
    category,
    truncated,
  };
}
