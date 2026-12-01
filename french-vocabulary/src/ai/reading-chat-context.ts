import type { ReadingRecord } from "./reading-history";
import type { ChatHistoryWindow } from "./word-chat-context";

export type ReadingChatTurn = { id: string; question: string; answer: string };
export const READING_CHAT_SESSION_LIMIT = 20;
const requestLimit = 12_000;

export function readingChatContext(
  record: Pick<ReadingRecord, "text" | "analysis">,
  question: string,
  turns: readonly ReadingChatTurn[],
  window: ChatHistoryWindow,
) {
  const history = window ? turns.slice(-window) : [];
  const context = {
    original: record.text,
    translation: record.analysis.translation.slice(0, 1200),
    grammar: record.analysis.grammar.map(
      ({ quote, label, explanation, referent }) => ({
        quote: quote.slice(0, 180),
        label,
        explanation: explanation.slice(0, 350),
        referent: referent?.slice(0, 180),
      }),
    ),
    question,
  };
  const serialize = () =>
    JSON.stringify({
      ...context,
      history: history.map(({ question, answer }) => ({ question, answer })),
    });
  while (history.length && Buffer.byteLength(serialize()) > requestLimit)
    history.shift();
  while (
    context.grammar.length &&
    Buffer.byteLength(serialize()) > requestLimit
  )
    context.grammar.pop();
  if (Buffer.byteLength(serialize()) > requestLimit) context.translation = "";
  const input = serialize();
  if (Buffer.byteLength(input) > requestLimit)
    throw Error("This excerpt and question exceed the chat context limit.");
  return { input, history };
}
