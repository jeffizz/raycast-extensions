import { LocalStorage } from "@raycast/api";
import {
  expected,
  firstSlot,
  pageOf,
  slotId,
  slotsForVerb,
  type Layout,
  type Slot,
} from "./practice-mine-model";

const key = "verb-tools-practice-progress-v1";
export type Progress = {
  cursor: Slot;
  layout: Layout;
  answers: Record<string, string>;
  checked: Record<string, string>;
  showAll: boolean;
};

// Keep only the latest pending snapshot while a storage write is in flight.
let pending: Progress | undefined;
let writing: Promise<void> | undefined;
export function saveProgress(progress: Progress) {
  pending = progress;
  if (!writing) writing = flush();
  return writing;
}

async function flush() {
  try {
    while (pending) {
      const snapshot = pending;
      pending = undefined;
      await LocalStorage.setItem(key, JSON.stringify(snapshot));
    }
  } finally {
    writing = undefined;
  }
}

export async function loadProgress(verbs: string[]): Promise<Progress> {
  await writing;
  const raw = await LocalStorage.getItem<string>(key);
  const saved: Partial<Progress> = raw ? JSON.parse(raw) : {};
  const layout =
    saved.layout ??
    (await LocalStorage.getItem<string>("verb-tools-practice-mine-layout"));
  const currentLayout = layout === "persons" ? "persons" : "tenses";
  const mode = saved.cursor?.mode ?? 0;
  const answers: Progress["answers"] = {};
  const checked: Progress["checked"] = {};
  const members = new Set(verbs);
  for (const [id, value] of Object.entries(saved.answers ?? {})) {
    if (typeof value !== "string" || !value || !members.has(JSON.parse(id)[0]))
      continue;
    answers[id] = value;
    if (saved.checked?.[id] === value) checked[id] = value;
  }
  let cursor = saved.cursor;
  if (!cursor || !members.has(cursor.verb)) {
    cursor = firstSlot(pageOf(verbs, 0, currentLayout), mode);
    for (const verb of verbs) {
      const blank = slotsForVerb(verb, mode).find(
        (slot) => expected(slot) && !answers[slotId(slot)]?.trim(),
      );
      if (blank) {
        cursor = blank;
        break;
      }
    }
  }
  return {
    cursor,
    layout: currentLayout,
    answers,
    checked,
    showAll: saved.showAll === true,
  };
}
