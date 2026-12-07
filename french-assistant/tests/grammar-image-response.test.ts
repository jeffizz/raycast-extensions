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

test("image drafts normalize nested flat tables without bypassing table validation", () => {
  const table = {
    headers: ["Form", "Example"],
    rows: [
      [
        { fr: "plus" },
        {
          fr: "Il est plus grand.",
          zh: "他更高。",
          note: "plus marks the comparison.",
        },
      ],
    ],
  };
  const parse = (block: object) => {
    const content = JSON.stringify({
      title: "Comparatives",
      document: {
        version: 1,
        blocks: [{ kind: "rule", title: "Forms", children: [block] }],
      },
    });
    return parseImageDraftResponse(
      { choices: [{ finish_reason: "stop", message: { content } }] },
      "deepseek",
      Buffer.byteLength(content),
    );
  };
  assert.deepEqual(
    parse({ kind: "comparison", ...table }).document?.blocks[0].children?.[0],
    { kind: "comparison", table },
  );
  assert.deepEqual(
    parse({ kind: "comparison", table, headers: [], rows: [] }).document
      ?.blocks[0].children?.[0].table,
    table,
  );
  assert.throws(
    () => parse({ kind: "comparison", ...table, rows: [[{ fr: "plus" }]] }),
    /blocks\[0\]\.children\[0\]\.table\.rows\[0\]: expected 2 cells/,
  );
  assert.throws(
    () => parse({ kind: "comparison", ...table, table: null }),
    /table: expected an object/,
  );
});

test("image drafts accept an examples block alias without weakening validation", () => {
  const examples = [
    {
      fr: "Il est plus grand.",
      zh: "他更高。",
      note: "plus marks comparison.",
    },
  ];
  const parse = (block: object) => {
    const content = JSON.stringify({
      title: "Comparatives",
      document: {
        version: 1,
        blocks: [
          {
            kind: "rule",
            title: "Uses",
            children: [
              { kind: "text", text: "Use que to introduce the comparison." },
              block,
            ],
          },
        ],
      },
    });
    return parseImageDraftResponse(
      { choices: [{ finish_reason: "stop", message: { content } }] },
      "deepseek",
      Buffer.byteLength(content),
    );
  };
  assert.deepEqual(
    parse({ kind: "examples", title: "Examples", examples }).document?.blocks[0]
      .children?.[1],
    { kind: "text", title: "Examples", examples },
  );
  assert.throws(
    () => parse({ kind: "examples", examples: [{ fr: "" }] }),
    /children\[1\]\.examples\[0\]\.fr/,
  );
  assert.throws(
    () => parse({ kind: "unknown", examples }),
    /children\[1\]\.kind/,
  );
});

test("full response is preserved separately from redacted diagnostics", () => {
  const raw =
    ' { "choices": [{ "finish_reason": "stop", "message": { "content": "private study text" } }] }\n';
  assert.throws(
    () =>
      parseImageDraftResponse(
        JSON.parse(raw),
        "deepseek",
        Buffer.byteLength(raw),
        raw,
      ),
    (error) => {
      assert.ok(error instanceof ImageDraftResponseError);
      assert.equal(error.rawResponse, raw);
      assert.doesNotMatch(error.diagnostics, /private study text/);
      return true;
    },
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
