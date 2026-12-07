import type { Provider } from "../ai/core";
import { extractResponseContent } from "../ai/response-content";
import { parseImageGrammarDraft } from "./draft-model";
import { GrammarDocumentError } from "./document";

export class ImageDraftResponseError extends Error {
  constructor(
    message: string,
    readonly diagnostics: string,
    readonly rawResponse?: string,
  ) {
    super(message);
    this.name = "ImageDraftResponseError";
  }
}

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export function parseImageDraftResponse(
  value: unknown,
  provider: Provider,
  responseBytes: number,
  rawResponse?: string,
) {
  const data = value as {
    choices?: { finish_reason?: unknown }[];
    candidates?: { finishReason?: unknown }[];
    usage?: { completion_tokens?: unknown };
    usageMetadata?: {
      candidatesTokenCount?: unknown;
      thoughtsTokenCount?: unknown;
    };
  } | null;
  const finish =
    provider === "gemini"
      ? data?.candidates?.[0]?.finishReason
      : data?.choices?.[0]?.finish_reason;
  const finishReason =
    finish == null
      ? null
      : typeof finish === "string" &&
          [
            "stop",
            "length",
            "content_filter",
            "tool_calls",
            "STOP",
            "MAX_TOKENS",
            "SAFETY",
            "RECITATION",
            "BLOCKLIST",
            "PROHIBITED_CONTENT",
            "SPII",
            "OTHER",
          ].includes(finish)
        ? finish
        : "unrecognized";
  let answer: string | undefined;
  let parsed: unknown;
  try {
    answer = extractResponseContent(value, provider);
    return parseImageGrammarDraft(answer, (value) => {
      parsed = value;
    });
  } catch (error) {
    const expected = [
      "title",
      "heading",
      "aliases",
      "notes",
      "document",
      "body",
      "examples",
      "items",
      "blocks",
      "version",
    ];
    const fields =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? Object.fromEntries(
            expected.map((key) => {
              const record = parsed as Record<string, unknown>;
              const field = Object.hasOwn(record, key)
                ? record[key]
                : undefined;
              return [
                key,
                field === undefined
                  ? "missing"
                  : field === null
                    ? "null"
                    : Array.isArray(field)
                      ? "array"
                      : typeof field === "string" && !field.trim()
                        ? "empty string"
                        : typeof field,
              ];
            }),
          )
        : null;
    throw new ImageDraftResponseError(
      error instanceof Error
        ? error.message
        : "Image draft response could not be parsed.",
      JSON.stringify(
        {
          provider,
          stage:
            answer === undefined
              ? "provider-response"
              : parsed === undefined
                ? "json-syntax"
                : "draft-validation",
          finishReason,
          outputTokens: count(
            provider === "gemini"
              ? data?.usageMetadata?.candidatesTokenCount
              : data?.usage?.completion_tokens,
          ),
          thinkingTokens: count(data?.usageMetadata?.thoughtsTokenCount),
          responseBytes,
          answerCharacters: answer?.length ?? null,
          topLevelFields: fields,
          validation:
            error instanceof GrammarDocumentError
              ? { path: error.path, reason: error.reason }
              : null,
        },
        null,
        2,
      ),
      rawResponse,
    );
  }
}
