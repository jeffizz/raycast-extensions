import { useEffect, useRef, useState } from "react";
import { loadStudyExamples } from "./ai/study-examples";
import { nextExampleHint } from "./core/example-hint";
import type { Example } from "./core/model";
import { report } from "./runtime";

export function usePracticeExample(
  questionId: string | undefined,
  libraryId: string,
) {
  const [shown, setShown] = useState<{
    questionId: string;
    senseId: string;
    example: Example;
  }>();
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    setShown(undefined);
    return () => {
      request.current?.abort();
      request.current = undefined;
    };
  }, [questionId, libraryId]);
  const current = shown?.questionId === questionId ? shown : undefined;

  async function next(wordId: string, selectedSenseId: string) {
    if (!questionId || request.current) return;
    const senseId = current?.senseId ?? selectedSenseId;
    const controller = new AbortController();
    request.current = controller;
    try {
      const word = await loadStudyExamples(
        wordId,
        libraryId,
        controller.signal,
        senseId,
        true,
        "sense",
      );
      controller.signal.throwIfAborted();
      const example = nextExampleHint(word, senseId, current?.example.id);
      if (!example) throw Error("No example is available for this sense.");
      setShown({ questionId, senseId, example });
      return example;
    } catch (error) {
      if (!controller.signal.aborted) await report(error);
    } finally {
      if (request.current === controller) request.current = undefined;
    }
  }
  return { current, request, next };
}
