import { join } from "node:path";

export function grammarImagePath(directory: string, file: string) {
  if (!/^[a-f0-9-]{36}\.(png|jpg|webp)$/.test(file)) return;
  return join(directory, file);
}

export function grammarQuickLook(
  directory: string,
  rowId: string,
  entry?: { id: string; image: string; title: string },
) {
  if (!entry || entry.id !== rowId) return;
  const path = grammarImagePath(directory, entry.image);
  return path ? { path, name: entry.title } : undefined;
}
