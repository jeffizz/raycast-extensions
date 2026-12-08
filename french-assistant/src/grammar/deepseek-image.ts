import { deepSeekReasoningParameters } from "./image-settings";

export function deepSeekImagePayload(
  model: string,
  instruction: string,
  mime: "image/jpeg" | "image/png",
  base64: string,
  settings = { maxTokens: 8000, thinking: "disabled" },
) {
  return {
    model,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: instruction + "\nReturn only the requested JSON.",
          },
          {
            type: "image_url",
            image_url: { url: `data:${mime};base64,${base64}` },
          },
        ],
      },
    ],
    response_format: { type: "json_object" },
    ...deepSeekReasoningParameters(settings),
  };
}
