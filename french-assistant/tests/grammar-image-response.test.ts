import assert from "node:assert/strict";
import test from "node:test";
import {
  ImageDraftResponseError,
  parseImageDraftResponse,
} from "../src/grammar/image-response";

test("a bare image document is reviewable without inventing titles", () => {
  const document = {
    version: 1,
    blocks: [
      {
        kind: "rule",
        title: "Specific subrule",
        text: "A valid grammar rule.",
      },
    ],
  };
  const parse = (content: unknown) =>
    parseImageDraftResponse(
      {
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(content) },
          },
        ],
        usage: { completion_tokens: 1430 },
      },
      "deepseek",
      5894,
    );
  const draft = parse(document);
  assert.deepEqual(draft.document, document);
  assert.equal(draft.title, "");
  assert.equal(draft.heading, "");
  assert.throws(
    () => parse({ ...document, blocks: [] }),
    /Invalid grammar document at blocks/,
  );
  assert.throws(
    () => parse({ ...document, document: null }),
    /Invalid grammar document at document/,
  );
});

test("image draft diagnostics distinguish output limits, syntax, and schema errors", () => {
  const cases = [
    ["length", '{"private":"private text"', "provider-response"],
    ["stop", '{"private":"private text"', "json-syntax"],
    ["stop", '{"title":[],"private":"private text"}', "draft-validation"],
  ];
  for (const [finish, content, stage] of cases) {
    assert.throws(
      () =>
        parseImageDraftResponse(
          {
            choices: [{ finish_reason: finish, message: { content } }],
            usage: { completion_tokens: 120 },
          },
          "deepseek",
          400,
        ),
      (error) => {
        assert.ok(error instanceof ImageDraftResponseError);
        assert.doesNotMatch(error.diagnostics, /private/);
        const data = JSON.parse(error.diagnostics);
        assert.equal(data.stage, stage);
        assert.equal(data.finishReason, finish);
        assert.equal(data.outputTokens, 120);
        assert.equal(data.responseBytes, 400);
        if (stage === "draft-validation") {
          assert.equal(data.topLevelFields.title, "array");
          assert.equal(data.topLevelFields.document, "missing");
        } else assert.equal(data.topLevelFields, null);
        return true;
      },
    );
  }
});
