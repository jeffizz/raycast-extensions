import { Action, ActionPanel, List, useNavigation } from "@raycast/api";
import { useMemo, useState, type ReactNode } from "react";
import { Provider } from "./core";
import { usePromise } from "@raycast/utils";
import { recentModels } from "./usage";
import type { Target } from "./model-scopes";
import { ModelOption, modelAssessment, shortlist } from "./model-catalog";

const pricingPages: Record<Provider, string> = {
  openai: "https://developers.openai.com/api/docs/pricing",
  gemini: "https://ai.google.dev/gemini-api/docs/pricing/",
  deepseek: "https://api-docs.deepseek.com/quick_start/pricing/",
  openrouter: "https://openrouter.ai/models",
};
export function ModelPicker({
  models,
  target = "global",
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
  target?: Target;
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
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const { data: used } = usePromise(recentModels, [target, provider]);
  const groups = useMemo(
    () => shortlist(models, target, initialModel, used ?? []),
    [models, target, initialModel, used],
  );
  const full = all || !!query.trim();
  const list = useMemo(
    () =>
      !full
        ? []
        : models.filter(
            (m) =>
              m.id !== initialModel &&
              (m.id + " " + m.name)
                .toLowerCase()
                .includes(query.trim().toLowerCase()),
          ),
    [full, query, models, initialModel],
  );
  const pageSize = 60;
  const toggle = (
    <Action
      title={full ? "Show Shortlist" : "Browse All Models"}
      onAction={() => {
        setAll(!full);
        setPage(0);
        setQuery("");
        setSelected(initialModel);
      }}
    />
  );
  const paging = (
    <>
      {(page + 1) * pageSize < list.length && (
        <Action title="Next Page" onAction={() => setPage(page + 1)} />
      )}
      {page > 0 && (
        <Action title="Previous Page" onAction={() => setPage(page - 1)} />
      )}
    </>
  );
  const pricing = (
    <Action.OpenInBrowser
      title="Open Official Pricing"
      url={pricingPages[provider]}
    />
  );
  const row = (model: ModelOption) => {
    const assessment = modelAssessment(model, target);
    return (
      <List.Item
        key={model.id}
        id={model.id}
        title={model.id}
        accessories={[
          {
            tooltip: assessment.reason,
            text: assessment.blocked
              ? "Incompatible"
              : assessment.recommended
                ? [assessment.tier, "Suggested"].join(" · ")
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
            {toggle}
            {paging}
            {extraActions}
            {pricing}
          </ActionPanel>
        }
      />
    );
  };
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
      filtering={false}
      searchText={query}
      onSearchTextChange={(q) => {
        setQuery(q);
        setPage(0);
      }}
      searchBarAccessory={searchBarAccessory}
      searchBarPlaceholder={error ?? "Search catalog models…"}
      actions={
        <ActionPanel>
          {toggle}
          {paging}
          {extraActions}
          {pricing}
        </ActionPanel>
      }
    >
      <List.EmptyView
        title="No Models Available"
        description="Return to settings and refresh the catalog."
      />
      {initialModel &&
        (!query ||
          initialModel.toLowerCase().includes(query.toLowerCase())) && (
          <List.Section title="Configured Model">
            {row(
              models.find((m) => m.id === initialModel) ?? {
                id: initialModel,
                name: initialModel,
              },
            )}
          </List.Section>
        )}
      {!query && defaults}
      {full ? (
        <List.Section
          title={"All Models · " + list.length + " · Page " + (page + 1)}
        >
          {list.slice(page * pageSize, (page + 1) * pageSize).map(row)}
        </List.Section>
      ) : (
        <>
          {groups.popular.length > 0 && (
            <List.Section title="Most Used · 30 Days">
              {groups.popular.map(row)}
            </List.Section>
          )}
          {groups.suggested.length > 0 && (
            <List.Section title="Recommended · Local Estimates">
              {groups.suggested.map(row)}
            </List.Section>
          )}
          {groups.fresh.length > 0 && (
            <List.Section title="New & Relevant · Not Evaluated">
              {groups.fresh.map(row)}
            </List.Section>
          )}
        </>
      )}
      <List.Section title={error}>
        <List.Item
          id="catalog-toggle"
          title={full ? "Show Shortlist" : "Browse All Models…"}
          actions={
            <ActionPanel>
              {toggle}
              {paging}
              {extraActions}
              {pricing}
            </ActionPanel>
          }
        />
      </List.Section>
    </List>
  );
}
