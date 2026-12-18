import { useSyncExternalStore } from "react";
import { displayModels, type Models } from "./model-preferences";
import { type Target } from "./model-scopes";
import { usePromise } from "@raycast/utils";
import { getAPIConfig } from "./client";
export { aiTitle } from "./core";

export function useRetryProvider(enabled: boolean) {
  return usePromise(
    async () => (await getAPIConfig().catch(() => undefined))?.provider,
    [],
    { execute: enabled },
  );
}

// Share one bounded, credential-free display snapshot across mounted menus.
let snapshot: Models | undefined;
const listeners = new Set<() => void>();
let revision = 0;
export async function refreshModels() {
  const current = ++revision;
  const models = await displayModels();
  if (current === revision) {
    snapshot = models;
    listeners.forEach((notify) => notify());
  }
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) void refreshModels().catch(() => undefined);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      revision++;
      snapshot = undefined;
    }
  };
}
export function useModels() {
  return useSyncExternalStore(subscribe, () => snapshot);
}
export function useProvider(scope: Target) {
  const info = useModels()?.[scope];
  return info?.status === "Unavailable"
    ? undefined
    : info?.selection?.connection;
}
