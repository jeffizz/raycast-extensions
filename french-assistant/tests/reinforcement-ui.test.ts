import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const component = readFileSync(
  new URL("../src/components/reinforcement-question.tsx", import.meta.url),
  "utf8",
);
const practice = readFileSync(
  new URL("../src/practice.tsx", import.meta.url),
  "utf8",
);

test("reinforcement always renders a full-width list with neutral initial focus", () => {
  assert.ok(!component.includes("<Detail"));
  assert.ok(component.includes("isShowingDetail={false}"));
  assert.ok(component.includes("useState<string>()"));
  assert.ok(component.includes('setSelected("question")'));
  assert.ok(component.includes('if (id !== "question") return'));
  assert.ok(component.includes("(rowsReady ? choices : [])"));
  assert.ok(
    component.indexOf('"Submit Selected Answer"') <
      component.indexOf('title="Choose an Answer"'),
  );
  assert.ok(!component.includes("onAction={() => select(c)} />"));
});
test("multiple-choice hints are opt-in and show the translation only after answering", () => {
  assert.ok(
    component.includes("const [showExample, setShowExample] = useState(false)"),
  );
  assert.match(
    component,
    /title="Show Example Hint"\s+shortcut=\{\{ modifiers: \["cmd"\], key: "h" \}\}\s+onAction=\{\(\) => setShowExample\(true\)\}/,
  );
  assert.match(
    component,
    /if \(showExample && !picked\) setSelected\("example"\);\s*\}, \[showExample, picked\]\);/,
  );
  const hintStart = component.indexOf(
    "{rowsReady && showExample && example && (",
  );
  const optionStart = component.indexOf(
    "{(rowsReady ? choices : []).map((c, i) => (\n        <List.Item",
  );
  assert.ok(
    hintStart > component.indexOf('id="question"') && hintStart < optionStart,
  );
  const hint = component.slice(hintStart, optionStart);
  assert.ok(hint.includes('id="example"'));
  assert.ok(hint.includes("title={example.french}"));
  assert.ok(hint.includes("actions={actions(false, true)}"));
  assert.ok(
    hint.includes("subtitle={picked ? example.translation : undefined}"),
  );
});

test("choice rows share safe actions and explicitly identify outcome and correct answer", () => {
  assert.ok(component.includes("actions={actions()}"));
  assert.ok(component.includes('"Correct · Not Graded"'));
  assert.ok(component.includes('"Incorrect · Not Graded"'));
  assert.ok(component.includes('text: "Correct Answer"'));
  assert.ok(component.includes('text: "Your Answer"'));
});
test("the question row speaks before answering and continues after answering", () => {
  const question = component.slice(
    component.indexOf('id="question"'),
    component.indexOf(
      "{(rowsReady ? choices : []).map((c, i) => (\n        <List.Item",
    ),
  );
  assert.ok(question.includes("actions={actions(true)}"));
  const panel = component.slice(
    component.indexOf("const actions ="),
    component.indexOf('title="End Session"'),
  );
  assert.match(
    panel,
    /\{picked && <Action title="Continue" onAction=\{onContinue\} \/>\}/,
  );
  assert.match(panel, /\{questionRow && \(\s*<Action\s+title="Speak Word"/);
  assert.ok(
    panel.indexOf('title="Continue"') < panel.indexOf('title="Speak Word"'),
  );
  assert.match(
    practice,
    /onSpeak=\{\(\) => \{\s+practiceTime\.record\(\);\s+return speakWord\(challenge\.word\);\s+\}\}/,
  );
});

test("reinforcement continuation restores pending question and rejects old list events", () => {
  assert.ok(practice.includes("setReturnToQuestionPending(!!queue[index])"));
  assert.ok(practice.includes("setSelected(queue[window.start]?.id)"));
  assert.ok(practice.includes("onAction={returnToCurrentQuestion}"));
  assert.ok(
    practice.includes("renderedSelectionEpoch !== selectionEpoch.current"),
  );
  assert.ok(!practice.includes("onToggleLayout="));
  assert.ok(!practice.includes("restoreQuestionFocus"));
  const navigation = practice.slice(
    practice.indexOf("const returnToCurrentQuestion ="),
    practice.indexOf("const actions ="),
  );
  assert.ok(navigation.includes("setSelected(q.id)"));
  assert.ok(navigation.includes("setReturnToQuestionPending(false)"));
  assert.ok(!navigation.includes("submit("));
  assert.ok(!navigation.includes("setRevealed("));
  assert.ok(
    component.includes(
      "selectedChoice ? select(selectedChoice) : instructions()",
    ),
  );
  const selectionHandler = component.slice(
    component.indexOf("onSelectionChange="),
    component.indexOf("searchBarPlaceholder="),
  );
  assert.ok(!selectionHandler.includes("select("));
  assert.ok(!selectionHandler.includes("onAnswer("));
});
