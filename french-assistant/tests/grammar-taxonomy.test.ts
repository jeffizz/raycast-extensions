import { test } from "node:test";
import assert from "node:assert/strict";
import { planRows, type Catalog } from "../src/grammar/taxonomy-plan";
const catalog: Catalog = {
  categories: [
    ["c0", null, "代词"],
    ["c1", null, "其他"],
  ],
  entries: [
    [0, "en", "", ["c1"], true],
    [1, "y", "", [], undefined],
  ],
};
const plan = {
  categories: [{ id: "n1", name: "副代词", parent: "c0" }],
  assignments: [{ entry: 0, targets: ["n1"], reason: "代替 de 补语" }],
  review: [{ entry: 1, reason: "需核对" }],
};
test("read-only hierarchy distinguishes additions, moves and unassigned reviews", () => {
  const rows = planRows(catalog, JSON.stringify(plan));
  assert.equal(rows[1].path, "代词 / 副代词");
  assert.match(rows[1].detail, /Suggested additions/);
  assert.match(rows[2].detail, /Suggested removals/);
  assert.deepEqual(
    rows.slice(3).map((x) => x.kind),
    ["assignment", "review", "unassigned"],
  );
  const focus = { ...catalog, focus: { title: "en" } };
  const scoped = planRows(
    focus,
    JSON.stringify({
      ...plan,
      assignments: [{ ...plan.assignments[0], entry: "focus" }],
      review: [],
    }),
  );
  assert.equal(scoped.length, 1);
  assert.match(scoped[0].detail, /代词 \/ 副代词 \(\+ New\)/);
  assert.throws(() => planRows(focus, JSON.stringify(plan)));
});
test("invalid paths, assignments, duplicates and cycles are rejected", () => {
  for (const patch of [
    { categories: [{ id: "n1", name: "代词", parent: null }] },
    { categories: [{ id: "n1", name: "x", parent: "n1" }] },
    { categories: [{ id: "n1", name: "x", parent: "c99" }] },
    { review: [{ entry: 0, reason: "x" }] },
    { review: [{ entry: 100, reason: "x" }] },
    { assignments: [{ entry: 0, targets: ["missing"], reason: "x" }] },
    { assignments: [{ entry: 0, targets: ["c0", "c0"], reason: "x" }] },
  ])
    assert.throws(() =>
      planRows(catalog, JSON.stringify({ ...plan, ...patch })),
    );
});
