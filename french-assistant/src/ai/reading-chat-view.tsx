import { ModelAction } from "./model-actions";
import { getTaskConfig } from "./model-preferences";
import { aiTitle, useProvider } from "./use-provider";
import {
  Action,
  ActionPanel,
  Detail,
  Icon,
  List,
  confirmAlert,
  showToast,
  Toast,
} from "@raycast/api";
import { useLocalStorage } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { uid } from "../core/model";
import { md } from "../core/presentation";
import { report } from "../runtime";
import { generate } from "./client";
import { providers } from "./core";
import { inspectReadingInput } from "./reading-analysis";
import {
  readingChatContext,
  READING_CHAT_SESSION_LIMIT,
  type ReadingChatTurn,
} from "./reading-chat-context";
import type { ReadingRecord } from "./reading-history";
import {
  CHAT_HISTORY_WINDOWS,
  DEFAULT_CHAT_HISTORY_WINDOW,
  normalizeChatHistoryWindow,
} from "./word-chat-context";

export function ReadingChatView({
  record,
  initialTurns,
  onTurn,
}: {
  record: ReadingRecord;
  initialTurns: ReadingChatTurn[];
  onTurn: (turn: ReadingChatTurn) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const aiProvider = useProvider("reading");
  const [turns, setTurns] = useState(initialTurns);
  const [selected, setSelected] = useState<string>();
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const { value, setValue, isLoading } = useLocalStorage<number>(
    "reading-chat-history-window",
    DEFAULT_CHAT_HISTORY_WINDOW,
  );
  const window = normalizeChatHistoryWindow(value);
  useEffect(() => () => request.current?.abort(), []);

  const question = draft.trim();
  const check = question ? inspectReadingInput(question) : undefined;
  const next = (() => {
    if (check?.error) return undefined;
    try {
      return readingChatContext(record, question, turns, window);
    } catch {
      return undefined;
    }
  })();
  const included = new Set(next?.history.map((turn) => turn.id));
  const active = turns.find((turn) => turn.id === selected) ?? turns.at(-1);
  const send = async () => {
    if (request.current || isLoading || !question) return;
    if (check?.error) return report(Error(check.error));
    if (!next)
      return report(
        Error("This excerpt and question exceed the chat context limit."),
      );
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const config = await getTaskConfig("reading-chat");
      controller.signal.throwIfAborted();
      if (
        check?.warning &&
        !(await confirmAlert({
          title: "Send Possible Personal Information?",
          message: `This question may contain personal information. Sending it also shares the excerpt and the selected chat context with ${config.connection === "codex" ? "Codex CLI" : providers[config.provider]}.`,
          primaryAction: { title: "Send Question" },
        }))
      )
        return;
      controller.signal.throwIfAborted();
      const result = await generate(
        config,
        "reading-chat",
        next.input,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      const answer = result.items[0]?.text;
      if (!answer) throw Error("The AI did not return a reply.");
      const turn = { id: uid(), question, answer };
      setTurns((previous) =>
        [...previous, turn].slice(-READING_CHAT_SESSION_LIMIT),
      );
      setSelected(turn.id);
      setDraft((current) => (current.trim() === question ? "" : current));
      try {
        await onTurn(turn);
      } catch {
        await showToast({
          style: Toast.Style.Failure,
          title: "Reply Ready · History Not Saved",
        });
      }
    } catch {
      if (!controller.signal.aborted)
        await report(
          Error(
            "Could not get a reply. Check AI Settings & Keys and try again.",
          ),
        );
    } finally {
      request.current = undefined;
      if (
        !controller.signal.aborted ||
        controller.signal.reason === "cancelled"
      )
        setBusy(false);
    }
  };
  const actions = (turn?: ReadingChatTurn) => (
    <ActionPanel>
      {busy ? (
        <Action
          title="Cancel Reply"
          onAction={() => request.current?.abort("cancelled")}
        />
      ) : !hidden && question ? (
        <Action
          title={aiTitle("Send Question", aiProvider)}
          icon={Icon.ArrowRight}
          onAction={send}
        />
      ) : null}
      {hidden && (
        <Action title="Ask a Question" onAction={() => setHidden(false)} />
      )}
      <Action
        title={hidden ? "Show History List" : "Hide History List"}
        shortcut={{ modifiers: ["cmd", "shift"], key: "h" }}
        onAction={() => setHidden(!hidden)}
      />
      {!isLoading && !busy && (
        <ActionPanel.Submenu title={`AI History Window (${window})`}>
          {CHAT_HISTORY_WINDOWS.map((count) => (
            <Action
              key={count}
              title={
                count
                  ? `Up to ${count} ${count === 1 ? "Turn" : "Turns"}`
                  : "No History"
              }
              icon={count === window ? Icon.Checkmark : undefined}
              onAction={() => setValue(count).catch(report)}
            />
          ))}
        </ActionPanel.Submenu>
      )}
      {turn && (
        <Action.CopyToClipboard title="Copy Answer" content={turn.answer} />
      )}
      <ModelAction scope="reading" />
    </ActionPanel>
  );
  const markdown = (turn: ReadingChatTurn) =>
    `${md(turn.question)}\n\n---\n\n${turn.answer.replace(/!\[/g, "[")}`;
  if (hidden)
    return (
      <Detail
        navigationTitle="Reading Chat"
        isLoading={busy}
        markdown={active ? markdown(active) : md(record.text)}
        actions={actions(active)}
      />
    );

  const overviewActions = actions();
  const row = (turn: ReadingChatTurn) => (
    <List.Item
      key={turn.id}
      id={turn.id}
      title={turn.question}
      icon={Icon.Message}
      detail={
        <List.Item.Detail
          markdown={active?.id === turn.id ? markdown(turn) : undefined}
        />
      }
      actions={actions(turn)}
    />
  );
  const latest = [...turns].reverse();
  return (
    <List
      navigationTitle="Reading Chat"
      isShowingDetail
      filtering={false}
      isLoading={busy || isLoading}
      searchText={draft}
      onSearchTextChange={setDraft}
      searchBarPlaceholder={
        record.temporary || !record.id
          ? "Ask a follow-up, then press Return… (No WebDAV backup)"
          : "Ask a follow-up, then press Return…"
      }
      selectedItemId={active?.id}
      onSelectionChange={(id) => {
        if (id) setSelected(id);
      }}
      actions={overviewActions}
    >
      <List.EmptyView
        title="Ask About This Text"
        description={`Sending a question shares the excerpt and context with the configured AI provider. ${record.id ? "Chat history stays on this device." : "This conversation is not saved."}`}
        actions={overviewActions}
      />
      <List.Section
        title={`Next Request Context · ${included.size} / ${window} Turns`}
      >
        {latest.filter((turn) => included.has(turn.id)).map(row)}
      </List.Section>
      <List.Section title="Chat History · Not Sent">
        {latest.filter((turn) => !included.has(turn.id)).map(row)}
      </List.Section>
    </List>
  );
}
