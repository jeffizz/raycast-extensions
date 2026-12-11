import { localDay } from "./daily-limits";

export type PracticeTime = {
  todayMs: number;
  totalMs: number;
};

export class PracticeClock {
  private lastActivity: number | undefined;
  private days = new Map<string, number>();

  constructor(start = Date.now()) {
    this.lastActivity = start;
  }

  record(at = Date.now()) {
    let start = this.lastActivity;
    this.lastActivity = at;
    if (start === undefined || at <= start || at - start > 120_000) return;
    while (start < at) {
      const date = new Date(start);
      const day = localDay(date);
      date.setHours(24, 0, 0, 0);
      const end = Math.min(at, date.getTime());
      this.days.set(day, (this.days.get(day) ?? 0) + end - start);
      start = end;
    }
  }

  pause(at = Date.now()) {
    this.record(at);
    this.lastActivity = undefined;
  }

  take() {
    const days = this.days;
    this.days = new Map();
    return days;
  }

  restore(days: ReadonlyMap<string, number>) {
    for (const [day, ms] of days) {
      this.days.set(day, (this.days.get(day) ?? 0) + ms);
    }
  }
}

export function formatPracticeTime(ms: number) {
  const seconds = Math.floor(ms / 1000);
  if (seconds >= 3600) {
    const minutes = Math.floor(seconds / 60) % 60;
    return `${Math.floor(seconds / 3600)}h${minutes ? `${minutes}m` : ""}`;
  }
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m`;
  return `${seconds}s`;
}
