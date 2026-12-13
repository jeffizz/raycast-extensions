import type { Library, Mode } from "./model";
import {
  orderNewCards,
  practiceSourceQuestions,
  type NewCardOrder,
  type Question,
} from "./learning";
export function localDay(date = new Date()) {
  return [date.getFullYear(), date.getMonth(), date.getDate()].join("-");
}
export function dailyUsage(lib: Library, mode: Mode, date = new Date()) {
  const today = localDay(date);
  const first = new Map<string, string>();
  const reviewed = new Set<string>();
  for (const r of lib.reviews) {
    if (r.mode !== mode) continue;
    const id =
      r.wordId + ":" + mode + (mode === "gender" ? ":" + r.senseId : "");
    const day = localDay(new Date(r.at));
    if (!first.has(id) || r.at < first.get(id)!) first.set(id, r.at);
    if (day === today) reviewed.add(id);
  }
  const newToday = new Set(
    [...reviewed].filter((id) => localDay(new Date(first.get(id)!)) === today),
  );
  const reviews = new Set([...reviewed].filter((id) => !newToday.has(id)));
  return { ...emptyDailyUsage(lib, mode), newToday, reviews };
}
export function emptyDailyUsage(lib: Library, mode: Mode) {
  return {
    newToday: new Set<string>(),
    reviews: new Set<string>(),
    newLimit: lib.settings?.practice?.[mode]?.dailyNew ?? 10,
    reviewLimit: lib.settings?.practice?.[mode]?.dailyReview ?? Infinity,
  };
}
export const newCardPlacements = [
  { value: "review-first", title: "After Reviews" },
  { value: "mixed", title: "Mix with Reviews" },
  { value: "new-first", title: "Before Reviews" },
] as const;
export type NewCardPlacement = (typeof newCardPlacements)[number]["value"];
export const defaultNewCardPlacement: NewCardPlacement = "mixed";

export function limitDailyQueue(
  lib: Library,
  mode: Mode,
  queue: Question[],
  date = new Date(),
  precomputedUsage?: ReturnType<typeof dailyUsage>,
  {
    newOrder = "import",
    placement = defaultNewCardPlacement,
    random = Math.random,
    extraPractice = false,
    prioritizeIndividuallyAdded = true,
  }: {
    newOrder?: NewCardOrder;
    placement?: NewCardPlacement;
    random?: () => number;
    extraPractice?: boolean;
    prioritizeIndividuallyAdded?: boolean;
  } = {},
) {
  if (mode === "copy") return queue;
  const usage = precomputedUsage ?? dailyUsage(lib, mode, date);
  const cards = new Set(lib.cards.map((c) => c.id));
  let newLeft = extraPractice
    ? Infinity
    : Math.max(0, usage.newLimit - usage.newToday.size);
  let reviewLeft = extraPractice
    ? Infinity
    : Math.max(0, usage.reviewLimit - usage.reviews.size);
  const newCandidates: Question[] = [];
  const review: Question[] = [];
  // The input from questions() is already in due order.
  for (const q of queue) {
    if (!cards.has(q.id) || usage.newToday.has(q.id)) {
      if (newLeft > 0 || usage.newToday.has(q.id)) newCandidates.push(q);
    } else if (usage.reviews.has(q.id) || reviewLeft-- > 0) {
      review.push(q);
    }
  }
  const orderedNew = orderNewCards(newCandidates, lib, newOrder, random);
  if (prioritizeIndividuallyAdded) {
    // Stable partition: preserve the chosen new-card order within each group.
    orderedNew.sort(
      (a, b) => Number(!!a.word.batchId) - Number(!!b.word.batchId),
    );
  }
  const fresh = orderedNew.filter(
    (q) => usage.newToday.has(q.id) || newLeft-- > 0,
  );
  if (placement === "review-first") return [...review, ...fresh];
  if (placement === "new-first") return [...fresh, ...review];

  const total = review.length + fresh.length;
  const mixed: Question[] = [];
  let newIndex = 0;
  let reviewIndex = 0;
  const midpoint = (total - 1) / 2;
  for (let slot = 1; slot <= total; slot++) {
    const newTarget = Math.floor((slot * fresh.length + midpoint) / total);
    mixed.push(
      newIndex < newTarget ? fresh[newIndex++] : review[reviewIndex++],
    );
  }
  return mixed;
}
export function countReadyDueCards(
  lib: Library,
  mode: Mode,
  usage: ReturnType<typeof dailyUsage>,
  wordIds?: string[],
  extraPractice = false,
) {
  const { candidates } = practiceSourceQuestions(lib, mode, false, wordIds);
  const cardIds = new Set(lib.cards.map(({ id }) => id));
  const due = candidates.filter(({ id }) => cardIds.has(id));
  return limitDailyQueue(lib, mode, due, undefined, usage, { extraPractice })
    .length;
}

export function dailySummary(
  usage: ReturnType<typeof dailyUsage>,
  newCount: number,
  dueCount: number,
  totalCount: number,
  practiceTime: string,
  pendingChoices?: { questions: number; words: number } | "—",
) {
  const reviewLimit = Number.isFinite(usage.reviewLimit)
    ? usage.reviewLimit
    : "Unlimited";
  const labels = ["New", "Review"];
  const values = [
    `${usage.newToday.size} / ${usage.newLimit}`,
    `${usage.reviews.size} / ${reviewLimit}`,
  ];
  if (pendingChoices !== undefined) {
    labels.push("Mul-Choice");
    values.push(
      pendingChoices === "—"
        ? pendingChoices
        : `${pendingChoices.questions} (${pendingChoices.words})`,
    );
  }
  return [
    `| ${labels.join(" | ")} |`,
    `| ${labels.map(() => ":---:").join(" | ")} |`,
    `| ${values.join(" | ")} |`,
    "",
    "| New\\* | Due\\* | Total | Practice Time |",
    "| :---: | :---: | :---: | :---: |",
    `| ${newCount} | ${dueCount} | ${totalCount} | ${practiceTime} |`,
  ].join("\n");
}
