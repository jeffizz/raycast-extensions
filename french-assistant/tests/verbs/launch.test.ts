import assert from "node:assert/strict";
import test from "node:test";
import { verbFromContext } from "../../src/verbs/launch";
import { configureLaunch, clipboardReadCount } from "./raycast-mock";
import { lookupInflectedForm } from "../../src/verbs/lexik";

test("verb launch uses explicit input, then selection, then a bounded clipboard fallback", async () => {
  configureLaunch("être", "avoir");
  assert.equal((await verbFromContext("aller")).infinitive, "aller");
  assert.equal((await verbFromContext()).infinitive, "être");
  assert.equal(clipboardReadCount(), 0);
  configureLaunch(undefined, "avoir");
  assert.equal((await verbFromContext()).infinitive, "avoir");
  assert.equal(clipboardReadCount(), 1);
  configureLaunch(
    undefined,
    "a long clipboard passage that should not be accepted for verb lookup",
  );
  assert.deepEqual(await verbFromContext(), { query: "", infinitive: null });
});

test("cancelled reverse searches do not start a query", async () => {
  await assert.rejects(
    lookupInflectedForm("peut", undefined, AbortSignal.abort()),
    { name: "AbortError" },
  );
});
