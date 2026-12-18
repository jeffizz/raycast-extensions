import { Action, ActionPanel, List, useNavigation } from "@raycast/api";
import { useState, type ReactNode } from "react";
import { Provider } from "./core";
import { ModelOption, modelAssessment } from "./model-catalog";

const pricingPages: Record<Provider, string> = {
  openai: "https://developers.openai.com/api/docs/pricing",
  gemini: "https://ai.google.dev/gemini-api/docs/pricing/",
  deepseek: "https://api-docs.deepseek.com/quick_start/pricing/",
  openrouter: "https://openrouter.ai/models",
};
export function ModelPicker({
  models,
  provider,
  onChoose,
  initialModel,
  navigationTitle = "Choose Learning Model",
  actionTitle = "Use Model",
  isLoading,
  searchBarAccessory,
  extraActions,
  defaults,
  autoPop = true,
  error,
}: {
  models: ModelOption[];
  provider: Provider;
  onChoose: (id: string) => void | Promise<void>;
  initialModel?: string;
  navigationTitle?: string;
  actionTitle?: string;
  isLoading?: boolean;
  searchBarAccessory?: List.Props["searchBarAccessory"];
  extraActions?: ReactNode;
  defaults?: ReactNode;
  autoPop?: boolean;
  error?: string;
}) {
  const { pop } = useNavigation();
  const [selected, setSelected] = useState(initialModel);
  const pricing = (
    <Action.OpenInBrowser
      title="Open Official Pricing"
      url={pricingPages[provider]}
    />
  );
  return (
    <List
      navigationTitle={navigationTitle}
      isLoading={isLoading}
      selectedItemId={selected}
      onSelectionChange={
        initialModel
          ? (id) => {
              if (id) setSelected(id);
            }
          : undefined
      }
      searchBarAccessory={searchBarAccessory}
      searchBarPlaceholder={error ?? "Search catalog models…"}
      actions={
        <ActionPanel>
          {extraActions}
          {pricing}
        </ActionPanel>
      }
    >
      <List.EmptyView
        title="No Models Available"
        description="Return to settings and refresh the catalog."
      />
      {defaults}
      <List.Section
        title={
          error ?? "Local rules only · Suggestions are not compatibility tests"
        }
      >
        {[...models]
          .sort(
            (a, b) =>
              Number(b.id === initialModel) - Number(a.id === initialModel) ||
              modelAssessment(a).rank - modelAssessment(b).rank ||
              a.id.localeCompare(b.id),
          )
          .map((model) => {
            const assessment = modelAssessment(model);
            return (
              <List.Item
                key={model.id}
                id={model.id}
                title={model.id}
                accessories={[
                  ...(model.id === initialModel
                    ? [{ text: "Configured Model" }]
                    : []),
                  {
                    text: assessment.blocked
                      ? "Incompatible"
                      : assessment.recommended
                        ? "Suggested"
                        : "Unknown",
                  },
                ]}
                actions={
                  <ActionPanel>
                    {!assessment.blocked && (
                      <Action
                        title={actionTitle}
                        onAction={async () => {
                          await onChoose(model.id);
                          if (autoPop) pop();
                        }}
                      />
                    )}
                    {extraActions}
                    {pricing}
                  </ActionPanel>
                }
              />
            );
          })}
      </List.Section>
    </List>
  );
}
