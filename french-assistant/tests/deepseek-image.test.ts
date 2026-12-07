import assert from "node:assert/strict";
import test from "node:test";
import { deepSeekImagePayload } from "../src/grammar/deepseek-image";

test("DeepSeek Flash receives instruction and inline image in the same user message", () => {
  const payload = deepSeekImagePayload(
    "deepseek-flash",
    "Keep the comparison table.",
    "image/png",
    "AA==",
  );
  assert.deepEqual(payload.messages, [
    {
      role: "user",
      content: [
        {
          type: "text",
          text: "Keep the comparison table.\nReturn only the requested JSON.",
        },
        { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
      ],
    },
  ]);
  assert.equal(payload.model, "deepseek-flash");
  assert.equal(payload.response_format.type, "json_object");
  assert.equal(payload.max_tokens, 8000);
});
