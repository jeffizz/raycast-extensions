import { providers, type Provider, type Task } from "./core";
import { DEEPSEEK_VISION_MODEL } from "../grammar/draft-model";
import type { AIConfig } from "./client";

export const scopes = {
  vocabulary: [
    "AI Vocabulary",
    "Vocabulary",
    "ai-vocabulary-model-v1",
    "Add Vocabulary with AI, senses, examples, mnemonic, expressions, word family, comparisons, word and expression chat, Study and practice hints.",
  ],
  choices: [
    "AI-Assisted Questions",
    "Vocabulary",
    "ai-choices-model-v1",
    "Optional background preparation of multiple-choice questions. Choosing a model does not enable assistance.",
  ],
  reading: [
    "French Text Analysis",
    "Reading",
    "ai-reading-model-v1",
    "New and temporary analyses, sentences, excerpts, practice examples, reanalysis and Continue with AI.",
  ],
  translation: [
    "Text Translation",
    "Reading",
    "collection-text-model",
    "Add, append or replace pasted text and retranslate a sentence.",
  ],
  ocr: [
    "Text OCR",
    "Reading",
    "collection-image-model",
    "Recognize and translate images when adding, appending or replacing text. Requires vision.",
  ],
  related: [
    "Related Grammar",
    "Reading",
    "reading-grammar-model-v1",
    "Explore and regenerate grammar from a reading and add manual topics with the original excerpt.",
  ],
  grammar: [
    "Grammar Library",
    "Grammar",
    "ai-grammar-model-v1",
    "Generate from Topic, revise notes, organize categories and suggest placement.",
  ],
  images: [
    "Grammar Images",
    "Grammar",
    "grammar-image-model-v1",
    "Generate from one image, a batch item or a retained source image. Requires vision.",
  ],
} as const;
export type Scope = keyof typeof scopes;
export type Target = Scope | "global";
export type Selection = { connection: Provider | "codex"; model: string };
export const scopeIds = Object.keys(scopes) as Scope[];
export const scopeName = (id: Target) =>
  id === "global" ? "Global Default" : scopes[id][0];
export const taskScopes = {
  senses: "vocabulary",
  examples: "vocabulary",
  mnemonic: "vocabulary",
  collocations: "vocabulary",
  comparison: "vocabulary",
  family: "vocabulary",
  chat: "vocabulary",
  "multiple-choice": "choices",
  reading: "reading",
  "reading-chat": "reading",
  "collection-text": "translation",
  "collection-image": "ocr",
  "reading-grammar": "related",
  "topic-grammar": "related",
  "library-grammar": "grammar",
  "grammar-placement": "grammar",
  "grammar-taxonomy": "grammar",
  "grammar-revision": "grammar",
  "image-grammar": "images",
} as const satisfies Record<Exclude<Task, "catalog">, Scope>;
export function selectionOf(config: AIConfig): Selection {
  return {
    connection: config.connection === "codex" ? "codex" : config.provider,
    model: config.model,
  };
}
// Native dropdowns may emit the first item on mount, including a provider switch.
export function pickerConnections(
  configs: Partial<Record<Provider, AIConfig>>,
  current?: Selection["connection"],
) {
  const available = (Object.keys(providers) as Provider[]).filter((id) =>
    configs[id]?.key?.trim(),
  );
  return [
    ...new Set<Selection["connection"]>([
      current ?? available[0] ?? "codex",
      ...available,
      "codex",
    ]),
  ];
}
export function selectionLabel(s: Selection) {
  return (
    (s.connection === "codex" ? "Codex CLI" : providers[s.connection]) +
    " · " +
    s.model
  );
}
export function decodeChoice(raw?: string): Selection | undefined {
  if (raw === undefined) return;
  const v = JSON.parse(raw);
  if (
    !v ||
    typeof v.connection !== "string" ||
    (v.connection !== "codex" && !Object.hasOwn(providers, v.connection)) ||
    typeof v.model !== "string" ||
    !v.model.trim()
  )
    throw Error("Invalid saved model. Choose AI Model again.");
  return { connection: v.connection, model: v.model };
}
export function checkSelection(scope: Target, s: Selection) {
  if (
    (scope === "ocr" || scope === "images") &&
    s.connection === "deepseek" &&
    s.model !== DEEPSEEK_VISION_MODEL
  )
    throw Error("Choose a compatible vision model.");
}
export type ChoiceStorage = {
  getItem(key: string): Promise<string | undefined>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};
export function taskPreferences(storage: ChoiceStorage) {
  const read = async (scope: Scope) =>
    decodeChoice(await storage.getItem(scopes[scope][2]));
  return {
    read,
    async save(scope: Scope, selection?: Selection) {
      const key = scopes[scope][2];
      if (selection) {
        checkSelection(scope, selection);
        await storage.setItem(
          key,
          JSON.stringify({
            connection: selection.connection,
            model: selection.model,
          }),
        );
      } else await storage.removeItem(key);
    },
    async resolve(
      scope: Scope,
      global: () => Promise<AIConfig>,
      custom: (s: Selection) => Promise<AIConfig>,
    ) {
      const selection = await read(scope);
      const config = await (selection ? custom(selection) : global());
      checkSelection(scope, selectionOf(config));
      return config;
    },
  };
}
