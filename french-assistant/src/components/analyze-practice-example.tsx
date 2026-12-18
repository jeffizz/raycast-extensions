import { ModelAction } from "../ai/model-actions";
import { aiTitle, useProvider } from "../ai/use-provider";
import { Action, ActionPanel, Detail, Icon, useNavigation } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useRef } from "react";
import { inspectReadingInput } from "../ai/reading-analysis";
import { TEMPORARY_ANALYSES } from "../ai/reading-history";
import { readingHistory, requestReadingAnalysis } from "../ai/reading-runtime";
import { ReadingResults } from "../ai/reading-review";

export function AnalyzePracticeExample({
  text,
  onOpen,
}: {
  text: string;
  onOpen: () => void;
}) {
  const aiProvider = useProvider("reading");
  const { push } = useNavigation();
  return (
    <>
      <Action
        title={aiTitle("Analyze French Text", aiProvider)}
        icon={Icon.Stars}
        onAction={() => {
          onOpen();
          push(<TemporaryExampleAnalysis text={text} />);
        }}
      />
      <ModelAction scope="reading" named />
    </>
  );
}

function TemporaryExampleAnalysis({ text }: { text: string }) {
  const aiProvider = useProvider("reading");
  const { pop } = useNavigation();
  const abortable = useRef<AbortController>(null);
  const { data, error, isLoading, revalidate } = usePromise(
    async (text: string) => {
      const signal = abortable.current!.signal;
      const input = inspectReadingInput(text);
      if (!input.sentences) throw Error(input.error);
      const existing = await readingHistory.findOriginal(
        text,
        signal,
        TEMPORARY_ANALYSES,
      );
      signal.throwIfAborted();
      if (existing) return readingHistory.read(existing, signal);
      const generated = await requestReadingAnalysis(text, signal);
      if (!generated) return;
      signal.throwIfAborted();
      return readingHistory.save({ ...generated, temporary: true });
    },
    [text],
    { abortable },
  );
  if (data) return <ReadingResults record={data} onBackToPractice={pop} />;
  return (
    <Detail
      navigationTitle="Temporary Analysis"
      isLoading={isLoading}
      markdown={isLoading ? text : (error?.message ?? "Analysis canceled.")}
      actions={
        <ActionPanel>
          {!isLoading && error && (
            <Action
              title={aiTitle("Retry Analysis", aiProvider)}
              onAction={revalidate}
            />
          )}
          <Action title="Back to Practice" onAction={pop} />
          <ModelAction scope="reading" />
        </ActionPanel>
      }
    />
  );
}
