import { containsReadingCredential } from "./reading-analysis";
import { imageParameters, type ImageSettings } from "../grammar/image-settings";
import { LocalStorage, environment } from "@raycast/api";
import { createHash } from "node:crypto";
import { mkdir, writeFile, readdir, stat, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  extractResponseContent,
  vocabularyRequestOptions,
} from "./response-content";
import { generateCodex } from "./codex-cli";
import { recordUsage } from "./usage";
import { readRecentCache } from "./cache-access";
import { AIRequestError, providerErrorDetail } from "./provider-error";
import {
  Candidate,
  instruction,
  parseCandidates,
  Provider,
  Task,
} from "./core";
export type AIConfig = {
  connection?: "api" | "codex";
  cliPath?: string;
  provider: Provider;
  model: string;
  key: string;
};
// API and CLI backends share the same validated candidate contract.
export type GenerationBackend = (
  config: AIConfig,
  task: Task,
  input: string,
  signal: AbortSignal,
  force?: boolean,
) => Promise<AIResult>;
export async function getConfig(): Promise<AIConfig> {
  return (await LocalStorage.getItem<string>("vocabulary-ai-connection-v1")) ===
    "codex"
    ? getGlobalCodex()
    : getAPIConfig();
}
async function getGlobalCodex() {
  const cli = await getCodexConfig();
  const model = await LocalStorage.getItem<string>("ai-global-cli-model-v1");
  return model ? { ...cli, model } : cli;
}

