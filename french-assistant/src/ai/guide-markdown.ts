import { md } from "../core/presentation";
import { providers, type Provider } from "./core";
import { guidance } from "./model-catalog";
import { sources, type Guide } from "./model-research";
import { scopeIds, scopeName, selectionLabel } from "./model-scopes";

function modelLink(key: string) {
  const [connection, id] = key.split(":") as [Provider, string];
  const url =
    connection === "openrouter"
      ? "https://openrouter.ai/" + id
      : sources[connection];
  return `[${providers[connection]} · ${md(id)}](${url})`;
}
function recommendationCell(row: Guide["rows"][number], showReasons: boolean) {
  const lines = [
    "**" + modelLink(row.primary) + "**",
    ...row.alternatives.map(modelLink),
  ];
  if (showReasons) lines.push(md(row.reason));
  return lines.join("<br>");
}

export function guideMarkdown(guide?: Guide, showReasons = false) {
  const table = [
    "| Learning task | Profile | " +
      (guide ? "First choice" : "What matters") +
      " |",
    "| --- | --- | --- |",
    ...scopeIds.map(
      (id, i) =>
        `| ${i + 1}. ${scopeName(id)} | ${guidance[id][0]} | ${guide ? recommendationCell(guide.rows[i], showReasons) : guidance[id][1]} |`,
    ),
  ].join("\n");
  const parts = ["# Model Selection Guide"];
  if (guide) {
    const missing = (Object.keys(sources) as Provider[]).filter(
      (id) => !guide.consulted.includes(id),
    );
    parts.push(
      `**Updated ${new Date(guide.at).toLocaleString()}** · ${md(selectionLabel(guide.researcher))} · ${guide.method === "web" ? "Live web search" : guide.count + " candidates"}`,
    );
    if (Date.now() - guide.at >= 90 * 86400000)
      parts.push(
        "Older than 90 days. Use Update Recommendations to review current options.",
      );
    if (missing.length)
      parts.push(
        "Verification source unavailable for " +
          missing.map((id) => providers[id]).join(", ") +
          ".",
      );
    parts.push(table);
    parts.push(
      guide.method === "web" ? "## Verification sources" : "## Sources",
      guide.consulted
        .map((id) => `[${providers[id]}](${sources[id]})`)
        .join(" · "),
      (guide.method === "web"
        ? "Codex searched the web. Model IDs and vision eligibility were checked against public sources."
        : "AI estimates from selected public excerpts and catalog entries.") +
        " No benchmarks or account access checks. Availability and prices can change. Your learning models stay unchanged.",
    );
  } else {
    parts.push(
      "No research yet. Choose a research model, then run Update Recommendations to compare current models for all eight tasks.",
      table,
    );
  }
  return [
    ...parts,
    "## Profiles",
    "**Fast** · Prioritize low latency for frequent tasks like picking answer IDs or translating text.",
    "**Balanced** · Aim for reliable multilingual answers at interactive speed for daily study.",
    "**Quality** · Favor detailed reasoning and coherent long answers for grammar and difficult passages. Responses may take longer.",
    "**Vision** · Requires image input. Pair with Quality for complex tables and grammar screenshots.",
  ].join("\n\n");
}
