import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localDay } from "../src/core/daily-limits";
import { formatPracticeTime, PracticeClock } from "../src/core/practice-time";
import { sqlite, Store } from "../src/core/sqlite";

test("practice time skips inactivity and splits active time at local midnight", () => {
  const before = new Date(2026, 11, 9, 23, 59, 50);
  const after = new Date(2026, 11, 10, 0, 0, 20);
  const clock = new PracticeClock(before.getTime());
  clock.record(after.getTime());
  clock.record(after.getTime() + 180_000);
  clock.record(after.getTime() + 190_000);
  clock.pause(after.getTime() + 200_000);
  clock.record(after.getTime() + 210_000);
  clock.record(after.getTime() + 211_000);

  const elapsed = clock.take();
  assert.deepEqual(
    [...elapsed],
    [
      [localDay(before), 10_000],
      [localDay(after), 41_000],
    ],
  );
  assert.equal(clock.take().size, 0);
  clock.restore(elapsed);
  assert.deepEqual(clock.take(), elapsed);
});

test("practice time uses whole seconds, minutes, or hours at the unit boundaries", () => {
  assert.equal(formatPracticeTime(0), "0s");
  assert.equal(formatPracticeTime(59_999), "59s");
  assert.equal(formatPracticeTime(60_000), "1m");
  assert.equal(formatPracticeTime(900_000), "15m");
  assert.equal(formatPracticeTime(3_599_999), "59m");
  assert.equal(formatPracticeTime(3_600_000), "1h");
  assert.equal(formatPracticeTime((12 * 60 + 36) * 60_000), "12h36m");
  assert.equal(formatPracticeTime(69 * 3_600_000), "69h");
});

test("daily and total practice time are durable per mode and local to the device", async () => {
  const root = await mkdtemp(join(tmpdir(), "fv-practice-time-"));
  try {
    const store = new Store(root);
    const yesterday = new Date(2026, 11, 9, 12);
    const today = new Date(2026, 11, 10, 12);
    await store.addPracticeTime(
      "meaning",
      new Map([
        [localDay(yesterday), 1000],
        [localDay(today), 2000],
      ]),
    );
    await Promise.all([
      store.addPracticeTime("meaning", new Map([[localDay(today), 3000]])),
      store.addPracticeTime("meaning", new Map([[localDay(today), 1000]])),
      store.addPracticeTime("copy", new Map([[localDay(today), 4000]])),
      store.addPracticeTime("gender", new Map([[localDay(yesterday), 5000]])),
    ]);
    assert.deepEqual(await new Store(root).practiceTimeTotals(today), {
      meaning: { todayMs: 6000, totalMs: 7000 },
      copy: { todayMs: 4000, totalMs: 4000 },
      gender: { todayMs: 0, totalMs: 5000 },
    });
    const backup = join(root, "snapshot.sqlite");
    await store.exportSQLite(backup);
    assert.equal(
      await sqlite(
        backup,
        "SELECT name FROM sqlite_master WHERE name='practice_time';",
        true,
        "list",
      ),
      "",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
