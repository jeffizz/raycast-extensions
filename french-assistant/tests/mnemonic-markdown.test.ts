import assert from "node:assert/strict";
import test from "node:test";
import { studyMnemonicMarkdown } from "../src/core/mnemonic-markdown";

test("study mnemonics preserve paired emphasis in French and Chinese notes", () => {
  const first =
    "**constater**：由 *con-*（完全）+ *stat-*（站立）。例：*Je constate une erreur.*";
  const second = "与 *état*、*statut* 同源。";
  assert.equal(
    studyMnemonicMarkdown(`- ${first}\r\n\r\n• ${second}`),
    `- ${first}\n- ${second}`,
  );
});

test("study mnemonics keep multiline contrasts under one bullet", () => {
  assert.equal(
    studyMnemonicMarkdown(
      "**poisson** n.m. 鱼\npoison n.m. 毒药\n鱼有两个 s。\n\n另一条线索。",
    ),
    "- **poisson** n.m. 鱼  \n  poison n.m. 毒药  \n  鱼有两个 s。\n- 另一条线索。",
  );
});

test("study mnemonics escape unfinished emphasis and unsupported markup", () => {
  assert.equal(studyMnemonicMarkdown("   \n"), "");
  assert.equal(studyMnemonicMarkdown("« *incomplet"), "- « \\*incomplet");
  assert.equal(
    studyMnemonicMarkdown("**[mot](https://example.test) <img> $5**"),
    "- **&#91;mot&#93;(https://example.test) \\<img\\> &#36;5**",
  );
});
