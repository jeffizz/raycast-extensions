import { providers, type Provider } from "./core";
import { guidance, modelAssessment, parseModels } from "./model-catalog";
import {
  scopeIds,
  scopes,
  type Scope,
  type Selection,
  decodeChoice,
} from "./model-scopes";

export const sources = {
  openrouter: "https://openrouter.ai/api/v1/models",
  openai: "https://developers.openai.com/api/docs/models",
  gemini: "https://aistudio.google.com/docs/choosing-a-model",
  deepseek: "https://api-docs.deepseek.com/quick_start/pricing/",
} as const;
const workloads: Record<Scope, string> = {
  vocabulary:
    "High frequency. Study may trigger up to five sequential requests. Keep total cost and wait low. French POS, IPA when certain, bilingual Chinese/English senses, natural examples, reusable expressions, word families and precise comparisons. Avoid premium reasoning by default.",
  choices:
    "Small background calls. Pick only supplied IDs, avoid ambiguous synonyms, abstain when uncertain. 192 output tokens.",
  reading:
    "Up to 1,000 French characters. Explain nontrivial structures in order, tense, pronoun referents and underlying arguments. Distinguish reusable expressions from passage-specific details. Chinese explanations, up to 8,000 output tokens.",
  translation:
    "Preserve every French sentence and paragraph in order, grouping closely related short sentences. Align Chinese translations. Up to 12,000 output tokens.",
  ocr: "One page per request. Preserve accents, punctuation, paragraphs and dialogue order, and align Chinese translations. Up to 12,000 output tokens.",
  related:
    "Use a short excerpt for up to three independent grammar lessons with grounded examples. Distinguish reusable rules from vocabulary patterns. Up to 8,000 output tokens.",
  grammar:
    "Reason across long structured notes and category metadata. Preserve example translations, compare exceptions, design useful hierarchies. Up to 8,000 output tokens.",
  images:
    "One textbook screenshot per request. Interpret tables, headings, exceptions and examples into structured grammar notes without inventing missing material.",
};
type Candidate = {
  key: string;
  vision: boolean;
  evidence: string | (string | number)[];
};
type Material = {
  candidates: Candidate[];
  documents: Partial<Record<Provider, string>>;
};
export type Recommendation = {
  task: Scope;
  primary: string;
  alternatives: string[];
  reason: string;
};
export type Guide = {
  method?: "web" | "compact";
  at: number;
  researcher: Selection;
  consulted: Provider[];
  count: number;
  rows: Recommendation[];
};
const keyFormat =
  /^(?:openrouter:[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*|(?:openai|gemini|deepseek):[a-z0-9_.-]+)$/i;
const clean = (text: string) => text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();

async function readSource(
  provider: Provider,
  signal: AbortSignal,
  request: typeof fetch,
) {
  const response = await request(sources[provider], {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error("Source unavailable.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const limit = provider === "openrouter" ? 8_388_608 : 2_097_152;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > limit) {
      await reader.cancel();
      throw Error("Source too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function price(rate?: string) {
  const n = Number(rate);
  return typeof rate === "string" && rate.trim() && Number.isFinite(n) && n >= 0
    ? Number((n * 1e6).toPrecision(5))
    : "?";
}
// Filter unusable endpoints and duplicate release variants, not task suitability.
function noise(id: string) {
  const name = id.split("/").pop()!;
  return /(?:^|[-_.:])(?:preview\w*|experimental|exp|alpha|beta|deprecated|legacy|snapshot|latest|realtime|transcri\w*|embeddings?|tts|audio|video|image|imagegen|imagen|veo|sora|dall-e|speech|whisper|live|20\d{2}[-.]?\d{2}[-.]?\d{2}|\d{4}|00\d)(?:$|[-_.:])/i.test(
    name,
  );
}

function routerModels(raw: string) {
  const catalog = JSON.parse(raw);
  const limits = new Map<string, (number | string)[]>();
  for (const entry of catalog.data) {
    const output = entry.top_provider?.max_completion_tokens;
    limits.set(
      entry.id,
      [entry.context_length, output].map((value) =>
        Number.isSafeInteger(value) ? value : "?",
      ),
    );
  }
  return parseModels("openrouter", catalog)
    .filter(
      (m) =>
        keyFormat.test("openrouter:" + m.id) &&
        !m.id.startsWith("openrouter/") &&
        !m.deprecated &&
        !noise(m.id) &&
        m.inputs?.includes("text") &&
        m.outputs?.includes("text") &&
        m.supportedParameters?.includes("response_format") &&
        !modelAssessment(m).blocked,
    )
    .map((m) => ({
      key: "openrouter:" + m.id,
      vision: !!m.inputs?.includes("image"),
      evidence: [
        price(m.pricing?.prompt),
        price(m.pricing?.completion),
        ...limits.get(m.id)!,
      ],
    }));
}

function directMaterial(
  provider: Exclude<Provider, "openrouter">,
  raw: string,
) {
  const body =
    raw.match(
      /<(?:main|article)\b[^>]*>([\s\S]*?)<\/(?:main|article)>/i,
    )?.[1] ?? raw;
  const text = clean(
    body
      .replace(/<(script|style|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]{1,4000}>/g, " "),
  );
  const pattern = {
    openai: /\bModel ID\s+(gpt-\d[\w.-]*\w)\b/g,
    gemini: /\b(gemini-(?:\d[\w.-]*|helium)\w*)\b/g,
    deepseek: /\b(deepseek-[\w.-]+)\b/g,
  }[provider];
  const excerpt = text
    .slice(
      Math.max(
        0,
        text.search(
          {
            openai: /Choosing a model/i,
            gemini: /Compare \[Gemini/i,
            deepseek: /Model Details/i,
          }[provider],
        ),
      ),
    )
    .slice(0, 6500);
  const names =
    provider === "deepseek" ? excerpt.split("BASE URL")[0] : excerpt;
  const ids = [
    ...new Set([...names.matchAll(pattern)].map((match) => match[1])),
  ];
  const candidates: Candidate[] = [];
  for (const id of ids) {
    const model = { id, name: id };
    if (
      noise(id) ||
      modelAssessment(model).blocked ||
      !keyFormat.test(provider + ":" + id) ||
      (provider === "openai" && id.endsWith("-pro"))
    )
      continue;
    candidates.push({
      key: provider + ":" + id,
      vision:
        modelAssessment(model, "images").recommended ||
        (provider === "openai" &&
          /all latest OpenAI models support text and image input/i.test(
            excerpt,
          )),
      evidence: directEvidence(provider, excerpt, id),
    });
  }
  // Preserve the column order of the shared DeepSeek price table.
  const rates = excerpt.match(
    /1M INPUT TOKENS \(CACHE MISS\).{0,180}?(?= Concurrency Limit|$)/i,
  )?.[0];
  const summary =
    provider === "deepseek" && rates
      ? names.slice(0, 150) + " " + rates
      : provider === "gemini"
        ? "Model speeds and prices from the official comparison table."
        : excerpt.slice(0, 220);
  return { excerpt: summary, candidates };
}

function directEvidence(provider: Provider, excerpt: string, id: string) {
  if (provider === "openai") {
    const offset = excerpt.indexOf("Model ID " + id);
    if (offset >= 0) {
      const row = excerpt.slice(offset + 9, offset + 220).split("Model ID ")[0];
      const rates = row?.match(
        /Input price (\$[\d.,]+) .*?Output price (\$[\d.,]+).*?Max output (\S+)/,
      );
      if (rates)
        return `USD/M input ${rates[1]}, output ${rates[2]}. Max output ${rates[3]}.`;
    }
  }
  if (provider === "gemini") {
    const row = excerpt
      .split("| |")
      .find(
        (line) =>
          line.split("|")[0].includes("`" + id + "`") &&
          /\$[\d.,]+\s*\/\s*\$[\d.,]+/.test(line),
      );
    const rates = row?.match(/\$[\d.,]+\s*\/\s*\$[\d.,]+/);
    if (rates && row)
      return (
        "USD/M input/output " +
        rates[0] +
        ". " +
        (row.split("|")[1]?.trim().slice(0, 32) ?? "")
      );
  }
  return "See excerpt.";
}

async function fetchMaterial(
  signal: AbortSignal,
  request = fetch,
): Promise<Material> {
  signal.throwIfAborted();
  const ids = Object.keys(sources) as Provider[];
  const results = await Promise.all(
    ids.map(async (provider) => {
      try {
        const text = await readSource(provider, signal, request);
        if (provider === "openrouter")
          return {
            provider,
            candidates: routerModels(text),
            excerpt: "OpenRouter catalog. See individual rows.",
          };
        return { provider, ...directMaterial(provider, text) };
      } catch {
        return undefined;
      }
    }),
  );
  signal.throwIfAborted();
  const material: Material = { documents: {}, candidates: [] };
  for (const result of results) {
    if (!result?.candidates.length) continue;
    material.documents[result.provider] = result.excerpt;
    material.candidates.push(...result.candidates);
  }
  return material;
}

export async function collectMaterial(signal: AbortSignal, request = fetch) {
  const material = await fetchMaterial(signal, request);
  if (!material.documents.openrouter)
    throw Error("Could not verify the OpenRouter catalog. Try again later.");
  if (!material.candidates.some((c) => c.vision))
    throw Error("No verified vision candidates. Refresh again later.");
  return material;
}

export function researchInput(material?: Material) {
  const input = JSON.stringify({
    retrievedAt: new Date().toISOString(),
    tasks: scopeIds.map((id) => ({
      id,
      features: scopes[id][3],
      profile: guidance[id][0],
      priority: guidance[id][1],
      workload: workloads[id],
    })),
    ...(material
      ? {
          documents: material.documents,
          columns: [
            "exact key",
            "eligible for vision",
            "official excerpt or [USD per million input, USD per million output, context tokens, max output tokens]. ? means unknown",
          ],
          candidates: material.candidates.map((c) => [
            c.key,
            c.vision,
            c.evidence,
          ]),
        }
      : {
          officialPages: {
            ...sources,
            openrouter: "https://openrouter.ai/models",
          },
        }),
  });
  if (Buffer.byteLength(input) > (material ? 48000 : 5000))
    throw Error("Research input exceeds the request budget.");
  return input;
}

export async function researchGuide(
  researcher: Selection,
  signal: AbortSignal,
  send: (input: string) => Promise<string[]>,
  progress: (label: string) => void,
  request = fetch,
) {
  signal.throwIfAborted();
  const web = researcher.connection === "codex";
  progress(
    web
      ? "Researching official sources with Codex…"
      : "Checking official sources…",
  );
  const brief = web ? undefined : await collectMaterial(signal, request);
  signal.throwIfAborted();
  if (brief) progress("Comparing " + brief.candidates.length + " models…");
  const items = await send(researchInput(brief));
  signal.throwIfAborted();
  if (web) progress("Verifying model IDs and vision support…");
  // The CLI receives no catalog. Fetch it only for local verification.
  const evidence = brief ?? (await fetchMaterial(signal, request));
  signal.throwIfAborted();
  const guide = makeGuide(evidence, items, researcher);
  return { ...guide, method: web ? "web" : "compact" } satisfies Guide;
}

function validateRows(
  items: Recommendation[],
  allowed: (key: string, task: Scope) => boolean,
) {
  if (items.length !== scopeIds.length)
    throw Error("Expected recommendations for all eight tasks.");
  return scopeIds.map((task) => {
    const row = items.find((r) => r?.task === task);
    const valid = (key: string) =>
      typeof key === "string" &&
      key.length <= 210 &&
      keyFormat.test(key) &&
      allowed(key, task);
    if (
      !row ||
      !valid(row.primary) ||
      !Array.isArray(row.alternatives) ||
      row.alternatives.length > 2 ||
      !row.alternatives.every(valid) ||
      new Set([row.primary, ...row.alternatives]).size !==
        1 + row.alternatives.length ||
      typeof row.reason !== "string" ||
      !row.reason.trim() ||
      row.reason.length > 350 ||
      /https?:|www\.|[<>]/i.test(row.reason)
    )
      throw Error(
        "Invalid recommendation for " +
          scopes[task][0] +
          ". Try updating again.",
      );
    return {
      task,
      primary: row.primary,
      alternatives: row.alternatives,
      reason: clean(row.reason),
    };
  });
}

export function makeGuide(
  material: Material,
  items: string[],
  researcher: Selection,
): Guide {
  const available = new Map(material.candidates.map((c) => [c.key, c.vision]));
  const rows = validateRows(
    items.map((item) => JSON.parse(item)),
    (key, task) =>
      task === "ocr" || task === "images"
        ? available.get(key) === true
        : available.has(key),
  );
  return {
    at: Date.now(),
    researcher: { connection: researcher.connection, model: researcher.model },
    consulted: Object.keys(material.documents) as Provider[],
    count: available.size,
    rows,
  };
}

export function readGuide(raw?: string): Guide | undefined {
  if (!raw) return;
  try {
    const guide: Guide = JSON.parse(raw);
    const researcher = decodeChoice(JSON.stringify(guide.researcher));
    if (
      !researcher ||
      !Number.isSafeInteger(guide.at) ||
      guide.at <= 0 ||
      !Number.isSafeInteger(guide.count) ||
      !Array.isArray(guide.consulted) ||
      (guide.method !== "web" && !guide.consulted.includes("openrouter")) ||
      (guide.method === "web" && researcher.connection !== "codex") ||
      !guide.consulted.every((id) => Object.hasOwn(providers, id))
    )
      return;
    // Reports saved before ranked alternatives had one optional model string.
    const savedRows = guide.rows.map(
      (
        row:
          | Recommendation
          | (Omit<Recommendation, "alternatives"> & { alternative: string }),
      ) => {
        if (!("alternatives" in row)) {
          const { alternative } = row;
          return {
            ...row,
            alternatives: alternative === "" ? [] : [alternative],
          };
        }
        return row;
      },
    );
    const rows = validateRows(savedRows, (key) =>
      guide.consulted.includes(key.split(":")[0] as Provider),
    );
    return { ...guide, researcher, rows };
  } catch {
    return;
  }
}
