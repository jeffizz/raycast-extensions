import {
  Action,
  ActionPanel,
  environment,
  Grid,
  Icon,
  showToast,
  Toast,
} from "@raycast/api";
import { useLocalStorage, usePromise } from "@raycast/utils";
import { useEffect, useRef, useState, type JSX } from "react";
import { loadProgress, saveProgress, type Progress } from "./practice-progress";
import {
  cellImage,
  paletteNames,
  labelOptions,
  cellPositions,
  repeatLabels,
  type FirstOnly,
  defaultPositions,
  moveLabel,
  type LabelPositions,
  cardPalettes,
  type CardPalette,
  type CellStyle,
} from "./cell-image";
import { book, hAspire } from "./data";
import { EditMine } from "./edit-mine";
import { incrementPractices, loadMine } from "./mine";
import { gradeAnswer, ROWS, showForms, speechLines, TENSES } from "./model";
import { playSpeech } from "./speech";
import {
  expected,
  clearEntries,
  quickCursor,
  firstSlot,
  gridRows,
  pageForVerb,
  pageOf,
  pageSize,
  slotId,
  slotsForVerb,
  type Layout,
  type Mode,
  type Slot,
} from "./practice-mine-model";

async function loadSession() {
  const verbs = await loadMine();
  return verbs.length ? { verbs, initial: await loadProgress(verbs) } : null;
}

export default function PracticeMineCommand() {
  const { data, error, revalidate: reload } = usePromise(loadSession);
  if (error) {
    return (
      <Grid>
        <Grid.EmptyView
          title="Could Not Load My Verbs"
          actions={
            <ActionPanel>
              <Action title="Retry" onAction={reload} />
            </ActionPanel>
          }
        />
      </Grid>
    );
  }
  if (data === undefined) return <Grid isLoading />;
  if (!data) return <EditMine setup onSaved={reload} />;
  return <MinePractice {...data} />;
}

export function QuickPracticeAction({
  verb,
  matches = [],
}: {
  verb: string;
  matches?: readonly { tense: number; person: number }[];
}) {
  return (
    <Action.Push
      title={`Practice ${verb}`}
      icon={Icon.Play}
      target={
        <MinePractice
          quick
          verbs={[verb]}
          initial={{
            cursor: quickCursor(verb, matches),
            layout: "persons",
            answers: {},
            checked: {},
            showAll: false,
          }}
        />
      }
    />
  );
}

