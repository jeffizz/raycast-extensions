import {
  Action,
  ActionPanel,
  Form,
  Icon,
  List,
  useNavigation,
} from "@raycast/api";
import { useForm, usePromise } from "@raycast/utils";
import { useRef, useState, useEffect } from "react";
import type { AIConfig } from "./client";
import { aiTitle, providers, type Provider } from "./core";
import { ModelPicker } from "./model-picker";
import {
  fetchModels,
  cachedModels,
  refreshIfStale,
  type ModelOption,
} from "./models";

import { DEEPSEEK_VISION_MODEL } from "../grammar/draft-model";

import {
  type Selection,
  type Target,
  pickerConnections,
  scopes,
  scopeName,
  selectionLabel,
  selectionOf,
} from "./model-scopes";

import { loadPicker } from "./model-preferences";
import { report } from "../runtime";
type Connection = Provider | "codex";
export function TaskModelPicker({
  target,
  onChoose,
  reset,
  once = false,
  research,
}: {
  target: Target;
  onChoose: (config: AIConfig) => Promise<void>;
  reset?: () => Promise<void>;
  once?: boolean;
  research?: { selection?: Selection };
}) {
  const { pop } = useNavigation();
  const [selected, select] = useState<Connection>();
  const [custom, setCustom] = useState(false);
  const { data, isLoading, error } = usePromise(loadPicker, [target]);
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
  const initial = research?.selection ?? data.initial;
  const options = pickerConnections(
    data.configs,
    selected ?? initial?.connection,
  );
  const provider = options[0];
  const title = research
    ? "Model Research"
    : once
      ? "Reanalyze Once"
      : scopeName(target);
  const vision = target === "ocr" || target === "images";
  const name = provider === "codex" ? "Codex CLI" : providers[provider];
  const nav = `${title} · ${name}`;
  const action = aiTitle(
    once ? "Reanalyze Once" : "Use for " + title,
    provider,
  );
  const dropdown = (
    <List.Dropdown
      key={provider}
      id={`ai-model-connection-${target}`}
      tooltip="AI Connection"
      storeValue={false}
      value={provider}
      onChange={(value) => {
        if (value !== provider && options.includes(value as Connection))
          select(value as Connection);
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
    const cliModel =
      initial?.connection === "codex" ? initial.model : data.cli.model;
    const models = [...new Set([cliModel, data.cli.model, "CLI default"])];
    return (
      <List
        navigationTitle={nav}
        searchBarAccessory={dropdown}
        selectedItemId={models[0]}
        filtering={false}
      >
        <List.Section title={vision ? "Vision Model Required" : "Codex CLI"}>
          {models.map((model) => (
            <List.Item
              key={model}
              id={model}
              title={model}
              accessories={
                model === cliModel ? [{ text: "Configured Model" }] : []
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
        {defaults}
      </List>
    );
  }
  const config = data.configs[provider];
  if (!config?.key?.trim())
    return (
      <List navigationTitle={nav} searchBarAccessory={dropdown}>
        <List.Item
          title={initial?.model ?? name}
          subtitle="API key unavailable"
          accessories={[
            {
              icon: Icon.ExclamationMark,
              tooltip:
                "Choose another provider or configure the key in AI Settings & Keys.",
            },
          ]}
        />
        {defaults}
      </List>
    );
  return (
    <Catalog
      key={provider}
      target={target}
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
  target,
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
  target: Target;
  vision: boolean;
  initial?: Selection;
  title: string;
  action: string;
  dropdown: List.Props["searchBarAccessory"];
  defaults: React.ReactNode;
  choose: (config: AIConfig) => Promise<void>;
}) {
  const [refresh, setRefresh] = useState(0);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [isLoading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    const job = new AbortController();
    async function load() {
      setLoading(true);
      setError(false);
      if (vision && config.provider === "deepseek") {
        setModels([{ id: DEEPSEEK_VISION_MODEL, name: "DeepSeek Flash" }]);
        return;
      }
      const cached = await cachedModels(config.provider);
      if (job.signal.aborted) return;
      setModels(cached);
      const list = await (
        refresh || !cached.length ? fetchModels : refreshIfStale
      )(config.provider, config.key, job.signal);
      if (list && !job.signal.aborted) setModels(list);
    }
    void load()
      .catch(() => {
        if (!job.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!job.signal.aborted) setLoading(false);
      });
    return () => job.abort();
  }, [refresh, config.provider, config.key, vision]);
  const configured =
    vision && config.provider === "deepseek"
      ? DEEPSEEK_VISION_MODEL
      : initial?.connection === config.provider
        ? initial.model
        : config.model.trim();
  return (
    <ModelPicker
      target={target}
      models={models}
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
