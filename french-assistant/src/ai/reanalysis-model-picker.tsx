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
import { getAPIConfig, getCodexConfig, type AIConfig } from "./client";
import { providers, type Provider } from "./core";
import { ModelPicker } from "./model-picker";
import { fetchModels, modelCacheKey, type ModelOption } from "./models";

import { DEEPSEEK_VISION_MODEL } from "../grammar/draft-model";

type Connection = Provider | "codex";
export type ModelSelection = { connection: Connection; model: string };

export function ReanalysisModelPicker({
  active,
  onChoose,
  vision = false,
  collectionText = false,
  grammar = false,
  remembered,
}: {
  active: AIConfig;
  onChoose: (config: AIConfig) => void;
  vision?: boolean;
  collectionText?: boolean;
  grammar?: boolean;
  remembered?: ModelSelection;
}) {
  const [provider, setProvider] = useState<Connection>(
    remembered?.connection ??
      (active.connection === "codex" ? "codex" : active.provider),
  );
  const [switchedConnection, setSwitchedConnection] = useState(false);
  const { data, isLoading } = usePromise(async () => {
    const [raw, savedAPI, savedCLI] = await Promise.all([
      LocalStorage.getItem<string>("vocabulary-ai-providers-v1"),
      getAPIConfig().catch(() => undefined),
      getCodexConfig(),
    ]);
    const configs = JSON.parse(raw ?? "{}") as Partial<
      Record<Provider, AIConfig>
    >;
    if (savedAPI) configs[savedAPI.provider] = savedAPI;
    if (active.connection !== "codex") configs[active.provider] = active;
    return { configs, cli: active.connection === "codex" ? active : savedCLI };
  });

  const options: Connection[] = [
    "codex",
    ...(Object.keys(providers) as Provider[]).filter(
      (id) =>
        data?.configs[id]?.key?.trim() ||
        (active.connection !== "codex" && active.provider === id) ||
        (vision && remembered?.connection === id),
    ),
  ];
  const selected = provider;
  const rememberedModel =
    remembered?.connection === provider ? remembered.model : undefined;
  const dropdown =
    options.length > 1 ? (
      <List.Dropdown
        tooltip="AI Connection"
        value={selected}
        onChange={(id) => {
          if (id === selected || !options.includes(id as Connection)) return;
          setSwitchedConnection(true);
          setProvider(id as Connection);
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
    ) : undefined;

  if (selected === "codex") {
    const config =
      data?.cli ?? (active.connection === "codex" ? active : undefined);
    return config ? (
      <ReanalysisCLI
        config={config}
        initialModel={
          rememberedModel ?? (switchedConnection ? "CLI default" : config.model)
        }
        vision={vision}
        collectionText={collectionText}
        grammar={grammar}
        onChoose={onChoose}
        providerDropdown={dropdown}
      />
    ) : (
      <List
        isLoading={isLoading}
        navigationTitle="Reanalyze Original Text · Codex CLI"
        searchBarAccessory={dropdown}
      />
    );
  }

  const config =
    data?.configs[selected] ??
    (active.connection !== "codex" && active.provider === selected
      ? active
      : undefined);
  return config ? (
    <ReanalysisCatalog
      key={selected}
      config={rememberedModel ? { ...config, model: rememberedModel } : config}
      vision={vision}
      collectionText={collectionText}
      grammar={grammar}
      onChoose={onChoose}
      providerDropdown={dropdown}
    />
  ) : (
    <List
      isLoading={isLoading}
      navigationTitle={
        vision
          ? "Choose Vision Model"
          : grammar
            ? "Choose Grammar Model"
            : "Reanalyze Original Text"
      }
      searchBarAccessory={dropdown}
    >
      {vision && (
        <List.EmptyView
          title="Connection Not Configured"
          description="Choose another connection or add its API key in AI Settings & Keys."
        />
      )}
    </List>
  );
}

function ReanalysisCLI({
  config,
  initialModel,
  onChoose,
  providerDropdown,
  vision,
  collectionText,
  grammar,
}: {
  config: AIConfig;
  initialModel: string;
  vision: boolean;
  collectionText?: boolean;
  grammar?: boolean;
  onChoose: (config: AIConfig) => void;
  providerDropdown?: List.Props["searchBarAccessory"];
}) {
  const { pop } = useNavigation();
  const [custom, setCustom] = useState(false);
  const actionTitle = collectionText
    ? "Use Model for Text"
    : vision
      ? "Use This Model for Image"
      : grammar
        ? "Use This Model for Grammar"
        : "Reanalyze with This Model";
  const submit = (model: string) => {
    pop();
    onChoose({ ...config, model });
  };
  const { handleSubmit, itemProps } = useForm<{ model: string }>({
    initialValues: {
      model:
        (vision ? initialModel : config.model) === "CLI default"
          ? ""
          : vision
            ? initialModel
            : config.model,
    },
    validation: {
      model: (value) =>
        /\s|[\p{Cc}\p{Cf}]/u.test(value?.trim() ?? "")
          ? "Enter one model ID without spaces."
          : undefined,
    },
    onSubmit: ({ model }) => submit(model.trim() || "CLI default"),
  });

  if (custom) {
    return (
      <Form
        navigationTitle="Codex CLI · One-Time Model"
        actions={
          <ActionPanel>
            <Action.SubmitForm title={actionTitle} onSubmit={handleSubmit} />
            <Action
              title="Back to Model Selection"
              onAction={() => setCustom(false)}
            />
          </ActionPanel>
        }
      >
        <Form.TextField
          title="Model ID"
          placeholder="Leave blank for the CLI default"
          {...itemProps.model}
        />
        <Form.Description
          text={
            collectionText
              ? "This model is remembered for this input type only."
              : vision
                ? "This choice is remembered for grammar images only. It does not change AI Settings."
                : "This model applies only to the current reanalysis. It does not change AI Settings."
          }
        />
      </Form>
    );
  }

  const alternate =
    initialModel === "CLI default" ? config.model : "CLI default";
  return (
    <List
      navigationTitle={
        vision
          ? "Choose Vision Model · Codex CLI"
          : collectionText
            ? "Choose Text Model · Codex CLI"
            : "Reanalyze Original Text · Codex CLI"
      }
      searchBarAccessory={providerDropdown}
      filtering={false}
      selectedItemId="cli-model"
    >
      <List.Item
        id="cli-model"
        title={initialModel === "CLI default" ? "CLI Default" : initialModel}
        accessories={
          initialModel === config.model ? [{ text: "Configured Model" }] : []
        }
        actions={
          <ActionPanel>
            <Action title={actionTitle} onAction={() => submit(initialModel)} />
            {alternate !== initialModel && (
              <Action
                title={
                  alternate === "CLI default"
                    ? "Use CLI Default"
                    : "Use Configured Model"
                }
                onAction={() => submit(alternate)}
              />
            )}
            <Action
              title="Enter Model ID"
              icon={Icon.Pencil}
              onAction={() => setCustom(true)}
            />
          </ActionPanel>
        }
      />
    </List>
  );
}

function ReanalysisCatalog({
  config,
  onChoose,
  providerDropdown,
  vision,
  collectionText,
  grammar,
}: {
  vision: boolean;
  collectionText?: boolean;
  grammar?: boolean;
  config: AIConfig;
  onChoose: (config: AIConfig) => void;
  providerDropdown?: List.Props["searchBarAccessory"];
}) {
  const abortable = useRef<AbortController>(null);
  const [refresh, setRefresh] = useState(0);
  const { data, isLoading } = usePromise(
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
      : config.model.trim();

  return (
    <ModelPicker
      models={
        configured && !models.some(({ id }) => id === configured)
          ? [{ id: configured, name: configured }, ...models]
          : models
      }
      provider={config.provider}
      initialModel={configured || undefined}
      navigationTitle={`${vision ? "Choose Vision Model" : grammar ? "Choose Grammar Model" : collectionText ? "Choose Text Model" : "Reanalyze Original Text"} · ${providers[config.provider]}`}
      actionTitle={
        collectionText
          ? "Use Model for Text"
          : vision
            ? "Use This Model for Image"
            : grammar
              ? "Use This Model for Grammar"
              : "Reanalyze with This Model"
      }
      isLoading={isLoading}
      searchBarAccessory={providerDropdown}
      extraActions={
        <Action
          title="Refresh Models"
          icon={Icon.ArrowClockwise}
          onAction={() => setRefresh((value) => value + 1)}
        />
      }
      onChoose={(model) => onChoose({ ...config, connection: "api", model })}
    />
  );
}
