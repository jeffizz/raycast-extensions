import test from "node:test";
import assert from "node:assert/strict";
import { highlightExample } from "../src/core/example-markdown";

test("example highlights respect word boundaries and escape table content", () => {
  assert.equal(
    highlightExample("Direct | direction, directrice.", "direct"),
    "**Direct** &#124; direction, directrice.",
  );
  assert.equal(
    highlightExample("Une réponse directe.", "direct(e)"),
    "Une réponse **directe**.",
  );
  assert.equal(
    highlightExample("Ils vont s’apprécier.", "apprécier (s')"),
    "Ils vont **s’apprécier**.",
  );
  assert.equal(
    highlightExample("Il faut décider.", "décider (de + inf.)"),
    "Il faut **décider**.",
  );
});
