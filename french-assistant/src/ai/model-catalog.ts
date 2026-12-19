import type { Target } from "./model-scopes";
import { Provider } from "./core";
export type ModelOption = {
  id: string;
  name: string;
  description?: string;
  pricing?: { prompt?: string; completion?: string };
  supportedParameters?: string[];
  inputs?: string[];
  outputs?: string[];
  created?: number;
  discovered?: number;
  deprecated?: boolean;
};
export const recommendations: Record<Provider, string> = {
  openai:
    "Choose a general model supporting JSON chat responses. Not selected automatically.",
  gemini:
    "Prefer stable content generation models with text output. Not selected automatically.",
  deepseek: "Check image support for vision tasks. Not selected automatically.",
  openrouter:
    "Use input, output and structured response capabilities. Not selected automatically.",
};

export const guidance: Record<Target, [string, string]> = {
  global: [
    "Balanced",
    "Start with a multilingual model with reliable JSON output. Choose vision if image tasks inherit this default.",
  ],
  vocabulary: [
    "Balanced",
    "Prefer precise French, Chinese and English meanings, pronunciation and natural examples at interactive speed.",
  ],
  choices: ["Fast", "Short, low-latency selection of existing answer IDs."],
  reading: [
    "Balanced / Quality",
    "Look for accurate contextual meanings, pronoun references, tenses and sentence structure.",
  ],
  translation: [
    "Fast",
    "Prioritize faithful transcription of pasted text and fluent Chinese translation.",
  ],
  ocr: [
    "Vision",
    "Require image input and accurate French spelling, punctuation and reading order.",
  ],
  related: [
    "Quality",
    "Prefer accurate distinctions between constructions and enough output for independent lessons.",
  ],
  grammar: [
    "Quality",
    "Choose strong reasoning and long structured output for notes and category plans.",
  ],
  images: [
    "Vision + Quality",
    "Require vision with reliable interpretation of tables, examples and grammar rules.",
  ],
};
const day = 86400000;
export function markNew(
  models: ModelOption[],
  previous: ModelOption[],
  now = Date.now(),
) {
  const prior = new Map(previous.map((m) => [m.id, m.discovered]));
  return models.map((m) => {
    const discovered = prior.has(m.id)
      ? prior.get(m.id)
      : prior.size
        ? now
        : undefined;
    return discovered && now - discovered < 30 * day ? { ...m, discovered } : m;
  });
}
export function modelAssessment(
  model: ModelOption,
  target: Target = "global",
  now = Date.now(),
) {
  const id = model.id.toLowerCase().split("/").pop()!;
  const wantsVision = target === "ocr" || target === "images";
  const special =
    /(?:^|[-_.:])(embeddings?|whisper|tts|transcri\w*|dall-e|image|imagegen|moderation|realtime|audio|video|veo|imagen|music|speech|rerank\w*|live|native-audio)(?:$|[-_.:])/.test(
      id,
    );
  const blocked =
    special ||
    !!(model.outputs && !model.outputs.includes("text")) ||
    !!(
      model.inputs &&
      (!model.inputs.includes("text") ||
        (wantsVision && !model.inputs.includes("image")))
    );
  const hidden =
    model.deprecated ||
    /(?:^|[-_.:])(search|codex|deep-research|computer-use|instruct)(?:$|[-_.:])/.test(
      id,
    ) ||
    /(?:^|[-_.:])(preview|exp|experimental|beta|deprecated|latest|legacy|alpha|snapshot|20\d\d-\d\d-\d\d|\d{4}|00\d)(?:$|[-_.:])/.test(
      id,
    );
  const fast =
    /(?:^|[-_.:])(mini|lite|nano|flash|haiku|small)(?:$|[-_.:])/.test(id);
  const quality =
    /(?:^|[-_.:])(pro|opus|neon|carbon|large|reasoner|o[134])(?:$|[-_.:])/.test(
      id,
    );
  const known =
    /^(?:gpt-\d|o[134](?:-|$)|gemini-(?:\d|helium)|deepseek-(?:v\d|chat|flash|reasoner)|claude-(?:opus|sonnet|haiku|[34]))/.test(
      id,
    );
  const json = model.supportedParameters?.some((p) =>
    ["structured_outputs", "response_format", "json_schema"].includes(p),
  );
  const vision = model.inputs
    ? model.inputs.includes("image")
    : /^(?:gemini-(?:[23](?:\.\d+)?-(?:flash(?:-lite)?|pro)|helium|4-(?:neon|carbon))|gpt-(?:4o|4\.1|5|6\.2-sol)(?:-mini)?|deepseek-flash)$/.test(
        id,
      );
  const tier = fast ? "Fast" : quality ? "Quality" : "Balanced";
  const order =
    target === "choices" || target === "translation"
      ? ["Fast", "Balanced", "Quality"]
      : ["grammar", "related", "images"].includes(target)
        ? ["Quality", "Balanced", "Fast"]
        : ["Balanced", "Quality", "Fast"];
  const recommended =
    !blocked &&
    !hidden &&
    (!wantsVision || vision) &&
    (model.supportedParameters ? !!json : known);
  return {
    blocked,
    recommended,
    tier,
    hidden,
    rank: blocked ? 6 : hidden ? 5 : !recommended ? 4 : order.indexOf(tier),
    fresh: !!model.discovered && now - model.discovered < 30 * day,
    reason: blocked
      ? "Incompatible input or output"
      : hidden
        ? "Preview, alias or older variant"
        : wantsVision && !vision
          ? "Vision support unconfirmed"
          : recommended
            ? "Local suggestion based on task and model metadata. No generation test."
            : "Compatibility unconfirmed",
  };
}
export function shortlist(
  models: ModelOption[],
  target: Target,
  current: string | undefined,
  used: string[],
  now = Date.now(),
) {
  const seen = new Set(current ? [current] : []);
  const rated = models
    .map((m) => ({ m, ...modelAssessment(m, target, now) }))
    .filter((r) => !r.blocked && !r.hidden && r.m.id !== current)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (b.m.created ?? 0) - (a.m.created ?? 0) ||
        b.m.id.localeCompare(a.m.id, "en", { numeric: true }),
    );
  const pick = (options: typeof rated, cap: number) => {
    const out: ModelOption[] = [];
    for (const r of options) {
      if (out.length >= cap || seen.size >= 5) break;
      if (seen.has(r.m.id)) continue;
      out.push(r.m);
      seen.add(r.m.id);
    }
    return out;
  };
  const popular = pick(
    rated
      .filter((r) => used.includes(r.m.id))
      .sort((a, b) => used.indexOf(a.m.id) - used.indexOf(b.m.id)),
    2,
  );
  const fresh = pick(
    rated.filter((r) => r.fresh && r.recommended),
    1,
  );
  const eligible = rated.filter((r) => r.recommended && !seen.has(r.m.id));
  const best = eligible.filter(
    (r, i) => i === 0 || eligible[i - 1].tier !== r.tier,
  );
  const suggested = pick([...best, ...eligible], 3);
  return { popular, suggested, fresh };
}
function strings(values: unknown) {
  return Array.isArray(values) && values.every((v) => typeof v === "string")
    ? values.slice(0, 100)
    : undefined;
}
export function parseModels(provider: Provider, value: unknown): ModelOption[] {
  const data = value as {
    data?: {
      id?: string;
      name?: string;
      description?: string;
      pricing?: { prompt?: string; completion?: string };
      supported_parameters?: string[];
    }[];
    models?: {
      name?: string;
      displayName?: string;
      description?: string;
      supportedGenerationMethods?: string[];
    }[];
  };
  const items =
    provider === "gemini"
      ? (data.models ?? [])
          .filter((m) =>
            m.supportedGenerationMethods?.includes("generateContent"),
          )
          .map((m) => ({
            id: m.name?.replace(/^models\//, ""),
            name: m.displayName,
            description: m.description,
          }))
      : (data.data ?? []);
  return [
    ...new Map(
      items
        .filter(
          (m) =>
            typeof m.id === "string" && m.id.length > 0 && m.id.length < 200,
        )
        .map((m) => {
          const metadata = m as {
            architecture?: {
              input_modalities?: string[];
              output_modalities?: string[];
            };
            created?: number;
            deprecated?: boolean;
            description?: string;
            pricing?: { prompt?: string; completion?: string };
            supported_parameters?: string[];
          };
          const inputs = strings(metadata.architecture?.input_modalities);
          const outputs = strings(metadata.architecture?.output_modalities);
          const params = strings(metadata.supported_parameters);
          return [
            m.id!,
            {
              id: m.id!,
              name: m.name ?? m.id!,
              ...(inputs?.length ? { inputs } : {}),
              ...(outputs?.length ? { outputs } : {}),
              ...(Number.isSafeInteger(metadata.created)
                ? { created: metadata.created }
                : {}),
              ...(metadata.deprecated === true ? { deprecated: true } : {}),
              ...(metadata.description
                ? { description: metadata.description.slice(0, 500) }
                : {}),
              ...(metadata.pricing ? { pricing: metadata.pricing } : {}),
              ...(params ? { supportedParameters: params } : {}),
            },
          ] as const;
        }),
    ).values(),
  ].sort((a, b) => a.id.localeCompare(b.id));
}

export function guidePick(
  models: ModelOption[],
  scope: Target,
  provider: Provider,
) {
  let best: ModelOption | undefined;
  let rank = Infinity;
  for (const model of models) {
    if (
      provider === "deepseek" &&
      (scope === "ocr" || scope === "images") &&
      model.id !== "deepseek-flash"
    )
      continue;
    const info = modelAssessment(model, scope);
    if (!info.recommended) continue;
    if (
      !best ||
      info.rank < rank ||
      (info.rank === rank &&
        ((model.created ?? 0) - (best.created ?? 0) ||
          model.id.localeCompare(best.id, "en", { numeric: true })) > 0)
    ) {
      best = model;
      rank = info.rank;
    }
  }
  return best?.id ?? "";
}
