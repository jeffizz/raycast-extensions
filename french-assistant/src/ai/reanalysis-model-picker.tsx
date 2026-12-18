import {
  Action,
  ActionPanel,
  Form,
  Icon,
  List,
  LocalStorage,
  useNavigation,
} from "@raycast/api";
import { useForm, usePromise } from "@raycast/utils";
import { useRef, useState } from "react";
import {
  getAPIConfig,
  getCodexConfig,
  getConfig,
  savedProviders,
  type AIConfig,
} from "./client";
import { aiTitle, providers, type Provider } from "./core";
import { ModelPicker } from "./model-picker";
import { fetchModels, modelCacheKey, type ModelOption } from "./models";

import { DEEPSEEK_VISION_MODEL } from "../grammar/draft-model";

import {
  type Selection,
  type Target,
  scopes,
  scopeName,
  selectionLabel,
  selectionOf,
} from "./model-scopes";

import { getScopeConfig } from "./model-preferences";
import { report } from "../runtime";
type Connection = Provider | "codex";
export function TaskModelPicker({
  target,
  onChoose,
  reset,
  once = false,
}: {
  target: Target;
  onChoose: (config: AIConfig) => Promise<void>;
  reset?: () => Promise<void>;
  once?: boolean;
}) {
  const { pop } = useNavigation();
  const [selected, select] = useState<Connection>();
  const [custom, setCustom] = useState(false);
  const { data, isLoading, error } = usePromise(async () => {
    const [configs, api, cli, global, current] = await Promise.all([
      savedProviders(),
      getAPIConfig().catch(() => undefined),
      getCodexConfig(),
      getConfig().catch(() => undefined),
      target === "global"
        ? undefined
        : getScopeConfig(target).catch(() => undefined),
    ]);
    if (api && !configs[api.provider]) configs[api.provider] = api;
    return { configs, cli, global, initial: current ?? global };
  });
  const title = once ? "Reanalyze Once" : scopeName(target);
  const vision = target === "ocr" || target === "images";
  const initial = data?.initial && selectionOf(data.initial);
  const provider = selected ?? initial?.connection ?? "codex";
  const name = provider === "codex" ? "Codex CLI" : providers[provider];
  const nav = `${title} · ${name}`;
  const action = aiTitle(
    once ? "Reanalyze Once" : "Use for " + title,
    provider,
  );
  const saving = useRef(false);
  async function choose(config?: AIConfig) {
    if (saving.current) return;
    saving.current = true;
    try {
      if (config) await onChoose(config);
      else await reset?.();
      pop();
    } catch (e) {
      await report(e);
    } finally {
      saving.current = false;
    }
  }
  const cliModel =
    initial?.connection === "codex" ? initial.model : data?.cli.model;
  const { itemProps, handleSubmit } = useForm<{ model: string }>({
    validation: {
      model: (v) =>
        /\s|[\p{Cc}\p{Cf}]/u.test(v?.trim() ?? "")
          ? "Enter a single model ID."
          : undefined,
    },
    onSubmit: ({ model }) => {
      if (data)
        void choose({ ...data.cli, model: model.trim() || "CLI default" });
    },
  });
  if (!data)
    return (
      <List isLoading={isLoading}>
        <List.EmptyView
          title={error ? "Could Not Load AI Settings" : "Loading Models"}
        />
      </List>
    );
  const options: Connection[] = [
    "codex",
    ...(Object.keys(providers) as Provider[]).filter((id) =>
      data.configs[id]?.key?.trim(),
    ),
  ];
  const dropdown = (
    <List.Dropdown
      tooltip="AI Connection"
      value={provider}
      onChange={(value) => {
        if (options.includes(value as Connection)) select(value as Connection);
      }}
    >
      {options.map((id) => (
        <List.Dropdown.Item
          key={id}
          value={id}
          title={id === "codex" ? "Codex CLI" : providers[id]}
        />
      ))}
    </List.Dropdown>
  );
  const defaults = reset ? (
    <List.Section
      title={vision ? "Default · Vision Model Required" : "Default"}
    >
      <List.Item
        id="inherit"
        title="Use Global Default"
        accessories={
          target !== "global"
            ? [{ icon: Icon.Info, tooltip: scopes[target][3] }]
            : []
        }
        subtitle={
          data.global
            ? selectionLabel(selectionOf(data.global))
            : "Not Configured"
        }
        actions={
          <ActionPanel>
            <Action title="Use Global Default" onAction={() => choose()} />
          </ActionPanel>
        }
      />
    </List.Section>
  ) : null;
  if (provider === "codex") {
    if (custom)
      return (
        <Form
          navigationTitle={nav}
          actions={
            <ActionPanel>
              <Action.SubmitForm title={action} onSubmit={handleSubmit} />
              <Action
                title="Back to Models"
                onAction={() => setCustom(false)}
              />
            </ActionPanel>
          }
        >
          <Form.TextField
            title="Model ID"
            placeholder="Leave blank for CLI default"
            {...itemProps.model}
          />
          <Form.Description
            text={
              once
                ? "One request only."
                : "Remember this model for " + title + "."
            }
          />
        </Form>
      );
    const models = [
      ...new Set([cliModel ?? "CLI default", data.cli.model, "CLI default"]),
    ];
    return (
      <List
        navigationTitle={nav}
        searchBarAccessory={dropdown}
        selectedItemId={models[0]}
        filtering={false}
      >
        {defaults}
        <List.Section title={vision ? "Vision Model Required" : "Codex CLI"}>
          {models.map((model) => (
            <List.Item
              key={model}
              id={model}
              title={model}
              accessories={
                model === data.cli.model ? [{ text: "Configured Model" }] : []
              }
              actions={
                <ActionPanel>
                  <Action
                    title={action}
                    onAction={() => choose({ ...data.cli, model })}
                  />
                  <Action
                    title="Enter Model ID"
                    icon={Icon.Pencil}
                    onAction={() => setCustom(true)}
                  />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      </List>
    );
  }
  const config = data.configs[provider]!;
  return (
    <Catalog
      key={provider}
      config={config}
      vision={vision}
      initial={initial}
      title={nav}
      action={action}
      dropdown={dropdown}
      defaults={defaults}
      choose={choose}
    />
  );
}
function Catalog({
  config,
  vision,
  initial,
  title,
  action,
  dropdown,
  defaults,
  choose,
}: {
  config: AIConfig;
  vision: boolean;
  initial?: Selection;
  title: string;
  action: string;
  dropdown: List.Props["searchBarAccessory"];
  defaults: React.ReactNode;
  choose: (config: AIConfig) => Promise<void>;
}) {
  const abortable = useRef<AbortController>(null);
  const [refresh, setRefresh] = useState(0);
  const { data, isLoading, error } = usePromise(
    async (refresh: number) => {
      if (vision && config.provider === "deepseek")
        return [{ id: DEEPSEEK_VISION_MODEL, name: "DeepSeek Flash" }];
      const signal = abortable.current?.signal ?? AbortSignal.timeout(30_000);
      if (refresh === 0) {
        const raw = await LocalStorage.getItem<string>(
          modelCacheKey(config.provider),
        );
        const cached = JSON.parse(raw ?? "[]") as ModelOption[];
        if (cached.length) return cached;
      }
      return fetchModels(config.provider, config.key, signal);
    },
    [refresh],
    { abortable },
  );
  const models = data ?? [];
  const configured =
    vision && config.provider === "deepseek"
      ? DEEPSEEK_VISION_MODEL
      : initial?.connection === config.provider
        ? initial.model
        : config.model.trim();
  return (
    <ModelPicker
      models={
        configured && !models.some((m) => m.id === configured)
          ? [{ id: configured, name: configured }, ...models]
          : models
      }
      provider={config.provider}
      initialModel={configured || undefined}
      navigationTitle={title}
      actionTitle={action}
      isLoading={isLoading}
      searchBarAccessory={dropdown}
      defaults={defaults}
      error={
        error
          ? "Catalog unavailable. Use Refresh Models to try again."
          : undefined
      }
      extraActions={
        <Action
          title="Refresh Models"
          icon={Icon.ArrowClockwise}
          onAction={() => setRefresh((value) => value + 1)}
        />
      }
      onChoose={async (model) => {
        await choose({ ...config, connection: "api", model });
      }}
      autoPop={false}
    />
  );
}
