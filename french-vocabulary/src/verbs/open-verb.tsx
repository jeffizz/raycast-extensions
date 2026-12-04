import { List, Toast, showToast, useNavigation } from "@raycast/api";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { book } from "./data";
import { findVerbMatches, type MatchedCell, type VerbMatch } from "./lexik";
import { verbFromContext } from "./launch";
import { recordLookup } from "./mine";
import { PickVerb } from "./pick-verb";

export type { MatchedCell } from "./lexik";

type Selection = { infinitive: string; matchedCells: MatchedCell[] };
type Launch = {
  query: string;
  selection: Selection | null;
  candidates: VerbMatch[];
};

export function OpenVerb({
  fallbackText,
  initialInfinitive,
  practiceActions,
  resolveInflected = false,
  render,
}: {
  fallbackText?: string | null;
  initialInfinitive?: string | null;
  practiceActions?: (
    hasMyVerbs: boolean,
    infinitive?: string,
    onPop?: () => void,
  ) => ReactElement;
  resolveInflected?: boolean;
  render: (ctx: {
    infinitive: string;
    matchedCells: MatchedCell[];
    pick: (infinitive: string) => void;
  }) => ReactElement;
}) {
  const { push, pop } = useNavigation();
  const [launch, setLaunch] = useState<Launch | null>(null);
  const [revision, setRevision] = useState(0);
  const pushedInitial = useRef(false);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    async function load() {
      const context =
        initialInfinitive === undefined
          ? await verbFromContext(fallbackText)
          : { query: "", infinitive: initialInfinitive };
      if (!active) return;
      if (context.infinitive) {
        setLaunch({
          query: "",
          selection: { infinitive: context.infinitive, matchedCells: [] },
          candidates: [],
        });
        return;
      }
      if (resolveInflected && context.query) {
        try {
          const candidates = await findVerbMatches(
            book,
            context.query,
            undefined,
            controller.signal,
          );
          if (!active) return;
          if (candidates.length === 1) {
            setLaunch({ query: "", selection: candidates[0], candidates: [] });
            return;
          }
          if (candidates.length > 1) {
            setLaunch({ query: context.query, selection: null, candidates });
            return;
          }
        } catch (error) {
          if (!active) return;
          console.error("LeXiK lookup failed", error);
          void showToast({
            style: Toast.Style.Failure,
            title: "Verb Form Lookup Failed",
            message: "Check that the offline SQLite lexicon is available.",
          });
        }
      }
      // Unknown selected text or clipboard contents should not hide the initial list.
      if (active) setLaunch({ query: "", selection: null, candidates: [] });
    }
    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [fallbackText, initialInfinitive, resolveInflected]);

  function open(selection: Selection) {
    if (resolveInflected) {
      void recordLookup(selection.infinitive).catch((error) => {
        console.error("Failed to save lookup history", error);
        void showToast({
          style: Toast.Style.Failure,
          title: "Could Not Save Lookup History",
        });
      });
    }
    const pick = (infinitive: string) => {
      pop();
      if (infinitive) open({ infinitive, matchedCells: [] });
    };
    push(render({ ...selection, pick }), () =>
      setRevision((value) => value + 1),
    );
  }

  useEffect(() => {
    if (!launch?.selection || pushedInitial.current) return;
    pushedInitial.current = true;
    open(launch.selection);
  }, [launch]);

  if (!launch)
    return (
      <List isLoading searchBarPlaceholder="Reading Selection or Clipboard" />
    );
  return (
    <PickVerb
      key={revision}
      initialQuery={revision === 0 ? launch.query : ""}
      initialMatches={revision === 0 ? launch.candidates : []}
      resolveInflected={resolveInflected}
      practiceActions={practiceActions}
      onPick={(infinitive, matchedCells = []) =>
        open({ infinitive, matchedCells })
      }
    />
  );
}
