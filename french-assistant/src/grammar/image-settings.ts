import type { AIConfig } from "../ai/client";

export type ImageSettings = { maxTokens: number; thinking: string };
export type ImageExchange = {
  request: {
    provider: string;
    model: string;
    parameters: object;
    imageBytes: number;
    hasGuidance: boolean;
  };
  status?: number;
  raw?: string;
  usage?: Record<string, unknown>;
};

export function imageConnection(config: AIConfig) {
  return config.connection === "codex" ? "codex" : config.provider;
}

export function thinkingChoices(config: AIConfig): string[] {
  switch (imageConnection(config)) {
    case "deepseek":
      return ["disabled", "low", "high", "max"];
    case "gemini": {
      const model = config.model.replace(/^models\//, "");
      if (model.startsWith("gemini-2.5"))
        return ["default", "budget:1024", "budget:2048", "budget:4096"];
      if (model.startsWith("gemini-4-hydrogen"))
        return ["default", "low", "medium", "high", "xhigh"];
      if (model.startsWith("gemini-4"))
        return ["default", "low", "medium", "high"];
      if (model.startsWith("gemini-3")) return ["default", "low", "high"];
      return ["default"];
    }
    case "openai":
      if (/^gpt-6\.(?:1|2)(?:-|$)/.test(config.model))
        return ["default", "low", "medium", "high", "xhigh"];
      return ["default", "low", "medium", "high"];
    case "codex":
      return ["default", "low", "medium", "high", "xhigh"];
    default:
      return ["default", "low", "medium", "high"];
  }
}

export function imagePreferences(
  config: AIConfig,
  value?: Partial<ImageSettings>,
): ImageSettings {
  const maxTokens = value?.maxTokens ?? 8000;
  const thinking =
    imageConnection(config) === "deepseek" && value?.thinking === "enabled"
      ? "high"
      : (value?.thinking ?? thinkingChoices(config)[0]);
  if (!Number.isInteger(maxTokens) || maxTokens < 256 || maxTokens > 32768)
    throw Error("Enter an output limit between 256 and 32,768 tokens.");
  if (!thinkingChoices(config).includes(thinking))
    throw Error("Invalid reasoning setting for this connection.");
  return { maxTokens, thinking };
}

export function deepSeekReasoningParameters({
  maxTokens,
  thinking,
}: ImageSettings) {
  return thinking === "disabled"
    ? { max_tokens: maxTokens, thinking: { type: "disabled" } }
    : {
        max_tokens: maxTokens,
        thinking: { type: "enabled" },
        reasoning_effort: thinking === "enabled" ? "high" : thinking,
      };
}

export function imageParameters(config: AIConfig, settings: ImageSettings) {
  const { maxTokens, thinking } = settings;
  switch (imageConnection(config)) {
    case "codex":
      return thinking === "default" ? {} : { model_reasoning_effort: thinking };
    case "gemini":
      return {
        maxOutputTokens: maxTokens,
        ...(thinking === "default"
          ? {}
          : {
              thinkingConfig: thinking.startsWith("budget:")
                ? { thinkingBudget: Number(thinking.slice(7)) }
                : { thinkingLevel: thinking.toUpperCase() },
            }),
      };
    case "deepseek":
      return deepSeekReasoningParameters(settings);
    case "openai":
      return {
        max_completion_tokens: maxTokens,
        ...(thinking === "default" ? {} : { reasoning_effort: thinking }),
      };
    case "openrouter":
      return {
        max_tokens: maxTokens,
        ...(thinking === "default" ? {} : { reasoning: { effort: thinking } }),
      };
  }
}
