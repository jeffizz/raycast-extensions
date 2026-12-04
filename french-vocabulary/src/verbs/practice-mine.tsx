import {
  Action,
  ActionPanel,
  Grid,
  Icon,
  LocalStorage,
  showToast,
  Toast,
} from "@raycast/api";
import { useEffect, useRef, useState, type JSX } from "react";
import { cellImage, type BoardSlot } from "./cell-image";
import { book, hAspire } from "./data";
import { EditMine } from "./edit-mine";
import { incrementPractices, loadMine } from "./mine";
import { gradeAnswer, ROWS, showForms, speechLines, TENSES } from "./model";
import { playSpeech } from "./speech";
import {
  expected,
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

export default function PracticeMineCommand() {
  const [verbs, setVerbs] = useState<string[] | null>(null);
  const [error, setError] = useState(false);

  function reload() {
    void loadMine()
      .then((names) => {
        setError(false);
        setVerbs([...new Set(names)]);
      })
      .catch(() => setError(true));
  }

  useEffect(() => {
    reload();
  }, []);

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
  if (verbs === null) return <Grid isLoading />;
  if (!verbs.length) {
    return (
      <Grid>
        <Grid.EmptyView
          title="No Saved Verbs"
          description="Add verbs to practise first."
          actions={
            <ActionPanel>
              <Action.Push
                title="Edit My Verbs"
                icon={Icon.Pencil}
                target={<EditMine onSaved={reload} />}
              />
            </ActionPanel>
          }
        />
      </Grid>
    );
  }
  return <MinePractice verbs={verbs} />;
}

function MinePractice({ verbs }: { verbs: string[] }) {
  const [mode, setMode] = useState<Mode>(0);
  const [layout, setLayout] = useState<Layout>("tenses");
  const [page, setPage] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // Store the answer that was checked, so changing one cell only clears that cell's result.
  const [checked, setChecked] = useState<Record<string, string>>({});
  const [showAll, setShowAll] = useState(false);
  const [cursor, setCursor] = useState<Slot>(() =>
    firstSlot(pageOf(verbs, 0, "tenses"), 0),
  );
  const [searchText, setSearchText] = useState("");
  const answersRef = useRef(answers);
  const cursorRef = useRef(cursor);
  const echo = useRef<string | null>(null);
  const lock = useRef(false);
  const lockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutChanged = useRef(false);
  const pageCount = Math.ceil(verbs.length / pageSize(layout));
  const pageVerbs = pageOf(verbs, page, layout);
  const rowCount = mode === "parts" ? 2 : ROWS.length;
  const modeName = mode === "parts" ? "Participles" : TENSES[mode].zh;

  useEffect(() => {
    let active = true;
    void LocalStorage.getItem<string>("verb-tools-practice-mine-layout")
      .then((saved) => {
        if (
          active &&
          !layoutChanged.current &&
          (saved === "persons" || saved === "tenses")
        ) {
          brieflyLockSelection();
          setPage(pageForVerb(verbs, cursorRef.current.verb, saved));
          setLayout(saved);
        }
      })
      .catch(() => {
        if (active)
          void showToast({
            style: Toast.Style.Failure,
            title: "Could Not Load Layout; Using Default",
          });
      });
    return () => {
      active = false;
      if (lockTimer.current) clearTimeout(lockTimer.current);
    };
  }, []);

  function toggleLayout() {
    layoutChanged.current = true;
    const next = layout === "tenses" ? "persons" : "tenses";
    // Keep the selected verb and its input visible after changing page size.
    setPage(pageForVerb(verbs, cursorRef.current.verb, next));
    brieflyLockSelection();
    setLayout(next);
    void LocalStorage.setItem("verb-tools-practice-mine-layout", next).catch(
      () => {
        void showToast({
          style: Toast.Style.Failure,
          title: "Could Not Save Layout",
        });
      },
    );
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
    const slot = pageVerbs
      .flatMap((verb) => slotsForVerb(verb, mode))
      .find((item) => slotId(item) === id);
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
    const next = { ...answersRef.current, [id]: value };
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
    setMode(next);
    select(firstSlot(pageVerbs, next));
  }

  function changePage(next: number) {
    if (next < 0 || next >= pageCount) return;
    setPage(next);
    select(firstSlot(pageOf(verbs, next, layout), mode));
  }

  function moveNext() {
    // Walk each verb's persons in order, skipping unavailable conjugations.
    const slots = pageVerbs
      .flatMap((verb) => slotsForVerb(verb, mode))
      .filter((slot) => expected(slot));
    if (!slots.length) return;
    const index = slots.findIndex(
      (slot) => slotId(slot) === slotId(cursorRef.current),
    );
    select(slots[(index + 1) % slots.length]);
  }

  async function check() {
    const slots = pageVerbs.flatMap((verb) => slotsForVerb(verb, mode));
    const filled = slots.filter(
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
          ? "Correct spellings are shown in red."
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

  function clearPage() {
    const ids = new Set(
      pageVerbs.flatMap((verb) => slotsForVerb(verb, mode)).map(slotId),
    );
    const remaining = Object.fromEntries(
      Object.entries(answersRef.current).filter(([id]) => !ids.has(id)),
    );
    answersRef.current = remaining;
    setAnswers(remaining);
    setChecked((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([id]) => !ids.has(id)),
      ),
    );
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
        <Action
          title={
            layout === "tenses" ? "Use Person Columns" : "Use Verb Columns"
          }
          icon={Icon.AppWindowGrid2x2}
          onAction={toggleLayout}
        />
        <Action
          title="Clear Current Page"
          icon={Icon.Trash}
          shortcut={{ modifiers: ["cmd", "shift"], key: "delete" }}
          onAction={clearPage}
        />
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
    const label = `${slot.verb} ${mode === "parts" ? (slot.row === 0 ? "Past Participle" : "Present Participle") : ROWS[slot.row].label}`;
    let main = raw || "____";
    let correct: string | undefined;
    let style: BoardSlot["style"] = "plain";
    if (!forms) {
      main = "";
      style = "na";
    } else if (showAll) {
      main = showForms(forms);
      style = id === slotId(cursor) ? "selected" : "header";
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
        content={cellImage(main, label, style, correct)}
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
      navigationTitle={`My Verbs · ${modeName} · ${page + 1}/${pageCount}`}
      columns={columns}
      aspectRatio="16/9"
      inset={Grid.Inset.Zero}
      fit={Grid.Fit.Fill}
      filtering={false}
      searchText={searchText}
      onSearchTextChange={onSearch}
      onSelectionChange={onSelectionChange}
      selectedItemId={slotId(cursor)}
      searchBarPlaceholder={`${cursor.verb} · ${cursorLabel} · Return: next cell · ⌘↩: check`}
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
