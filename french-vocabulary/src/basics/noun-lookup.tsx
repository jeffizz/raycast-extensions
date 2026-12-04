import { useEffect, useMemo, useRef, useState } from "react";
import {
  Action,
  ActionPanel,
  Clipboard,
  environment,
  getPreferenceValues,
  getSelectedText,
  Icon,
  List,
  LocalStorage,
  showToast,
  Toast,
} from "@raycast/api";
import { playFrenchSpeech } from "./tts";
import { cachedNounTranslations, DeepLPlan } from "./nouns/deepl";
import {
  articlePhrases,
  cleanNounInput,
  linkedNouns,
  lookupNoun,
  normalize,
  preferredPhrase,
  stripArticle,
  translationForPhrase,
  translationInputs,
  NounEntry,
  NounMatch,
} from "./nouns/lexicon";

type Preferences = { deepLApiKey?: string; deepLApiPlan?: DeepLPlan };

function genderLabel(entry: NounEntry): string {
  return (
    entry.gender
      .map((gender) => (gender === "m" ? "n.m." : "n.f."))
      .join(" / ") || "n. Gender uncertain"
  );
}

function validateInput(input: string): boolean {
  const stripped = stripArticle(input);
  return (
    stripped.length > 0 &&
    stripped.length <= 60 &&
    /^[\p{L}\p{M}]+(?:['-][\p{L}\p{M}]+)*$/u.test(stripped)
  );
}

export default function Command() {
  const [matches, setMatches] = useState<NounMatch[]>([]);
  const [related, setRelated] = useState<NounEntry[]>([]);
  const [databaseError, setDatabaseError] = useState("");
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedItemId, setSelectedItemId] = useState<string | undefined>();
  const [source, setSource] = useState("Manual input");
  const [loadingInput, setLoadingInput] = useState(true);
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [translationError, setTranslationError] = useState("");
  const [translating, setTranslating] = useState(false);
  const [retry, setRetry] = useState(0);
  const hasEdited = useRef(false);
  const preferences = getPreferenceValues<Preferences>();

  useEffect(() => {
    let active = true;
    async function readInput() {
      let text: string | undefined;
      let origin = "Manual input";
      try {
        text = await getSelectedText();
        if (text?.trim()) origin = "Selected text";
      } catch {
        // The frontmost app does not expose a selection; try the clipboard.
      }
      if (!text?.trim()) {
        try {
          text = await Clipboard.readText();
          if (text?.trim()) origin = "Clipboard";
        } catch {
          // Manual input remains available.
        }
      }
      if (active) {
        if (!hasEdited.current && text?.trim()) {
          setQuery(cleanNounInput(text) ?? text.trim());
          setSource(origin);
        }
        setLoadingInput(false);
      }
    }
    void readInput();
    return () => {
      active = false;
    };
  }, []);

  const cleanQuery = cleanNounInput(query);
  const validInput = cleanQuery !== null && validateInput(cleanQuery);
  useEffect(() => {
    let active = true;
    setMatches([]);
    setRelated([]);
    setSelectedItemId(undefined);
    setDatabaseError("");
    if (!validInput) {
      setSearching(false);
      return;
    }
    setSearching(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const found = await lookupNoun(
          environment.assetsPath,
          cleanQuery!,
          controller.signal,
        );
        const counterparts = await linkedNouns(
          environment.assetsPath,
          found,
          controller.signal,
        );
        if (active) {
          const preferred = preferredPhrase(found, cleanQuery!);
          setSelectedItemId(
            preferred
              ? `match-${preferred.entry.id}-${preferred.index}`
              : undefined,
          );
          setMatches(found);
          setRelated(counterparts);
        }
      } catch (error) {
        if (active)
          setDatabaseError(
            error instanceof Error ? error.message : String(error),
          );
      } finally {
        if (active) setSearching(false);
      }
    }, 100);
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [cleanQuery, validInput]);
  const translationTexts = useMemo(
    () => [
      ...new Set(
        [...matches.map((m) => m.entry), ...related].flatMap(translationInputs),
      ),
    ],
    [matches, related],
  );
  const translationKey = JSON.stringify(translationTexts);
  const apiKey = preferences.deepLApiKey?.trim();
  const plan = preferences.deepLApiPlan ?? "free";

  useEffect(() => {
    setTranslations({});
    setTranslationError("");
    if (!translationTexts.length) {
      setTranslating(false);
      return;
    }
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setTranslating(true);
      try {
        const result = await cachedNounTranslations(
          translationTexts,
          apiKey,
          plan,
          {
            getItem: (key) => LocalStorage.getItem<string>(key),
            setItem: (key, value) => LocalStorage.setItem(key, value),
          },
          controller.signal,
        );
        if (active) setTranslations(result);
      } catch (error) {
        if (active && !controller.signal.aborted)
          setTranslationError(
            error instanceof Error ? error.message : String(error),
          );
      } finally {
        if (active) setTranslating(false);
      }
    }, 400);
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
    // translationKey represents the stable ordered list, avoiding refetches on unrelated renders.
  }, [translationKey, apiKey, plan, retry]);

  async function play(text: string) {
    try {
      await playFrenchSpeech(text);
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Playback Failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function renderEntry(entry: NounEntry, relatedEntry: boolean) {
    const phrases = articlePhrases(entry);
    const translation = translationInputs(entry)
      .map((text) => translations[text])
      .filter(Boolean)
      .join(" / ");
    const note = [
      entry.inferredLink
        ? "Inferred link"
        : relatedEntry
          ? "Gender variant"
          : "Lexicon match",
      !relatedEntry &&
      matches
        .find((match) => match.entry.id === entry.id)
        ?.matchedNumbers.join("/")
        ? `Matched form: ${matches
            .find((match) => match.entry.id === entry.id)!
            .matchedNumbers.map((n) => (n === "s" ? "Singular" : "Plural"))
            .join("/")}`
        : "",
      !relatedEntry &&
      new Set(matches.map((match) => match.entry.lemma)).size > 1
        ? "Homographs, not gender variants"
        : "",
      "Meaning and countability depend on context",
      entry.onset === "aspirated-h"
        ? "H aspiré: no elision or liaison"
        : entry.onset === "mute-h"
          ? "H muet: elision and liaison possible"
          : "",
      entry.onset === "unknown"
        ? "Initial sound uncertain: definite article uncertain"
        : "",
      entry.gender.length > 1 ? "Both genders · meaning uncertain" : "",
      ["amour", "délice"].includes(normalize(entry.lemma))
        ? "Gender and number usage uncertain"
        : "",
      translation ? `DeepL：${translation}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <List.Section
        key={`${relatedEntry ? "related" : "match"}-${entry.id}`}
        title={`${entry.lemma}  ${genderLabel(entry)}${entry.inferredLink ? " · Inferred link" : relatedEntry ? " · Related form" : ""}`}
        subtitle={note}
      >
        {phrases.length ? (
          phrases.map((phrase, index) => (
            <List.Item
              key={`${entry.id}-${phrase.text}-${index}`}
              id={`${relatedEntry ? "related" : "match"}-${entry.id}-${index}`}
              title={phrase.text}
              subtitle={phrase.description}
              accessories={
                translationForPhrase(entry, phrase, translations)
                  ? [
                      {
                        text: translationForPhrase(entry, phrase, translations),
                        tooltip: "DeepL machine translation",
                      },
                    ]
                  : []
              }
              actions={
                <ActionPanel>
                  <Action
                    title="Speak Article Phrase"
                    icon={Icon.SpeakerHigh}
                    onAction={() => play(phrase.text)}
                  />
                  <Action.CopyToClipboard
                    title="Copy Article Phrase"
                    content={phrase.text}
                    shortcut={{ modifiers: ["cmd"], key: "c" }}
                  />
                  <Action
                    title="Retry DeepL Translation"
                    icon={Icon.ArrowClockwise}
                    onAction={() => setRetry((value) => value + 1)}
                    shortcut={{ modifiers: ["cmd", "shift"], key: "r" }}
                  />
                </ActionPanel>
              }
            />
          ))
        ) : (
          <List.Item
            title={`${entry.lemma} · Article uncertain`}
            subtitle="No reliable singular or plural forms"
            icon={Icon.ExclamationMark}
          />
        )}
      </List.Section>
    );
  }

  const sourceTitle = query ? `Source: ${source}` : "Enter a French Noun";
  return (
    <List
      searchText={query}
      onSearchTextChange={(value) => {
        hasEdited.current = true;
        setSource("Manual input");
        setQuery(value);
      }}
      searchBarPlaceholder="Type a noun, or select or copy one before opening"
      navigationTitle={`Noun Lookup · ${sourceTitle}`}
      isLoading={loadingInput || searching || translating}
      filtering={false}
      selectedItemId={selectedItemId}
    >
      {databaseError ? (
        <List.EmptyView
          title="Could Not Query Offline Lexicon"
          description={databaseError}
        />
      ) : !query ? (
        <List.EmptyView
          title="Enter a French Noun"
          description="Type a noun or reopen the command after selecting or copying one."
        />
      ) : !validInput ? (
        <List.EmptyView
          title="Enter One Noun"
          description="Enter one noun with balanced parentheses. Unsupported input is not sent to DeepL."
        />
      ) : searching ? (
        <List.EmptyView title="Searching Lexicon…" />
      ) : !matches.length ? (
        <List.EmptyView
          title="Not Found in Offline Lexicon"
          description="Check spelling and accents, or try the dictionary form. This lexicon contains LeXiK noun entries."
        />
      ) : (
        <>
          {translationError && (
            <List.Section title="Chinese Translation Unavailable">
              <List.Item
                title="DeepL Translation Failed"
                subtitle={translationError}
                icon={Icon.ExclamationMark}
                actions={
                  <ActionPanel>
                    <Action
                      title="Retry"
                      onAction={() => setRetry((value) => value + 1)}
                    />
                  </ActionPanel>
                }
              />
            </List.Section>
          )}
          {matches.map(({ entry }) => renderEntry(entry, false))}
          {related.map((entry) => renderEntry(entry, true))}
        </>
      )}
    </List>
  );
}
