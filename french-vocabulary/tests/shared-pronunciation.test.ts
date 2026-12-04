import assert from "node:assert/strict";
import test from "node:test";
import { speechRequest } from "../src/core/frdic";
import { translateNouns } from "../src/basics/nouns/deepl";
import { validateClipboardText } from "../src/pronunciation/clipboard-input";
import {
  forceElevenForParts,
  speechCacheIdentity,
} from "../src/tts/shared-routing";

test("routing counts the whole utterance and clipboard checks remain strict", () => {
  assert.equal(forceElevenForParts(["é".repeat(175)]), false);
  assert.equal(forceElevenForParts(["é".repeat(175), "a"]), true);
  assert.equal(forceElevenForParts(["é".repeat(176)]), true);
  assert.equal(validateClipboardText("é".repeat(250)).length, 250);
  assert.throws(() => validateClipboardText("é".repeat(251)), /250/);
  assert.throws(
    () => validateClipboardText("Send to person@example.com"),
    /private data/,
  );
});

test("shared identities preserve French hits and isolate languages, providers and voice modes", () => {
  const body = { text: "phrase", model_id: "model" };
  assert.equal(speechCacheIdentity("fr", "phrase"), "anonymous-v4:phrase");
  assert.equal(
    speechCacheIdentity("fr", "phrase", body, "a"),
    JSON.stringify({
      provider: "elevenlabs",
      voice: "a",
      body,
      format: "mp3_44100_128",
    }),
  );
  assert.notEqual(
    speechCacheIdentity("fr", "phrase", body),
    speechCacheIdentity("en", "phrase", body),
  );
  assert.notEqual(
    speechCacheIdentity("fr", "phrase", body, "a"),
    speechCacheIdentity("fr", "phrase", body),
  );
  assert.notEqual(
    speechCacheIdentity("en", "phrase", undefined, undefined, "a"),
    speechCacheIdentity("en", "phrase", undefined, undefined, "b"),
  );
  const { url } = speechRequest("a word", "en", "en_us_male");
  assert.equal(url.searchParams.get("langid"), "en");
  assert.equal(url.searchParams.get("voicename"), "en_us_male");
});

test("shared DeepL transport sends the selected language to the configured plan", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.deepl.com/v2/translate");
    assert.equal(init.redirect, "error");
    assert.deepEqual(JSON.parse(String(init.body)), {
      text: ["a word"],
      source_lang: "EN",
      target_lang: "ZH",
    });
    return Response.json({ translations: [{ text: "一个词" }] });
  });
  assert.deepEqual(
    await translateNouns(["a word"], "fixture", "pro", undefined, "en"),
    ["一个词"],
  );
});
