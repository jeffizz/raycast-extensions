const TITLE_LIMIT = 28;

export function translationToastContent(translated: string): {
  title: string;
  message?: string;
} {
  const characters = Array.from(translated);
  return characters.length <= TITLE_LIMIT
    ? { title: translated }
    : {
        title: characters.slice(0, TITLE_LIMIT).join(""),
        message: characters.slice(TITLE_LIMIT).join(""),
      };
}

export function translationToastDuration(raw?: string): number | undefined {
  if (!raw?.trim()) return undefined;
  const seconds = Number(raw);
  return Number.isInteger(seconds) && seconds >= 3 && seconds <= 30
    ? seconds
    : undefined;
}
