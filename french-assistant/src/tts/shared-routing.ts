import { characterCount } from "./text-safety";

export function forceElevenForParts(parts: readonly string[]) {
  return characterCount(parts.join(" ")) > 175;
}

export function speechCacheIdentity(
  language: "fr" | "en",
  text: string,
  body?: object,
  voice?: string,
  frdicVoice?: string,
) {
  if (!body)
    return language === "fr"
      ? `anonymous-v4:${text}`
      : JSON.stringify({
          provider: "frdic",
          language,
          voice: frdicVoice,
          text,
        });
  // Preserve the existing French per-voice identity.
  return JSON.stringify({
    provider: "elevenlabs",
    ...(language === "en" ? { language } : {}),
    ...(voice ? { voice } : {}),
    body,
    format: "mp3_44100_128",
  });
}
