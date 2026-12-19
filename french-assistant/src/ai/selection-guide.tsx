import {
  Action,
  ActionPanel,
  confirmAlert,
  Detail,
  Icon,
  LocalStorage,
  showToast,
  Toast,
} from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useEffect, useRef, useState } from "react";
import { md } from "../core/presentation";
import { report } from "../runtime";
import { generate, rememberedConfig } from "./client";
import { aiTitle } from "./core";
import { guideMarkdown } from "./guide-markdown";
import { researchGuide, readGuide, type Guide } from "./model-research";
import {
  decodeChoice,
  selectionLabel,
  selectionOf,
  type Selection,
} from "./model-scopes";
import { TaskModelPicker } from "./reanalysis-model-picker";

const researcherKey = "model-guide-researcher-v1";
const guideKey = "model-selection-guide-v1";

async function loadGuide() {
  const [raw, saved] = await Promise.all([
    LocalStorage.getItem<string>(guideKey),
    LocalStorage.getItem<string>(researcherKey),
  ]);
  const guide = readGuide(raw);
  try {
    return { guide, selection: decodeChoice(saved) ?? guide?.researcher };
  } catch {
    return { guide, selection: undefined };
  }
}
export function SelectionGuide() {
  const { data, isLoading, error } = usePromise(loadGuide);
  const [showReasons, setShowReasons] = useState(false);
  const [chosen, setChosen] = useState<Selection>();
  const [updated, setUpdated] = useState<Guide>();
  const [progress, setProgress] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const selection = chosen ?? data?.selection;
  const guide = updated ?? data?.guide;
  async function update(researcher: Selection) {
    if (active.current) return;
    const job = new AbortController();
    active.current = job;
    const signal = job.signal;
    try {
      if (
        !(await confirmAlert({
          title: "Update Recommendations?",
          message:
            (researcher.connection === "codex"
              ? "Use live web search with " +
                selectionLabel(researcher) +
                " for this update only. Send built-in task requirements and official links. Search consumes additional usage. The extension checks the results against current public sources."
              : "Refresh public sources and send all eligible models with task requirements (48 KB maximum) to " +
                selectionLabel(researcher) +
                ". One request may incur charges.") +
            " No library, chat or study data is sent. This replaces only the local guide.",
          primaryAction: { title: "Research Models" },
        }))
      )
        return;
      signal.throwIfAborted();
      const config = await rememberedConfig(researcher);
      const next = await researchGuide(
        researcher,
        signal,
        async (input) => {
          const result = await generate(config, "catalog", input, signal, true);
          return result.items.map((item) => item.text ?? "");
        },
        setProgress,
      );
      signal.throwIfAborted();
      setProgress("Saving recommendations…");
      await LocalStorage.setItem(guideKey, JSON.stringify(next));
      if (!signal.aborted) {
        setUpdated(next);
        await showToast({
          style: Toast.Style.Success,
          title: "Model Guide Updated",
        });
      }
    } catch (e) {
      if (!signal.aborted) await report(e);
    } finally {
      active.current = null;
      setProgress("");
    }
  }
  return (
    <Detail
      navigationTitle="Model Selection Guide"
      isLoading={isLoading || !!progress}
      markdown={
        isLoading
          ? "Loading guide…"
          : (progress ? "**" + progress + "**\n\n" : "") +
            (error ? "Could not read the saved guide.\n\n" : "") +
            guideMarkdown(guide, showReasons) +
            (selection
              ? "\n\nResearch model for the next update · " +
                md(selectionLabel(selection))
              : "")
      }
      actions={
        <ActionPanel>
          {progress
            ? progress !== "Saving recommendations…" && (
                <Action
                  title="Cancel Research"
                  icon={Icon.XMarkCircle}
                  onAction={() => active.current?.abort()}
                />
              )
            : !isLoading && (
                <>
                  {guide && (
                    <Action
                      title={showReasons ? "Hide Reasons" : "Show Reasons"}
                      icon={showReasons ? Icon.EyeDisabled : Icon.Eye}
                      onAction={() => setShowReasons((value) => !value)}
                    />
                  )}
                  {selection && (
                    <Action
                      title={aiTitle(
                        "Update Recommendations",
                        selection.connection,
                      )}
                      icon={Icon.ArrowClockwise}
                      onAction={() => update(selection)}
                    />
                  )}
                  <Action.Push
                    title="Choose Research Model"
                    icon={Icon.Gear}
                    target={
                      <TaskModelPicker
                        target="global"
                        research={{ selection }}
                        onChoose={async (config) => {
                          const next = selectionOf(config);
                          await LocalStorage.setItem(
                            researcherKey,
                            JSON.stringify(next),
                          );
                          setChosen(next);
                        }}
                      />
                    }
                  />
                </>
              )}
        </ActionPanel>
      }
    />
  );
}
