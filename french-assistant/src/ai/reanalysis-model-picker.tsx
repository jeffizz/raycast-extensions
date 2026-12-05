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

type Connection = Provider | "codex";

export function ReanalysisModelPicker({
  active,
  onChoose,
}: {
  active: AIConfig;
  onChoose: (config: AIConfig) => void;
}) {
  const [provider, setProvider] = useState<Connection>(
    active.connection === "codex" ? "codex" : active.provider,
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
        (active.connection !== "codex" && active.provider === id),
    ),
  ];
  const dropdown =
    options.length > 1 ? (
      <List.Dropdown
        tooltip="AI Connection"
        value={provider}
        onChange={(id) => {
          if (id === provider || !options.includes(id as Connection)) return;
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

  if (provider === "codex") {
    const config =
      data?.cli ?? (active.connection === "codex" ? active : undefined);
    return config ? (
      <ReanalysisCLI
        config={config}
        initialModel={switchedConnection ? "CLI default" : config.model}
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
    data?.configs[provider] ??
    (active.connection !== "codex" && active.provider === provider
      ? active
      : undefined);
  return config ? (
    <ReanalysisCatalog
      key={provider}
      config={config}
      onChoose={onChoose}
      providerDropdown={dropdown}
    />
  ) : (
    <List
      isLoading={isLoading}
      navigationTitle="Reanalyze Original Text"
      searchBarAccessory={dropdown}
    />
  );
}

function ReanalysisCLI({
  config,
  initialModel,
  onChoose,
  providerDropdown,
}: {
  config: AIConfig;
  initialModel: string;
  onChoose: (config: AIConfig) => void;
  providerDropdown?: List.Props["searchBarAccessory"];
}) {
  const { pop } = useNavigation();
  const [custom, setCustom] = useState(false);
  const submit = (model: string) => {
    pop();
    onChoose({ ...config, model });
  };
  const { handleSubmit, itemProps } = useForm<{ model: string }>({
    initialValues: {
      model: config.model === "CLI default" ? "" : config.model,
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
            <Action.SubmitForm
              title="Reanalyze with This Model"
              onSubmit={handleSubmit}
            />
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
        <Form.Description text="This model applies only to the current reanalysis. It does not change AI Settings." />
      </Form>
    );
  }

  const alternate =
    initialModel === "CLI default" ? config.model : "CLI default";
  return (
    <List
      navigationTitle="Reanalyze Original Text · Codex CLI"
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
            <Action
              title="Reanalyze with This Model"
              onAction={() => submit(initialModel)}
            />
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
}: {
  config: AIConfig;
  onChoose: (config: AIConfig) => void;
  providerDropdown?: List.Props["searchBarAccessory"];
}) {
  const abortable = useRef<AbortController>(null);
  const [refresh, setRefresh] = useState(0);
  const { data, isLoading } = usePromise(
    async (refresh: number) => {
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
  const configured = config.model.trim();

  return (
    <ModelPicker
      models={
        configured && !models.some(({ id }) => id === configured)
          ? [{ id: configured, name: configured }, ...models]
          : models
      }
      provider={config.provider}
      initialModel={configured || undefined}
      navigationTitle={`Reanalyze Original Text · ${providers[config.provider]}`}
      actionTitle="Reanalyze with This Model"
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
