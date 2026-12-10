import { confirmAlert } from "@raycast/api";
import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";
import { generate, type AIConfig } from "../ai/client";
import { inspectReadingInput } from "../ai/reading-analysis";
import {
  imageGrammarInstruction as instruction,
  DEEPSEEK_VISION_MODEL,
} from "./draft-model";
import { generateCodex } from "../ai/codex-cli";
export type { GrammarDraft } from "./draft-model";
import { providers } from "../ai/core";
import { parseImageDraftResponse } from "./image-response";
import { recordUsage } from "../ai/usage";
import { AIRequestError, providerErrorDetail } from "../ai/provider-error";
import { deepSeekImagePayload } from "./deepseek-image";
import {
  imagePreferences,
  imageParameters,
  type ImageExchange,
  type ImageSettings,
} from "./image-settings";

export type SourceImage = {
  bytes: Buffer;
  extension: "png" | "jpg";
  name: string;
};
const maxImage = 3 * 1024 * 1024;

export async function inspectSource(
  path: string,
  signal: AbortSignal,
): Promise<SourceImage> {
  const name = basename(path);
  const file = await open(path, "r");
  let bytes: Buffer;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxImage)
      throw Error("Choose one PNG or JPEG image up to 3 MiB.");
    bytes = Buffer.alloc(info.size);
    const read = await file.read(bytes, 0, bytes.length, 0);
    if (read.bytesRead !== bytes.length)
      throw Error("The image changed while being read.");
  } finally {
    await file.close();
  }
  const extension = bytes
    .subarray(0, 8)
    .equals(Buffer.from("89504e470d0a1a0a", "hex"))
    ? "png"
    : bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
      ? "jpg"
      : undefined;
  if (!extension) throw Error("Choose a PNG or JPEG image.");
  const { stdout } = await promisify(execFile)(
    "/usr/bin/sips",
    ["-g", "pixelWidth", "-g", "pixelHeight", path],
    { signal, timeout: 5000, maxBuffer: 8192 },
  );
  const width = Number(stdout.match(/pixelWidth: (\d+)/)?.[1]);
  const height = Number(stdout.match(/pixelHeight: (\d+)/)?.[1]);
  if (!(width > 0 && height > 0 && width * height <= 8000000))
    throw Error("Crop the image to at most 8 megapixels.");
  if (width > 8192 || height > 8192)
    throw Error("Crop the image to at most 8,192 pixels per side.");
  return { bytes, extension, name };
}

export async function draftFromReading(
  text: string,
  signal: AbortSignal,
  config: AIConfig,
  settings: ImageSettings,
) {
  const input = inspectReadingInput(text);
  if (!input.sentences) throw Error(input.error);
  const provider =
    config.connection === "codex" ? "Codex CLI" : providers[config.provider];
  if (
    !(await confirmAlert({
      title: "Generate Grammar Drafts?",
      message: `Send only the original excerpt to ${provider} (${config.model}) for a separate grammar request.${input.warning ? " The excerpt may contain personal contact or account information." : ""} The original analysis will not change.`,
      primaryAction: { title: "Send Excerpt" },
    }))
  )
    return;
  signal.throwIfAborted();
  const result = await generate(
    config,
    "reading-grammar",
    JSON.stringify({ text }),
    signal,
    false,
    false,
    settings,
  );
  signal.throwIfAborted();
  return result.items.flatMap(({ grammarDraft }) => {
    if (!grammarDraft) return [];
    if (!grammarDraft.document)
      throw Error("The model did not return a structured grammar document.");
    return [grammarDraft];
  });
}

