import test from "node:test";
import assert from "node:assert/strict";
import {
  usageDays,
  usageMarkdown,
  usageReport,
} from "../src/ai/usage-markdown";

test("usage tables show model rows, provider totals and escaped labels", () => {
  const markdown = usageMarkdown({
    deepseek: {
      "model|one": { input: 1000, output: 20, calls: 2, unknown: 1 },
      second: { input: 5, output: 7, calls: 1, unknown: 0 },
    },
  });
  assert.ok(markdown.includes("| Provider Total | 1,005 | 27 | 3 | 1 |"));
  assert.ok(markdown.includes("| model&#124;one | 1,000 | 20 | 2 | 1 |"));
  assert.ok(markdown.includes("Local cache hits are excluded"));
});
test("usage tables handle an empty ledger", () => {
  assert.ok(usageMarkdown({}).includes("No usage recorded."));
});

test("usage report pools channels without double counting category shares", () => {
  const started = new Date(2026, 10, 30, 23, 30);
  const report = usageReport(
    {
      startedAt: started.toISOString(),
      rows: [
        {
          category: "basic",
          provider: "api",
          model: "shared",
          calls: 2,
          input: 80,
          output: 10,
          unknown: 0,
        },
        {
          category: "analysis",
          provider: "api",
          model: "shared",
          calls: 1,
          input: 20,
          output: 30,
          unknown: 0,
        },
        {
          category: "word-chat",
          provider: "codex-cli",
          model: "default",
          calls: 1,
          input: 0,
          output: 0,
          unknown: 1,
        },
      ],
    },
    new Date(2026, 11, 1, 0, 30),
  );
  assert.match(report, /\*\*2 days\*\*/);
  assert.ok(
    report.includes("| Overall | 4 | 100% | 100 | 100% | 40 | 100% | 1 |"),
  );
  assert.ok(
    report.includes("| Analysis | 1 | 25% | 20 | 20% | 30 | 75% | 0 |"),
  );
  assert.ok(report.includes("| shared | 100 | 40 | 3 | 0 |"));
  assert.ok(report.indexOf("| Category |") < report.indexOf("## Overall"));
  const blank = usageReport(
    { startedAt: started.toISOString(), rows: [] },
    started,
  );
  assert.ok(blank.includes("| Overall | 0 | — | 0 | — | 0 | — | 0 |"));
  assert.equal(usageDays(started, started), 1);
});
