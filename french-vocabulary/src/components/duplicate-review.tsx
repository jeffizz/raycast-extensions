import {
  Action,
  ActionPanel,
  Alert,
  confirmAlert,
  List,
  useNavigation,
} from "@raycast/api";
import { useLocalStorage, usePromise } from "@raycast/utils";
import { useRef, useState } from "react";
import { wordChats } from "../ai/word-chat-runtime";
import {
  ignoredDuplicateKey,
  normalizedPronominalSpelling,
  pronominalReviewGroups,
  spellingConflicts,
  type ReviewGroup,
  potentialDuplicateGroups,
  sensesToCopy,
  spellingKey,
} from "../core/headword-review";
import { md } from "../core/presentation";
import { autoBackup, report, store } from "../runtime";

import { confirmPronominalRename } from "./pronominal-normalization";

type ReviewProps = { onArchived: () => Promise<void> };

export function ReviewPotentialDuplicates(props: ReviewProps) {
  return <HeadwordReview {...props} />;
}

export function ReviewPronominalSpellings(props: ReviewProps) {
  return <HeadwordReview {...props} pronominal />;
}

function HeadwordReview({
  onArchived,
  pronominal = false,
}: ReviewProps & { pronominal?: boolean }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  const [showIgnored, setShowIgnored] = useState(false);
  const {
    value: ignored,
    setValue: setIgnored,
    isLoading: loadingIgnored,
  } = useLocalStorage<string[]>("ignored-duplicate-groups", []);
  const hidden = new Set(ignored);
  const groupId = (group: ReviewGroup) =>
    ignoredDuplicateKey(data!.libraryId, group.entries);
  const changeIgnored = async (group: ReviewGroup, hide: boolean) => {
    const id = groupId(group);
    await setIgnored(
      hide
        ? [...new Set([...(ignored ?? []), id])]
        : (ignored ?? []).filter((key) => key !== id),
    );
  };
  const { data, isLoading, revalidate } = usePromise(async () => {
    const { libraryId, words } = await store.loadHeadwords();
    return {
      libraryId,
      groups: pronominal
        ? pronominalReviewGroups(words)
        : potentialDuplicateGroups(words),
    };
  });
  const search = spellingKey(query);
  const groups = loadingIgnored
    ? []
    : (data?.groups ?? []).filter(
        (group) =>
          (pronominal || hidden.has(groupId(group)) === showIgnored) &&
          (!search ||
            (group.pronominal &&
              spellingKey(group.pronominal.target).includes(search)) ||
            group.entries.some(({ word }) =>
              spellingKey(word).includes(search),
            )),
      );
  const toggleIgnored = !pronominal && (
    <Action
      title={showIgnored ? "Show Potential Duplicates" : "Show Ignored Groups"}
      onAction={() => {
        setShowIgnored((value) => !value);
        setLimit(50);
      }}
    />
  );
  return (
    <List
      navigationTitle={
        pronominal
          ? "Review Pronominal Spellings"
          : showIgnored
            ? "Ignored Duplicate Groups"
            : "Review Potential Duplicates"
      }
      isLoading={isLoading || loadingIgnored}
      searchBarPlaceholder="Search candidate spellings…"
      filtering={false}
      onSearchTextChange={(value) => {
        setQuery(value);
        setLimit(50);
      }}
      pagination={{
        pageSize: 50,
        hasMore: limit < groups.length,
        onLoadMore: () => setLimit((n) => n + 50),
      }}
      actions={
        <ActionPanel>
          <Action
            title="Scan Again"
            onAction={() => revalidate().catch(report)}
          />
          {toggleIgnored}
        </ActionPanel>
      }
    >
      <List.EmptyView
        title={
          search
            ? "No Matching Groups"
            : data
              ? pronominal
                ? "No Annotated Pronominal Spellings"
                : showIgnored
                  ? "No Ignored Groups"
                  : "No Potential Duplicates"
              : "Duplicate Review"
        }
        description={
          pronominal
            ? "Active suffix annotations are grouped with existing prefixed and plain forms."
            : "Only active entries are listed. Nothing is archived automatically."
        }
        actions={<ActionPanel>{toggleIgnored}</ActionPanel>}
      />
      <List.Section
        title={
          groups.length +
          (pronominal
            ? " Pronominal Spelling Groups"
            : showIgnored
              ? " Ignored Groups"
              : " Potential Duplicate Groups")
        }
      >
        {groups.slice(0, limit).map((group) => (
          <List.Item
            key={groupId(group)}
            title={group.entries
              .slice(0, 3)
              .map(({ word }) => word)
              .join(" / ")}
            subtitle={
              group.pronominal
                ? "Target: " + group.pronominal.target
                : group.reason
            }
            accessories={[{ text: group.entries.length + " entries" }]}
            actions={
              <ActionPanel>
                {showIgnored ? (
                  <Action
                    title="Restore to Review"
                    onAction={() => changeIgnored(group, false).catch(report)}
                  />
                ) : (
                  <>
                    <Action.Push
                      title="Compare Entries"
                      target={
                        <CompareEntries
                          group={group}
                          libraryId={data!.libraryId}
                          onIgnore={
                            pronominal
                              ? undefined
                              : () => changeIgnored(group, true)
                          }
                          onArchived={async () => {
                            await revalidate();
                            await onArchived();
                          }}
                        />
                      }
                    />
                    {!pronominal && (
                      <Action
                        title="Ignore This Group"
                        onAction={() =>
                          changeIgnored(group, true).catch(report)
                        }
                      />
                    )}
                  </>
                )}
                {toggleIgnored}
                <Action
                  title="Scan Again"
                  onAction={() => revalidate().catch(report)}
                />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
    </List>
  );
}

function CompareEntries({
  group,
  libraryId,
  onArchived,
  onIgnore,
}: {
  group: ReviewGroup;
  libraryId: string;
  onArchived: () => Promise<void>;
  onIgnore?: () => Promise<void>;
}) {
  const { pop } = useNavigation();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const { data, isLoading, revalidate } = usePromise(async () => {
    const snapshot = await store.loadDuplicateEntries(
      group.entries.map(({ id }) => id),
    );
    if (snapshot.libraryId !== libraryId)
      throw Error("Library changed. Reopen duplicate review.");
    const active = group.pronominal
      ? snapshot.entries
      : snapshot.entries.filter(({ word }) => !word.archived);
    const expected = new Map(
      group.entries.map(({ id, archived }) => [id, archived]),
    );
    const entries =
      ignoredDuplicateKey(
        libraryId,
        active.map(({ word }) => word),
      ) === ignoredDuplicateKey(libraryId, group.entries) &&
      active.every(({ word }) => word.archived === expected.get(word.id))
        ? active
        : [];
    const chatIds = await wordChats
      .wordsWithHistory(
        libraryId,
        entries.map(({ word }) => word.id),
      )
      .catch(() => undefined);
    return { ...snapshot, entries, chatIds: chatIds && new Set(chatIds) };
  });
  const entries = data?.entries ?? [];
  const activeEntries = entries.filter(({ word }) => !word.archived);
  const forms = group.pronominal;
  const isPlain = (spelling: string) =>
    !!forms && spellingKey(spelling) === spellingKey(forms.base);
  const role = (word: { word: string; archived: boolean }) => {
    if (!forms) return "";
    const kind = isPlain(word.word)
      ? "Plain Verb"
      : spellingKey(word.word) === spellingKey(forms.target)
        ? "Prefixed Form"
        : "Suffix Annotation";
    return kind + (word.archived ? " · Archived" : "");
  };
  const targetConflicts = forms
    ? spellingConflicts(
        entries.map(({ word }) => word),
        "",
        forms.target,
      )
    : [];
  const rename = async (word: (typeof entries)[number]["word"]) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      if (!(await confirmPronominalRename(word, libraryId))) return;
      pop();
      void autoBackup();
      await onArchived();
    } catch (error) {
      await report(error);
      await revalidate().catch(() => {});
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const archive = async (
    id: string,
    spelling: string,
    revision: number,
    destination?: {
      id: string;
      spelling: string;
      count: number;
      crossesPlainVerb?: boolean;
    },
    display = spelling,
  ) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      if (
        !(await confirmAlert({
          title: destination
            ? "Copy Senses and Archive?"
            : "Archive This Entry?",
          message: destination
            ? display +
              " → " +
              destination.spelling +
              "\n\nCopy " +
              destination.count +
              " distinct senses to the destination, then archive the source. Reviews, chats, links and other content stay on their original entries. Restoring the source will not remove the copied senses." +
              (destination.crossesPlainVerb
                ? "\n\nPlain and pronominal verbs may have different meanings. Confirm that these senses belong on the destination."
                : "")
            : display +
              "\n\nThis hides only the selected entry from active vocabulary. Its content and history remain separate and can be restored from Archive.",
          primaryAction: {
            title: destination
              ? "Copy Senses and Archive"
              : "Archive This Entry",
            style: Alert.ActionStyle.Destructive,
          },
        }))
      )
        return;
      if (destination)
        await store.copySensesAndArchive(
          libraryId,
          revision,
          id,
          destination.id,
        );
      else
        await store.updateWord(
          id,
          (word) => {
            if (word.archived || word.word !== spelling)
              throw Error("Entry changed. Reload and compare again.");
            word.archived = true;
          },
          libraryId,
          revision,
        );
      pop();
      await onArchived();
      void autoBackup();
    } catch (error) {
      await report(error);
      await revalidate().catch(() => {});
    } finally {
      setBusy(false);
      lock.current = false;
    }
  };
  const comparison = entries
    .map(({ word, reviewed }, index) => {
      const details = word.senses
        .map(
          ({ pos, zh, en }) =>
            "- " + [pos, zh, en].filter(Boolean).map(md).join(" · "),
        )
        .join("\n");
      const chat = data?.chatIds
        ? data.chatIds.has(word.id)
          ? "Yes"
          : "No"
        : "Unavailable";
      return (
        "### " +
        (index + 1) +
        ". " +
        md(word.word) +
        (forms ? " · " + role(word) : "") +
        "\n\n" +
        details +
        "\n\nReviews: " +
        (reviewed ? "Yes" : "No") +
        " · Examples: " +
        word.examples.length +
        " · Family Links: " +
        (word.familyLinks?.length ?? 0) +
        " · Word Chat: " +
        chat
      );
    })
    .join("\n\n---\n\n");
  const markdown =
    "**" +
    group.reason +
    "**\n\n" +
    (forms
      ? "Target: **" +
        md(forms.target) +
        "**\n\n" +
        (targetConflicts.length
          ? "Rename blocked: the target spelling already exists. This includes archived entries.\n\n"
          : "") +
        "The plain verb is shown for comparison; it is not automatically equivalent.\n\n"
      : "") +
    comparison;
  return (
    <List
      navigationTitle={
        forms ? "Compare Pronominal Spellings" : "Compare Potential Duplicates"
      }
      isShowingDetail
      isLoading={isLoading || busy}
    >
      <List.EmptyView
        title={isLoading ? "Loading Entries" : "No Active Matches"}
        description="Go back and scan again if the library has changed."
      />
      {entries.map(({ word }, index) => (
        <List.Item
          key={word.id}
          title={index + 1 + ". " + word.word}
          subtitle={[role(word), word.senses[0]?.pos]
            .filter(Boolean)
            .join(" · ")}
          detail={<List.Item.Detail markdown={markdown} />}
          actions={
            <ActionPanel>
              <Action
                title="Reload Entries"
                onAction={() => revalidate().catch(report)}
              />
              {!busy && onIgnore && (
                <Action
                  title="Ignore This Group"
                  onAction={async () => {
                    try {
                      await onIgnore();
                      pop();
                    } catch (error) {
                      await report(error);
                    }
                  }}
                />
              )}
              {forms &&
                !word.archived &&
                !busy &&
                !targetConflicts.length &&
                normalizedPronominalSpelling(word) && (
                  <Action
                    title="Normalize Pronominal Spelling"
                    onAction={() => rename(word)}
                  />
                )}
              {data &&
                !word.archived &&
                (forms || activeEntries.length > 1) &&
                !busy && (
                  <Action
                    title="Archive This Entry"
                    onAction={() =>
                      archive(
                        word.id,
                        word.word,
                        data.revision,
                        undefined,
                        index + 1 + ". " + word.word,
                      )
                    }
                  />
                )}
              {data &&
                !word.archived &&
                !busy &&
                activeEntries.some(
                  ({ word: target }) =>
                    target.id !== word.id &&
                    sensesToCopy(word, target).length > 0,
                ) && (
                  <ActionPanel.Submenu title="Copy Senses to Another Entry and Archive This Entry">
                    {entries.map(({ word: target }, targetIndex) => {
                      if (target.archived || target.id === word.id) return null;
                      const label = targetIndex + 1 + ". " + target.word;
                      const count = sensesToCopy(word, target).length;
                      return count > 0 ? (
                        <Action
                          key={target.id}
                          title={
                            label +
                            " · " +
                            (target.senses[0]?.pos ?? "") +
                            " · " +
                            count +
                            " to copy"
                          }
                          onAction={() =>
                            archive(
                              word.id,
                              word.word,
                              data.revision,
                              {
                                id: target.id,
                                spelling: label,
                                count,
                                crossesPlainVerb:
                                  isPlain(word.word) !== isPlain(target.word),
                              },
                              index + 1 + ". " + word.word,
                            )
                          }
                        />
                      ) : null;
                    })}
                  </ActionPanel.Submenu>
                )}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