function MinePractice({
  verbs,
  initial,
  quick = false,
}: {
  verbs: string[];
  initial: Progress;
  quick?: boolean;
}) {
  const { value, setValue: setPalette } = useLocalStorage<CardPalette>(
    "verb-practice-palette-v1",
    "Classic",
  );
  const scheme = value && paletteNames.includes(value) ? value : "Classic";
  const { value: savedPositions, setValue: setPositions } =
    useLocalStorage<LabelPositions>(
      "verb-practice-label-positions-v1",
      defaultPositions,
    );
  const positions =
    savedPositions &&
    labelOptions.includes(savedPositions.verb) &&
    labelOptions.includes(savedPositions.prompt) &&
    (savedPositions.verb === "Hidden" ||
      savedPositions.verb !== savedPositions.prompt)
      ? savedPositions
      : defaultPositions;
  const { value: savedFirstOnly, setValue: setFirstOnly } =
    useLocalStorage<FirstOnly>("verb-practice-first-only-v1", repeatLabels);
  const firstOnly = savedFirstOnly ?? repeatLabels;
  const [layout, setLayout] = useState<Layout>(initial.layout);
  const [page, setPage] = useState(() =>
    pageForVerb(verbs, initial.cursor.verb, initial.layout),
  );
  const [answers, setAnswers] = useState(initial.answers);
  const [checked, setChecked] = useState(initial.checked);
  const [showAll, setShowAll] = useState(initial.showAll);
  const [cursor, setCursor] = useState(initial.cursor);
  const [searchText, setSearchText] = useState(
    () => initial.answers[slotId(initial.cursor)] ?? "",
  );
  const answersRef = useRef(answers);
  const cursorRef = useRef(cursor);
  const echo = useRef<string | null>(null);
  const lock = useRef(true);
  const lockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pageCount = Math.ceil(verbs.length / pageSize(layout));
  const pageVerbs = pageOf(verbs, page, layout);
  const mode = cursor.mode;
  const pageSlots = pageVerbs.flatMap((verb) => slotsForVerb(verb, mode));
  const rowCount = mode === "parts" ? 2 : ROWS.length;
  const modeName = mode === "parts" ? "Participles" : TENSES[mode].zh;

  useEffect(() => {
    brieflyLockSelection();
    return () => {
      if (lockTimer.current) clearTimeout(lockTimer.current);
    };
  }, []);

  useEffect(() => {
    if (quick) return;
    void saveProgress({ cursor, layout, answers, checked, showAll }).catch(() =>
      showToast({
        style: Toast.Style.Failure,
        title: "Could Not Save Practice Progress",
      }),
    );
  }, [quick, cursor, layout, answers, checked, showAll]);

  function toggleLayout() {
    const next = layout === "tenses" ? "persons" : "tenses";
    // Keep the selected verb and its input visible after changing page size.
    setPage(pageForVerb(verbs, cursorRef.current.verb, next));
    brieflyLockSelection();
    setLayout(next);
  }

  function brieflyLockSelection() {
    lock.current = true;
    if (lockTimer.current) clearTimeout(lockTimer.current);
    lockTimer.current = setTimeout(() => {
      lock.current = false;
    }, 120);
  }

  function select(slot: Slot) {
    const value = answersRef.current[slotId(slot)] ?? "";
    cursorRef.current = slot;
    echo.current = value;
    brieflyLockSelection();
    setCursor(slot);
    setSearchText(value);
  }

  function onSelectionChange(id: string | null) {
    if (!id || lock.current) return;
    // Only accept IDs belonging to the currently displayed page and mode.
    const slot = pageSlots.find((item) => slotId(item) === id);
    if (slot && id !== slotId(cursorRef.current)) select(slot);
  }

  function onSearch(value: string) {
    if (echo.current !== null && value === echo.current) {
      echo.current = null;
      return;
    }
    echo.current = null;
    const slot = cursorRef.current;
    if (!expected(slot)) return;
    brieflyLockSelection();
    const id = slotId(slot);
    const next = { ...answersRef.current };
    if (value) next[id] = value;
    else delete next[id];
    answersRef.current = next;
    setAnswers(next);
    setSearchText(value);
    setChecked((current) => {
      if (!(id in current)) return current;
      const updated = { ...current };
      delete updated[id];
      return updated;
    });
  }

  function changeMode(next: Mode) {
    select(firstSlot(pageVerbs, next));
  }

  function changePage(next: number) {
    if (next < 0 || next >= pageCount) return;
    setPage(next);
    select(firstSlot(pageOf(verbs, next, layout), mode));
  }

  function moveNext() {
    // Walk each verb's persons in order, skipping unavailable conjugations.
    const slots = pageSlots.filter((slot) => expected(slot));
    if (!slots.length) return;
    const index = slots.findIndex(
      (slot) => slotId(slot) === slotId(cursorRef.current),
    );
    select(slots[(index + 1) % slots.length]);
  }

  async function check() {
    const filled = pageSlots.filter(
      (slot) =>
        expected(slot) && (answersRef.current[slotId(slot)] ?? "").trim(),
    );
    if (!filled.length) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Fill In an Answer Before Checking",
        message: "Empty cells do not count.",
      });
      return;
    }
    let ok = 0;
    let bad = 0;
    const newChecked = { ...checked };
    for (const slot of filled) {
      const id = slotId(slot);
      const answer = answersRef.current[id];
      newChecked[id] = answer;
      if (gradeAnswer(expected(slot), answer) === "ok") ok++;
      else bad++;
    }
    setChecked(newChecked);
    try {
      await incrementPractices(filled.map((slot) => slot.verb));
      await showToast({
        style: bad ? Toast.Style.Failure : Toast.Style.Success,
        title: `Filled: ${filled.length}, correct: ${ok}, incorrect: ${bad}`,
        message: bad
          ? "Correct spellings are shown in green."
          : "All filled cells are correct.",
      });
    } catch {
      await showToast({
        style: Toast.Style.Failure,
        title: `Checked: correct: ${ok}, incorrect: ${bad}`,
        message: "Could Not Save Practice Counts",
      });
    }
  }

  function clearPage(allPages = false) {
    const scope = allPages ? mode : pageSlots;
    answersRef.current = clearEntries(answersRef.current, scope);
    setAnswers(answersRef.current);
    setChecked((current) => clearEntries(current, scope));
    setShowAll(false);
    select(cursorRef.current);
  }

  function speakCurrent() {
    const verb = cursorRef.current.verb;
    const line = speechLines(verb, book.verbs[verb], hAspire.has(verb)).find(
      (item) => item.id === (mode === "parts" ? "part" : `t${mode}`),
    );
    if (!line) {
      void showToast({
        style: Toast.Style.Failure,
        title: `${verb}: no ${modeName} audio text`,
      });
      return;
    }
    void playSpeech(line.speech, `${verb} · ${modeName}`);
  }

  function actions(): JSX.Element {
    return (
      <ActionPanel>
        <Action title="Next Cell" icon={Icon.ArrowDown} onAction={moveNext} />
        <Action
          title="Check Current Page"
          icon={Icon.Check}
          shortcut={{ modifiers: ["cmd"], key: "return" }}
          onAction={check}
        />
        <Action
          title={`Speak ${cursor.verb} · ${modeName}`}
          icon={Icon.Speaker}
          // Preserve the existing Speak shortcut rather than assigning Duplicate.
          // eslint-disable-next-line @raycast/prefer-common-shortcut
          shortcut={{ modifiers: ["cmd", "shift"], key: "s" }}
          onAction={speakCurrent}
        />
        <Action
          title={showAll ? "Hide All Answers" : "Show All Answers"}
          icon={showAll ? Icon.EyeDisabled : Icon.Eye}
          shortcut={{ modifiers: ["cmd", "shift"], key: "h" }}
          onAction={() => setShowAll((current) => !current)}
        />
        {!quick && (
          <Action
            title={
              layout === "tenses" ? "Use Person Columns" : "Use Verb Columns"
            }
            icon={Icon.AppWindowGrid2x2}
            onAction={toggleLayout}
          />
        )}
        <Action
          title="Clear Current Page"
          icon={Icon.Trash}
          shortcut={{ modifiers: ["cmd", "shift"], key: "delete" }}
          onAction={() => clearPage()}
        />
        {!quick && (
          <Action
            title={`Clear All Pages · ${modeName}`}
            icon={Icon.Trash}
            style={Action.Style.Destructive}
            onAction={() => clearPage(true)}
          />
        )}
        {page > 0 && (
          <Action
            title="Previous Page"
            icon={Icon.ArrowLeft}
            shortcut={{ modifiers: ["cmd", "shift"], key: "[" }}
            onAction={() => changePage(page - 1)}
          />
        )}
        {page + 1 < pageCount && (
          <Action
            title="Next Page"
            icon={Icon.ArrowRight}
            shortcut={{ modifiers: ["cmd", "shift"], key: "]" }}
            onAction={() => changePage(page + 1)}
          />
        )}
        <ActionPanel.Submenu
          title="Label Positions"
          icon={Icon.AppWindowGrid2x2}
        >
          {(["verb", "prompt"] as const).map((label) => (
            <ActionPanel.Section
              key={label}
              title={
                label === "verb"
                  ? "Verb"
                  : mode === "parts"
                    ? "Participle"
                    : "Person"
              }
            >
              {positions[label] !== "Hidden" && (
                <Action
                  title={
                    (layout === "tenses") === (label === "verb")
                      ? "First Row Only"
                      : "First Column Only"
                  }
                  icon={firstOnly[label] ? Icon.CheckCircle : Icon.Circle}
                  onAction={() =>
                    setFirstOnly({ ...firstOnly, [label]: !firstOnly[label] })
                  }
                />
              )}
              {labelOptions.map((corner) => (
                <Action
                  key={corner}
                  title={corner}
                  icon={positions[label] === corner ? Icon.Check : undefined}
                  onAction={() =>
                    setPositions(moveLabel(positions, label, corner))
                  }
                />
              ))}
            </ActionPanel.Section>
          ))}
          <ActionPanel.Section>
            <Action
              title="Reset Label Positions"
              onAction={async () => {
                await Promise.all([
                  setPositions(defaultPositions),
                  setFirstOnly(repeatLabels),
                ]);
              }}
            />
          </ActionPanel.Section>
        </ActionPanel.Submenu>
        <ActionPanel.Submenu title="Card Colors" icon={Icon.Swatch}>
          {paletteNames.map((name) => {
            const accent =
              cardPalettes[name][environment.appearance].selected.ink;
            const tintColor =
              "#" +
              accent
                .map((channel) => channel.toString(16).padStart(2, "0"))
                .join("");
            return (
              <Action
                key={name}
                title={name}
                icon={{
                  source: name === scheme ? Icon.Check : Icon.Circle,
                  tintColor,
                }}
                onAction={() => setPalette(name)}
              />
            );
          })}
        </ActionPanel.Submenu>
        <ActionPanel.Section title="Choose Practice Mode">
          <Action
            title="Participles"
            shortcut={{ modifiers: ["cmd"], key: "0" }}
            onAction={() => changeMode("parts")}
          />
          {TENSES.map((tense, index) => (
            <Action
              key={tense.fr}
              title={tense.zh}
              shortcut={{
                modifiers: ["cmd"],
                key: String(index + 1) as "1" | "2" | "3" | "4" | "5" | "6",
              }}
              onAction={() => changeMode(index as Mode)}
            />
          ))}
        </ActionPanel.Section>
      </ActionPanel>
    );
  }

  function renderItem(slot: Slot) {
    const id = slotId(slot);
    const forms = expected(slot);
    const raw = (answers[id] ?? "").replace(/\s+/g, " ").trim();
    const grade =
      checked[id] === answers[id] ? gradeAnswer(forms, raw) : "empty";
    const prompt =
      mode === "parts"
        ? slot.row === 0
          ? "Past"
          : "Present"
        : ROWS[slot.row].label;
    let main = raw;
    let correct: string | undefined;
    let style: CellStyle = "plain";
    if (!forms) {
      main = "";
      style = "na";
    } else if (showAll) {
      main = showForms(forms);
      style = id === slotId(cursor) ? "selected" : "revealed";
    } else if (grade === "bad") {
      correct = showForms(forms);
      style = "bad";
    } else if (grade === "ok") {
      style = "ok";
    } else if (id === slotId(cursor)) {
      style = "selected";
    }
    return (
      <Grid.Item
        key={id}
        id={id}
        content={cellImage({
          verb: slot.verb,
          prompt,
          main,
          style,
          correct,
          theme: environment.appearance,
          scheme,
          positions: cellPositions(positions, firstOnly, slot, pageVerbs[0]),
        })}
        actions={actions()}
      />
    );
  }

  const rows = gridRows(pageVerbs, mode, layout);
  const columns = layout === "tenses" ? pageVerbs.length : rowCount;
  const cursorLabel =
    mode === "parts"
      ? cursor.row === 0
        ? "Past Participle"
        : "Present Participle"
      : ROWS[cursor.row].label;

  return (
    <Grid
      navigationTitle={
        quick
          ? `${cursor.verb} · ${modeName}`
          : `Conjugation Practice · ${modeName} · ${page + 1}/${pageCount}`
      }
      columns={columns}
      aspectRatio="16/9"
      inset={Grid.Inset.Zero}
      fit={Grid.Fit.Fill}
      filtering={false}
      searchText={searchText}
      onSearchTextChange={onSearch}
      onSelectionChange={onSelectionChange}
      selectedItemId={slotId(cursor)}
      searchBarPlaceholder={`${cursor.verb} · ${quick ? modeName + " · " : ""}${cursorLabel} · Return: next cell · ⌘↩: check`}
    >
      {rows.map((row, index) => (
        <Grid.Section
          key={index}
          columns={columns}
          aspectRatio="16/9"
          inset={Grid.Inset.Zero}
          fit={Grid.Fit.Fill}
        >
          {row.map(renderItem)}
        </Grid.Section>
      ))}
    </Grid>
  );
}