export async function draftFromImage(
  image: SourceImage,
  config: AIConfig,
  signal: AbortSignal,
  guidance = "",
  overrides?: ImageSettings,
  observe?: (exchange: ImageExchange) => void,
) {
  if (guidance.length > 1500)
    throw Error("Keep revision instructions under 1,500 characters.");
  const requestInstruction = guidance.trim()
    ? instruction +
      "\nUser revision instructions: " +
      JSON.stringify(guidance.trim())
    : instruction;
  const cli = config.connection === "codex";
  if (
    !cli &&
    config.provider === "deepseek" &&
    config.model !== DEEPSEEK_VISION_MODEL
  )
    throw Error("Choose DeepSeek Flash for image input.");
  if (!cli && (!config.key.trim() || !config.model.trim()))
    throw Error("Configure an API key and a vision model first.");
  const provider = cli ? "Codex CLI" : providers[config.provider];
  const settings = imagePreferences(config, overrides);
  const parameters = imageParameters(config, settings);
  const exchange: ImageExchange = {
    request: {
      provider,
      model: config.model,
      parameters,
      imageBytes: image.bytes.length,
      hasGuidance: !!guidance.trim(),
    },
  };
  if (
    !(await confirmAlert({
      title: "Send Image to AI?",
      message: `Send ${image.name} to ${provider} (${config.model}). The provider may retain it independently of your local settings.`,
      primaryAction: { title: "Send Image" },
    }))
  )
    return;
  signal.throwIfAborted();
  observe?.(exchange);
  if (cli) {
    let usage: Record<string, unknown> | undefined;
    try {
      const generated = await generateCodex(
        "image-grammar",
        guidance.trim(),
        signal,
        config.cliPath,
        config.model === "CLI default" ? undefined : config.model,
        image,
        settings.thinking === "default"
          ? undefined
          : (settings.thinking as "low" | "medium" | "high"),
        (output) => {
          exchange.raw = output;
        },
      );
      usage = generated.usage;
      exchange.usage = usage;
      const draft = generated.items[0]?.grammarDraft;
      if (!draft) throw Error("Codex did not return a usable grammar draft.");
      return draft;
    } finally {
      await recordUsage(
        "codex-cli",
        config.model,
        usage,
        "image-grammar",
      ).catch(() => {});
    }
  }
  const mime = image.extension === "jpg" ? "image/jpeg" : "image/png";
  const base64 = image.bytes.toString("base64");
  const gemini = config.provider === "gemini";
  const endpoint = gemini
    ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model.replace(/^models\//, ""))}:generateContent`
    : config.provider === "openai"
      ? "https://api.openai.com/v1/chat/completions"
      : config.provider === "deepseek"
        ? "https://api.deepseek.com/chat/completions"
        : "https://openrouter.ai/api/v1/chat/completions";
  let usage: Record<string, unknown> | undefined;
  try {
    const res = await fetch(endpoint, {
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
              systemInstruction: { parts: [{ text: requestInstruction }] },
              contents: [
                {
                  role: "user",
                  parts: [{ inlineData: { mimeType: mime, data: base64 } }],
                },
              ],
              generationConfig: {
                responseMimeType: "application/json",
                ...parameters,
              },
            }
          : config.provider === "deepseek"
            ? deepSeekImagePayload(
                config.model,
                requestInstruction,
                mime,
                base64,
                settings,
              )
            : {
                model: config.model,
                messages: [
                  { role: "system", content: requestInstruction },
                  {
                    role: "user",
                    content: [
                      {
                        type: "image_url",
                        image_url: { url: `data:${mime};base64,${base64}` },
                      },
                    ],
                  },
                ],
                response_format: { type: "json_object" },
                ...parameters,
                ...(config.provider === "openrouter"
                  ? { provider: { allow_fallbacks: false } }
                  : {}),
              },
      ),
    });
    exchange.status = res.status;
    const reader = res.body?.getReader();
    if (!reader) throw Error("Empty AI response.");
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.length;
      if (total > 96000) {
        await reader.cancel();
        throw Error("AI response exceeds its size limit.");
      }
      chunks.push(item.value);
    }
    const rawResponse = Buffer.concat(chunks).toString("utf8");
    exchange.raw = rawResponse;
    if (!res.ok) {
      const detail = await providerErrorDetail(
        new Response(rawResponse),
        config.key,
      ).catch(() => "Could not read provider error details.");
      throw new AIRequestError(
        res.status,
        provider,
        config.model,
        detail.replace(
          /data:image\/[^;,\s]+;base64,[A-Za-z0-9+/=]*/gi,
          "[IMAGE DATA REDACTED]",
        ),
      );
    }
    let data;
    try {
      data = JSON.parse(rawResponse);
    } catch {
      throw Error(
        "The provider returned a response body that is not valid JSON.",
      );
    }
    usage = gemini ? data.usageMetadata : data.usage;
    return parseImageDraftResponse(data, config.provider, total, rawResponse);
  } finally {
    await recordUsage(
      config.provider,
      config.model,
      usage,
      "image-grammar",
    ).catch(() => {});
  }
}