export async function getCodexConfig(): Promise<AIConfig> {
  const cliPath = await LocalStorage.getItem<string>(
    "vocabulary-codex-path-v1",
  );
  const model = (
    await LocalStorage.getItem<string>("vocabulary-codex-model-v1")
  )?.trim();
  return {
    connection: "codex",
    provider: "openai",
    model: model || "CLI default",
    key: "",
    cliPath,
  };
}
export async function getAPIConfig(): Promise<AIConfig> {
  const raw = await LocalStorage.getItem<string>("vocabulary-ai-config-v1");
  if (!raw) throw Error("Configure AI Settings & Keys in Dashboard first.");
  const active = JSON.parse(raw) as AIConfig;
  const saved = await savedProviders();
  const config = saved[active.provider] ?? active;
  if (
    config.provider !== active.provider ||
    config.connection === "codex" ||
    !config.key?.trim() ||
    !active.model?.trim()
  )
    throw Error("Configure the API connection in AI Settings & Keys.");
  return { ...config, model: active.model };
}
export async function savedProviders() {
  return JSON.parse(
    (await LocalStorage.getItem<string>("vocabulary-ai-providers-v1")) ?? "{}",
  ) as Partial<Record<Provider, AIConfig>>;
}
export type AIResult = {
  items: Candidate[];
  usage: string;
  cached?: boolean;
  generatedAt?: string;
};
export async function generate(
  config: AIConfig,
  task: Task,
  input: string,
  signal: AbortSignal,
  force = false,
  cacheOnly = false,
  grammarSettings?: ImageSettings,
  image?: Parameters<typeof generateCodex>[5],
): Promise<AIResult> {
  if (
    config.connection !== "codex" &&
    (!config.key.trim() || !config.model.trim())
  )
    throw Error("API key and model are required.");
  if (
    input.length >
    (task === "grammar-placement" || task === "grammar-taxonomy"
      ? 100000
      : task === "reading" || task === "grammar-revision"
        ? 26000
        : 12000)
  )
    throw Error(
      "Choose fewer words or senses (input limit: 12,000 characters).",
    );
  if ((task === "collection-image") !== !!image)
    throw Error("Missing or unexpected image.");
  const collectionTask =
    task === "collection-image" || task === "collection-text";
  if (collectionTask && containsReadingCredential(input))
    throw Error("Remove possible credentials before sending.");
  const independent = task === "examples" || task === "collocations";
  const quiz = task === "multiple-choice";
  const grammarDraft =
    task === "reading-grammar" ||
    task === "library-grammar" ||
    task === "topic-grammar";
  const cacheable =
    !collectionTask &&
    task !== "chat" &&
    task !== "reading-chat" &&
    task !== "reading" &&
    !grammarDraft &&
    task !== "image-grammar" &&
    task !== "grammar-placement" &&
    task !== "grammar-taxonomy" &&
    task !== "grammar-revision" &&
    !quiz;
  const tokens = collectionTask
    ? 12000
    : quiz
      ? 192
      : task === "reading"
        ? 6000
        : grammarDraft || task === "grammar-taxonomy"
          ? 8000
          : 3000;
  const params =
    grammarDraft && grammarSettings
      ? imageParameters(config, grammarSettings)
      : undefined;
  const log = (
    provider: string,
    model: string,
    raw?: Record<string, unknown>,
  ) => recordUsage(provider, model, raw, task);
  const studyCache =
    independent ||
    task === "family" ||
    task === "mnemonic" ||
    task === "senses";
  const dir = join(
    environment.supportPath,
    studyCache ? `ai-${task}-cache` : "ai-cache",
  );
  const legacyDir = independent ? "ai-usage-cache" : "ai-cache";
  const retentionDays = studyCache ? 90 : 7;
  const maxEntries = studyCache ? 400 : 30;
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        task === "collocations"
          ? 16
          : task === "mnemonic"
            ? 13
            : task === "senses" || task === "family" || task === "comparison"
              ? 11
              : independent
                ? 12
                : 6,
        config.connection ?? "api",
        config.cliPath ?? "",
        config.provider,
        config.model,
        task,
        input,
        // Preserve the cache keys for requests that did not use source search.
        false,
      ]),
    )
    .digest("hex");
  const path = join(dir, hash + ".json");
  if (cacheable) await mkdir(dir, { recursive: true, mode: 0o700 });
  if (cacheable && !force) {
    type CacheEntry = { at: number; result: AIResult };
    const maxIdleMs = retentionDays * 86400000;
    const cached = await readRecentCache<CacheEntry>(path, maxIdleMs);
    if (cached?.result) return { ...cached.result, cached: true };
    if (studyCache) {
      const legacy = await readRecentCache<CacheEntry>(
        join(environment.supportPath, legacyDir, hash + ".json"),
        maxIdleMs,
        false,
      );
      if (legacy?.result) {
        try {
          await writeFile(path, JSON.stringify(legacy), {
            mode: 0o600,
            flag: "wx",
          });
          await pruneCache(dir, retentionDays, maxEntries);
        } catch {
          // Migration is best effort; the legacy hit is still usable.
        }
        return { ...legacy.result, cached: true };
      }
    }
  }
  if (cacheOnly) throw Error("No cached AI result.");
  if (config.connection === "codex") {
    let generated;
    try {
      generated = await generateCodex(
        task,
        input,
        signal,
        config.cliPath,
        config.model === "CLI default" ? undefined : config.model,
        image,
        (grammarSettings?.thinking === "default"
          ? undefined
          : grammarSettings?.thinking) as Parameters<typeof generateCodex>[6],
      );
    } catch (error) {
      await log("codex-cli", config.model);
      throw error;
    }
    await log("codex-cli", config.model, generated.usage);
    const result = {
      items: generated.items,
      usage: JSON.stringify(generated.usage),
      generatedAt: new Date().toISOString(),
    };
    signal.throwIfAborted();
    if (!cacheable) return result;
    await writeFile(path, JSON.stringify({ at: Date.now(), result }), {
      mode: 0o600,
    });
    await pruneCache(dir, retentionDays, maxEntries);
    return result;
  }
  const gemini = config.provider === "gemini";
  const urls = {
    openai: "https://api.openai.com/v1/chat/completions",
    deepseek: "https://api.deepseek.com/chat/completions",
    openrouter: "https://openrouter.ai/api/v1/chat/completions",
    gemini:
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(config.model.replace(/^models\//, "").trim()) +
      ":generateContent",
  };
  const mime =
    image?.extension === "jpg" ? "image/jpeg" : "image/" + image?.extension;
  const base64 = image?.bytes.toString("base64");
  const response = await fetch(urls[config.provider], {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    headers: {
      "Content-Type": "application/json",
      ...(gemini
        ? { "x-goog-api-key": config.key }
        : { Authorization: "Bearer " + config.key }),
    },
    body: JSON.stringify(
      gemini
        ? {
            systemInstruction: { parts: [{ text: instruction(task) }] },
            contents: [
              {
                role: "user",
                parts: [
                  { text: input },
                  ...(image
                    ? [{ inlineData: { mimeType: mime, data: base64 } }]
                    : []),
                ],
              },
            ],
            generationConfig: {
              responseMimeType: "application/json",
              maxOutputTokens: tokens,
              ...params,
            },
          }
        : {
            model: config.model,
            messages: [
              { role: "system", content: instruction(task) },
              {
                role: "user",
                content: image
                  ? [
                      { type: "text", text: input },
                      {
                        type: "image_url",
                        image_url: { url: `data:${mime};base64,${base64}` },
                      },
                    ]
                  : input,
              },
            ],
            response_format: { type: "json_object" },
            ...(params ? {} : vocabularyRequestOptions(config.provider)),
            ...(config.provider === "openai"
              ? { max_completion_tokens: tokens }
              : { max_tokens: tokens }),
            ...(config.provider === "openrouter"
              ? { provider: { allow_fallbacks: false } }
              : {}),
            ...params,
          },
    ),
  }).catch(async (error) => {
    await log(config.provider, config.model);
    throw error;
  });
  if (!response.ok) {
    await log(config.provider, config.model);
    const detail = image
      ? (await response.body?.cancel(),
        "Image request failed. Check model compatibility.")
      : await providerErrorDetail(response, config.key);
    throw new AIRequestError(
      response.status,
      config.provider,
      config.model,
      detail,
    );
  }
  const data = await (async () => {
    const reader = response.body?.getReader();
    if (!reader) throw Error("Empty AI response.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 200000) {
        await reader.cancel();
        throw Error("AI response exceeds size limit.");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  })().catch(async (error) => {
    await log(config.provider, config.model);
    throw error;
  });
  await log(
    config.provider,
    config.model,
    gemini ? (data.usageMetadata ?? {}) : (data.usage ?? {}),
  );
  const raw = extractResponseContent(data, config.provider);
  const result = {
    generatedAt: new Date().toISOString(),
    items: parseCandidates(raw, task),
    usage: JSON.stringify(
      gemini ? (data.usageMetadata ?? {}) : (data.usage ?? {}),
    ),
  };
  signal.throwIfAborted();
  if (!cacheable) return result;
  await writeFile(path, JSON.stringify({ at: Date.now(), result }), {
    mode: 0o600,
  });
  await pruneCache(dir, retentionDays, maxEntries);
  return result;
}
async function pruneCache(
  dir: string,
  retentionDays: number,
  maxEntries: number,
) {
  const files = await readdir(dir);
  const ranked = [];
  for (const f of files) {
    if (!/^[a-f0-9]{64}\.json$/.test(f)) continue;
    const info = await stat(join(dir, f)).catch(() => undefined);
    if (info) ranked.push({ f, time: info.mtimeMs });
  }
  ranked.sort((a, b) => b.time - a.time);
  await Promise.all(
    ranked
      .filter(
        (f, i) =>
          i >= maxEntries || Date.now() - f.time > retentionDays * 86400000,
      )
      .map((f) => rm(join(dir, f.f), { force: true })),
  );
}

export async function rememberedConfig({
  connection,
  model,
}: {
  connection: Provider | "codex";
  model: string;
}) {
  if (connection === "codex") return { ...(await getCodexConfig()), model };
  const configs = await savedProviders();
  const active = configs[connection]
    ? undefined
    : await getAPIConfig().catch(() => undefined);
  const config =
    configs[connection] ??
    (active?.provider === connection ? active : undefined);
  if (
    !config?.key?.trim() ||
    config.provider !== connection ||
    config.connection === "codex"
  )
    throw Error("Choose a model again. The saved connection is unavailable.");
  return { ...config, model };
}
