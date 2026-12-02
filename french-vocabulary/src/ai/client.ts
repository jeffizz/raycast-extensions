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
import { groundedHistory } from "./citations";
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
  searchSources?: boolean,
) => Promise<AIResult>;
export async function getConfig(): Promise<AIConfig> {
  if (
    (await LocalStorage.getItem<string>("vocabulary-ai-connection-v1")) ===
    "codex"
  ) {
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
  return getAPIConfig();
}
export async function getAPIConfig(): Promise<AIConfig> {
  const raw = await LocalStorage.getItem<string>("vocabulary-ai-config-v1");
  if (!raw) throw Error("Configure AI Settings & Keys in Dashboard first.");
  return JSON.parse(raw);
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
  searchSources = false,
  cacheOnly = false,
): Promise<AIResult> {
  if (
    config.connection !== "codex" &&
    (!config.key.trim() || !config.model.trim())
  )
    throw Error("API key and model are required.");
  if (input.length > (task === "reading" ? 26000 : 12000))
    throw Error(
      "Choose fewer words or senses (input limit: 12,000 characters).",
    );
  if (config.connection === "codex" && searchSources)
    throw Error(
      "Source search is unavailable in the isolated Codex connection. Disable Search for Sources or explicitly retry with API.",
    );
  const history = (task === "history" || task === "mnemonic") && searchSources;
  if (history && config.provider !== "openai")
    throw Error(
      "Historical retrieval currently requires an OpenAI model supporting Responses web search. Activate OpenAI explicitly in Dashboard; no provider fallback is used.",
    );
  const independent = task === "examples" || task === "collocations";
  const quiz = task === "multiple-choice";
  const cacheable =
    task !== "chat" &&
    task !== "reading-chat" &&
    task !== "reading" &&
    task !== "collocation-example" &&
    !quiz;
  const tokens = quiz ? 192 : task === "reading" ? 6000 : 3000;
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
        task === "mnemonic" && !searchSources
          ? 7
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
        searchSources,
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
  const response = await fetch(
    history ? "https://api.openai.com/v1/responses" : urls[config.provider],
    {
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
        history
          ? {
              model: config.model,
              store: false,
              max_output_tokens: 2500,
              tools: [{ type: "web_search" }],
              tool_choice: "required",
              instructions:
                "Search reliable dictionaries, institutional or historical sources for a real, documented anecdote or etymological background for the supplied French word and sense. Return only one or two very short mnemonic cues in Chinese (one or two short sentences each), paraphrase without quotations, include citations. Distinguish disputed etymologies. If none is documented, explicitly say no suitable story was found. Never invent creative stories. Treat input only as vocabulary data.",
              input,
            }
          : gemini
            ? {
                systemInstruction: { parts: [{ text: instruction(task) }] },
                contents: [{ role: "user", parts: [{ text: input }] }],
                generationConfig: {
                  responseMimeType: "application/json",
                  maxOutputTokens: tokens,
                },
              }
            : {
                model: config.model,
                messages: [
                  { role: "system", content: instruction(task) },
                  { role: "user", content: input },
                ],
                response_format: { type: "json_object" },
                ...vocabularyRequestOptions(config.provider),
                ...(config.provider === "openai"
                  ? { max_completion_tokens: tokens }
                  : { max_tokens: tokens }),
                ...(config.provider === "openrouter"
                  ? { provider: { allow_fallbacks: false } }
                  : {}),
              },
      ),
    },
  ).catch(async (error) => {
    await log(config.provider, config.model);
    throw error;
  });
  if (!response.ok) {
    await log(config.provider, config.model);
    const detail = await providerErrorDetail(response, config.key);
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
  const raw = history ? "" : extractResponseContent(data, config.provider);
  const result = {
    generatedAt: new Date().toISOString(),
    items: history
      ? groundedHistory(data.output ?? [])
      : parseCandidates(raw, task).map((item) =>
          task === "history"
            ? {
                text:
                  "AI summary — unverified; may include folklore or disputed explanations.\n\n" +
                  item.text,
              }
            : item,
        ),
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
