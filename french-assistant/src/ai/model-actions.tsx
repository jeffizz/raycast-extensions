import {
  Action,
  ActionPanel,
  Detail,
  Icon,
  List,
  LocalStorage,
  useNavigation,
} from "@raycast/api";

import { report } from "../runtime";
import { ImageParametersForm } from "../grammar/image-views";
import { TaskModelPicker } from "./reanalysis-model-picker";
import {
  scopes,
  scopeIds,
  scopeName,
  selectionLabel,
  selectionOf,
  type Target,
  type Scope,
  checkSelection,
} from "./model-scopes";
import { getConfig, getAPIConfig, savedProviders } from "./client";
import { usePromise } from "@raycast/utils";
import { useRef } from "react";
import { cachedModels, refreshIfStale, newSuggestions } from "./models";
import { guidance } from "./model-catalog";
import { providers, type Provider } from "./core";
import { md } from "../core/presentation";
import {
  activate,
  preferences,
  loadParameters,
  parameterKey,
  getScopeConfig,
  type ParameterScope,
} from "./model-preferences";
import { refreshModels, useModels, aiTitle } from "./use-provider";

async function inherit(scope: Scope) {
  const config = await getConfig();
  checkSelection(scope, selectionOf(config));
  await preferences.save(scope);
  if (scope === "related")
    await LocalStorage.setItem("reading-grammar-inherit-v1", true);
  await refreshModels();
}
export function ChooseModel({ scope }: { scope: Target }) {
  return (
    <TaskModelPicker
      key={scope}
      target={scope}
      reset={scope === "global" ? undefined : () => inherit(scope)}
      onChoose={async (config) => {
        if (scope === "global") await activate(config);
        else await preferences.save(scope, selectionOf(config));
        await refreshModels();
      }}
    />
  );
}
export function ModelAction({
  scope,
  named = false,
}: {
  scope: Target;
  named?: boolean;
}) {
  const info = useModels()?.[scope];
  const label = "Choose AI Model" + (named ? " · " + scopeName(scope) : "");
  return (
    <Action.Push
      icon={Icon.Gear}
      title={aiTitle(label, info?.selection?.connection)}
      target={<ChooseModel scope={scope} />}
    />
  );
}
export function ModelMenu({ items }: { items: Scope[] }) {
  const models = useModels();
  return (
    <ActionPanel.Submenu title="Choose AI Model" icon={Icon.Gear}>
      {items.map((scope) => (
        <Action.Push
          key={scope}
          title={aiTitle(
            scopeName(scope),
            models?.[scope]?.selection?.connection,
          )}
          target={<ChooseModel scope={scope} />}
        />
      ))}
    </ActionPanel.Submenu>
  );
}
export function ParametersAction({ scope }: { scope: ParameterScope }) {
  const { push } = useNavigation();
  return (
    <Action
      title="Configure Model Parameters"
      icon={Icon.Gear}
      onAction={async () => {
        try {
          const config = await getScopeConfig(scope);
          const saved = await loadParameters(scope, config);
          push(
            <ImageParametersForm
              navigationTitle={scopeName(scope) + " Parameters"}
              config={config}
              saved={saved}
              save={(settings) =>
                LocalStorage.setItem(
                  parameterKey(scope, config),
                  JSON.stringify(settings),
                )
              }
            />,
          );
        } catch (error) {
          await report(error);
        }
      }}
    />
  );
}
function ModelRow({ scope, updates }: { scope: Target; updates?: string[] }) {
  const info = useModels()?.[scope];
  const name = scopeName(scope);
  const subtitle = info?.selection ? selectionLabel(info.selection) : undefined;
  return (
    <List.Item
      id={scope}
      title={name}
      subtitle={subtitle}
      accessories={[
        { text: guidance[scope][0], tooltip: guidance[scope][1] },
        ...(info && info.status !== "Global"
          ? [{ text: info.status, tooltip: subtitle }]
          : []),
      ]}
      actions={
        <ActionPanel>
          <ModelAction scope={scope} />
          {(scope === "related" || scope === "images") && (
            <ParametersAction scope={scope} />
          )}
          {scope !== "global" &&
            (info?.status === "Custom" || info?.status === "Unavailable") && (
              <Action
                title="Use Global Default"
                onAction={() => inherit(scope).catch(report)}
              />
            )}
          <Action.Push
            title="New Model Candidates"
            target={
              <Detail
                navigationTitle="New Model Candidates"
                isLoading={!updates}
                markdown={
                  !updates
                    ? "Checking catalogs…"
                    : updates.length
                      ? "# Newly discovered · Not evaluated\n\n" +
                        updates.map((id) => "- " + md(id)).join("\n")
                      : "No new candidates in the last 30 days."
                }
              />
            }
          />
          <Action.Push
            title="View Included Features"
            target={
              <Detail
                navigationTitle={name}
                markdown={`# ${name}\n\n${subtitle ?? ""} · ${info?.status ?? ""}\n\n${scope === "global" ? "Used by every task marked Default." : scopes[scope][3]}\n\n## ${guidance[scope][0]}\n\n${guidance[scope][1]}`}
              />
            }
          />
        </ActionPanel>
      }
    />
  );
}
export { SelectionGuide } from "./selection-guide";
export function AIModels() {
  const models = useModels();
  const abortable = useRef<AbortController>(null);
  const { data: updates, error: updatesError } = usePromise(
    async () => {
      const signal = abortable.current!.signal;
      const configs = await savedProviders();
      const api = await getAPIConfig().catch(() => undefined);
      if (api && !configs[api.provider]) configs[api.provider] = api;
      const results: string[] = [];
      for (const id of Object.keys(providers) as Provider[]) {
        const config = configs[id];
        if (!config?.key) continue;
        signal.throwIfAborted();
        const list =
          (await refreshIfStale(id, config.key, signal).catch(
            () => undefined,
          )) ?? (await cachedModels(id));
        results.push(
          ...newSuggestions(list)
            .slice(0, 8)
            .map((m) => providers[id] + " · " + m.id),
        );
      }
      return results;
    },
    [],
    { abortable },
  );
  return (
    <List navigationTitle="AI Models" isLoading={!models}>
      <List.Section title="Global">
        <ModelRow
          scope="global"
          updates={updatesError ? ["Catalog unavailable."] : updates}
        />
      </List.Section>
      {["Vocabulary", "Reading", "Grammar"].map((section) => (
        <List.Section key={section} title={section}>
          {scopeIds
            .filter((id) => scopes[id][1] === section)
            .map((id) => (
              <ModelRow
                key={id}
                scope={id}
                updates={updatesError ? ["Catalog unavailable."] : updates}
              />
            ))}
        </List.Section>
      ))}
    </List>
  );
}
