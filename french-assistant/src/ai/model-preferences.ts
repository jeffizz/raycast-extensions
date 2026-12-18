import { resolveCodex } from "./codex-cli";
import { LocalStorage } from "@raycast/api";
import {
  getConfig,
  getCodexConfig,
  getAPIConfig,
  rememberedConfig,
  savedProviders,
  type AIConfig,
} from "./client";
import {
  type Selection,
  type Scope,
  type Target,
  taskPreferences,
  taskScopes,
  scopeIds,
  selectionOf,
  checkSelection,
} from "./model-scopes";
import {
  imagePreferences,
  type ImageSettings,
} from "../grammar/image-settings";

export const preferences = taskPreferences(LocalStorage);
// Retain the exact task selection for display even if its API key is missing.
export async function loadPicker(target: Target) {
  const [configs, api, cli, global, override] = await Promise.all([
    savedProviders(),
    getAPIConfig().catch(() => undefined),
    getCodexConfig(),
    getConfig().catch(() => undefined),
    target === "global"
      ? undefined
      : preferences.read(target).catch(() => undefined),
  ]);
  if (api && !configs[api.provider]) configs[api.provider] = api;
  const initial = override ?? (global && selectionOf(global));
  return { configs, cli, global, initial };
}
export function getScopeConfig(scope: Scope) {
  return preferences.resolve(scope, getConfig, rememberedConfig);
}
export function getTaskConfig(task: keyof typeof taskScopes) {
  return getScopeConfig(taskScopes[task]);
}
// Saving credentials should never redirect a future request to another model.
export async function saveAPIConnection(
  config: AIConfig,
  makeDefault: boolean,
) {
  const saved = await savedProviders();
  const active = await getAPIConfig().catch(() => undefined);
  if (active && !saved[active.provider]) saved[active.provider] = active;
  saved[config.provider] = config;
  await LocalStorage.setItem(
    "vocabulary-ai-providers-v1",
    JSON.stringify(saved),
  );
  if (makeDefault && config.model) await activate(config);
  else if (active?.provider === config.provider)
    await LocalStorage.setItem(
      "vocabulary-ai-config-v1",
      JSON.stringify({ provider: config.provider, model: active.model }),
    );
}
export async function saveCLIConnection(
  path: string,
  model: string,
  makeDefault: boolean,
) {
  const active = await getConfig().catch(() => undefined);
  if (!makeDefault && active?.connection === "codex")
    await LocalStorage.setItem("ai-global-cli-model-v1", active.model);
  await LocalStorage.setItem("vocabulary-codex-path-v1", path);
  await LocalStorage.setItem("vocabulary-codex-model-v1", model);
  if (makeDefault) await activate(await getCodexConfig());
}
export async function activate(config: AIConfig) {
  if (config.connection === "codex") {
    await LocalStorage.setItem("ai-global-cli-model-v1", config.model);
    await LocalStorage.setItem("vocabulary-ai-connection-v1", "codex");
  } else {
    // Older settings may have the key only in the active connection.
    const saved = await savedProviders();
    if (!saved[config.provider]) {
      saved[config.provider] = config;
      await LocalStorage.setItem(
        "vocabulary-ai-providers-v1",
        JSON.stringify(saved),
      );
    }
    await LocalStorage.setItem(
      "vocabulary-ai-config-v1",
      JSON.stringify({ provider: config.provider, model: config.model }),
    );
    await LocalStorage.setItem("vocabulary-ai-connection-v1", "api");
  }
}
export type ParameterScope = "images" | "related";
export function parameterKey(scope: ParameterScope, config: AIConfig) {
  const { connection, model } = selectionOf(config);
  return (
    (scope === "images"
      ? "grammar-image-parameters-v1:"
      : "reading-grammar-parameters-v1:") + JSON.stringify([connection, model])
  );
}
export async function loadParameters(scope: ParameterScope, config: AIConfig) {
  const raw = await LocalStorage.getItem<string>(parameterKey(scope, config));
  return imagePreferences(
    config,
    raw ? (JSON.parse(raw) as ImageSettings) : undefined,
  );
}
export type Display = {
  selection?: Selection;
  status: "Default" | "Custom" | "Unavailable" | "Not Configured" | "Global";
};
export type Models = Record<Target, Display>;
export async function displayModels() {
  const [global, api, providers] = await Promise.all([
    getConfig().catch(() => undefined),
    getAPIConfig().catch(() => undefined),
    savedProviders(),
  ]);
  const models = {} as Models;
  models.global = global
    ? { selection: selectionOf(global), status: "Global" }
    : { status: "Not Configured" };
  // Check the local executable only when a displayed choice uses CLI. No login or model requests.
  let cli: Promise<boolean> | undefined;
  const installed = () =>
    (cli ??= getCodexConfig()
      .then((c) => resolveCodex(c.cliPath))
      .then(
        () => true,
        () => false,
      ));
  if (global?.connection === "codex" && !(await installed()))
    models.global.status = "Unavailable";
  await Promise.all(
    scopeIds.map(async (scope) => {
      let selection: Selection | undefined;
      try {
        const explicit = await preferences.read(scope);
        selection = explicit ?? models.global.selection;
        if (selection) {
          checkSelection(scope, selection);
          if (selection.connection === "codex" && !(await installed()))
            throw Error("Unavailable");
          if (
            selection.connection !== "codex" &&
            !providers[selection.connection]?.key?.trim() &&
            api?.provider !== selection.connection
          )
            throw Error("Unavailable");
        }
        models[scope] = {
          selection,
          status: explicit
            ? "Custom"
            : selection
              ? "Default"
              : "Not Configured",
        };
      } catch {
        models[scope] = { selection, status: "Unavailable" };
      }
    }),
  );
  return models;
}
