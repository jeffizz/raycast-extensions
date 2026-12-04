import assert from "node:assert/strict";
import test from "node:test";
import {
  translationToastContent,
  translationToastDuration,
} from "../src/pronunciation/translation-toast";

test("translation toast uses the translation itself as its headline", () => {
  assert.deepEqual(translationToastContent("再也不用花大价钱找婚介所了！"), {
    title: "再也不用花大价钱找婚介所了！",
  });
  const title = "词".repeat(27) + "🌟";
  assert.deepEqual(translationToastContent(title), { title });
  assert.deepEqual(translationToastContent(title + "剩余译文"), {
    title,
    message: "剩余译文",
  });
});

test("translation toast optionally stays visible for 3–30 seconds", () => {
  assert.equal(translationToastDuration("3"), 3);
  assert.equal(translationToastDuration("30"), 30);
  for (const invalid of [undefined, " ", "2", "31", "3.5", "invalid"])
    assert.equal(translationToastDuration(invalid), undefined);
});
