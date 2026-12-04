import {
  Action,
  ActionPanel,
  Detail,
  getPreferenceValues,
  Icon,
  showToast,
  Toast,
  Keyboard,
  type LaunchProps,
} from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useState } from "react";
import { book, hAspire } from "./data";
import { EditMine } from "./edit-mine";
import { speechLines, tableMarkdown, type SpeechLine } from "./model";
import { addMine, loadMine, removeMine } from "./mine";
import { report } from "../runtime";
import { OpenVerb, type MatchedCell } from "./open-verb";
import { playSpeech } from "./speech";
import VerbPractice from "./practice";
import PracticeMine from "./practice-mine";

function practiceActions(
  hasMyVerbs: boolean,
  infinitive?: string,
  onPop?: () => void,
) {
  return (
    <ActionPanel.Section title="Verb Practice">
      {hasMyVerbs && (
        <Action.Push
          title="Verb Practice (My Verbs)"
          icon={Icon.List}
          target={<PracticeMine />}
          onPop={onPop}
        />
      )}
      <Action.Push
        title="Verb Practice"
        icon={Icon.Pencil}
        shortcut={
          hasMyVerbs ? { modifiers: ["cmd"], key: "return" } : undefined
        }
        target={<VerbPractice infinitive={infinitive} />}
        onPop={onPop}
      />
    </ActionPanel.Section>
  );
}

const TENSE_KEYS = ["1", "2", "3", "4", "5", "6"] as const;

export default function LookupCommand(props: LaunchProps) {
  return (
    <OpenVerb
      fallbackText={props.fallbackText}
      resolveInflected
      practiceActions={practiceActions}
      render={({ infinitive, matchedCells, pick }) => (
        <LookupView
          infinitive={infinitive}
          matchedCells={matchedCells}
          onPick={pick}
        />
      )}
    />
  );
}

function LookupView({
  infinitive,
  matchedCells,
  onPick,
}: {
  infinitive: string;
  matchedCells: MatchedCell[];
  onPick: (infinitive: string) => void;
}) {
  const [showAlternates, setShowAlternates] = useState(
    () =>
      getPreferenceValues<{ showAlternateForms?: boolean }>()
        .showAlternateForms ?? false,
  );
  const { data: mine, revalidate } = usePromise(loadMine);
  const refreshMine = () => {
    void revalidate();
  };
  const forms = book.verbs[infinitive];
  if (!forms) return <Detail markdown="Verb Not Found" />;
  const lines = speechLines(infinitive, forms, hAspire.has(infinitive));

  return (
    <Detail
      navigationTitle={infinitive}
      markdown={`${tableMarkdown(infinitive, forms, matchedCells, showAlternates)}\n\n---\n\n![Conjugation Reference](conjugation-reference.png)`}
      actions={
        <ActionPanel>
          {practiceActions(!!mine?.length, infinitive, refreshMine)}
          {lines.map((line) => (
            <Action
              key={line.id}
              title={line.zh}
              icon={Icon.Speaker}
              shortcut={shortcutFor(line)}
              onAction={() => playSpeech(line.speech, line.zh)}
            />
          ))}
          <Action
            title={showAlternates ? "Show One Form Per Cell" : "Show All Forms"}
            icon={Icon.Eye}
            shortcut={{ modifiers: ["cmd", "opt"], key: "v" }}
            onAction={() => setShowAlternates((current) => !current)}
          />
          <Action
            title="Choose Another Verb"
            icon={Icon.Book}
            shortcut={Keyboard.Shortcut.Common.New}
            onAction={() => onPick("")}
          />
          <Action
            title="Add to My Verbs"
            icon={Icon.Plus}
            onAction={() =>
              void addMine(infinitive)
                .then((added) => {
                  refreshMine();
                  return showToast({
                    style: Toast.Style.Success,
                    title: added ? "Added to My Verbs" : "Already in My Verbs",
                  });
                })
                .catch(report)
            }
          />
          <Action
            title="Remove from My Verbs"
            icon={Icon.Minus}
            onAction={() =>
              void removeMine(infinitive)
                .then(() => {
                  refreshMine();
                  return showToast({
                    style: Toast.Style.Success,
                    title: "Removed from My Verbs",
                  });
                })
                .catch(report)
            }
          />
          <Action.Push
            title="Edit My Verbs"
            icon={Icon.Pencil}
            target={<EditMine onSaved={refreshMine} />}
          />
        </ActionPanel>
      }
    />
  );
}

function shortcutFor(line: SpeechLine): Keyboard.Shortcut | undefined {
  if (line.id === "part") return { modifiers: ["cmd"], key: "0" };
  const match = /^t(\d)$/.exec(line.id);
  if (!match) return undefined;
  return { modifiers: ["cmd"], key: TENSE_KEYS[Number(match[1])] };
}
