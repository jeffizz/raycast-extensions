import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidateSense } from "../src/ai/core";
import { newWord } from "../src/core/model";
import {
  ignoredDuplicateKey,
  normalizedPronominalSpelling,
  potentialDuplicateGroups,
  pronominalReviewGroups,
  spellingConflicts,
} from "../src/core/headword-review";
import { Store } from "../src/core/sqlite";

const make = (word: string, pos = "v.pr.") => ({
  ...newWord(
    word,
    candidateSense({ pos, ipa: "a.mi", zh: "义项", en: "meaning" }),
  ),
  word,
});

test("pronominal review includes single candidates, plain forms, and archived spelling conflicts", () => {
  const annotated = make("apprécier (s')");
  const bare = make("apprécier");
  const target = { ...make("s’apprécier"), archived: true };
  const standalone = make("souvenir (se)");
  const archivedOnly = { ...make("laver (se)"), archived: true };
  const unrelated = make("branché,e", "adj.");
  const groups = pronominalReviewGroups([
    annotated,
    bare,
    target,
    standalone,
    archivedOnly,
    unrelated,
  ]);
  assert.deepEqual(
    groups.map((group) => group.pronominal?.target),
    ["s'apprécier", "se souvenir"],
  );
  assert.deepEqual(groups[0].entries, [annotated, target, bare]);
  assert.deepEqual(groups[1].entries, [standalone]);
  assert.deepEqual(
    spellingConflicts(groups[0].entries, annotated.id, "s'apprécier"),
    [target],
  );
  assert.deepEqual(potentialDuplicateGroups([annotated, bare]), []);
});

test("only explicit pronominal verb annotations can be renamed", () => {
  assert.equal(
    normalizedPronominalSpelling(make("apprécier (s’)")),
    "s'apprécier",
  );
  assert.equal(
    normalizedPronominalSpelling(make("souvenir (se)")),
    "se souvenir",
  );
  for (const word of [
    make("apprécier"),
    make("parler (de + inf.)"),
    make("branché,e", "adj."),
    make("souvenir (se)", "n.m."),
  ])
    assert.equal(normalizedPronominalSpelling(word), undefined);
});

test("duplicate review suggests orthographic and known variants without mixing constructions or accents", () => {
  const words = [
    ...[
      "apprécier (s')",
      "S’APPRÉCIER",
      "s'aprecier",
      "apprécier",
      "préfectoral(e)",
      "préfectoral",
      "parler (à)",
      "parler (de)",
      "trouver",
      "se trouver",
      "branche,e",
      "branché,e",
      "un ami",
      "Un  Ami",
    ].map((s) => make(s)),
    { ...make("préfectoral,e"), archived: true },
  ];
  const groups = potentialDuplicateGroups(words);
  assert.equal(groups.length, 3);
  assert.deepEqual(
    groups.find((g) => g.key === "unami")?.reason,
    "Same Spelling",
  );
  assert.equal(groups.find((g) => g.key === "préfectoral")?.entries.length, 2);
  assert.equal(
    groups.find((g) => g.key === "s'apprécier")?.reason,
    "Known Spelling Variant",
  );
  assert.equal(
    spellingConflicts(words, words[0].id, "s'apprécier")[0]?.id,
    words[1].id,
  );
  const archived = { ...words[1], archived: true };
  assert.deepEqual(
    spellingConflicts([words[0], archived], words[0].id, "s'apprécier"),
    [archived],
  );
});

test("identical headwords with different IDs are duplicates, not two senses on one entry", () => {
  const noun = make("allemand", "n.m.");
  const adjective = make("allemand", "adj.");
  const singleEntry = {
    ...noun,
    senses: [...noun.senses, ...adjective.senses],
  };
  assert.deepEqual(potentialDuplicateGroups([singleEntry]), []);
  const [group] = potentialDuplicateGroups([noun, adjective]);
  assert.equal(group.reason, "Same Spelling");
  assert.deepEqual(
    group.entries.map(({ id }) => id),
    [noun.id, adjective.id],
  );
});

test("complete variants and plain lemmas with construction annotations appear in review", () => {
  const words = [
    "décider",
    "décider (de + inf.)",
    "décider (à + inf.)",
    "fictif (ve)",
    "fictive",
    "nouveau(nouvelle)",
    "nouvelle",
    "branché,e",
    "branchée",
    "gentil(le)",
    "gentille",
    "trouver",
    "se trouver",
    "se trouver (dans)",
    "préfectoral(e)",
    "préfectorale",
  ].map((word) => make(word));
  const groups = potentialDuplicateGroups(words);
  for (const pair of [
    [0, 1],
    [0, 2],
    [3, 4],
    [5, 6],
    [7, 8],
    [9, 10],
    [12, 13],
    [14, 15],
  ]) {
    assert.ok(
      groups.some(({ entries }) =>
        pair.every((i) => entries.includes(words[i])),
      ),
      pair.join(", "),
    );
  }
  assert.ok(
    !groups.some(
      ({ entries }) => entries.includes(words[1]) && entries.includes(words[2]),
    ),
  );
  assert.ok(!groups.some(({ entries }) => entries.includes(words[11])));
  const { entries } = groups[0];
  assert.equal(
    ignoredDuplicateKey("a", entries),
    ignoredDuplicateKey("a", entries.toReversed()),
  );
  assert.notEqual(
    ignoredDuplicateKey("a", entries),
    ignoredDuplicateKey("b", entries),
  );
  assert.notEqual(
    ignoredDuplicateKey("a", entries),
    ignoredDuplicateKey("a", [
      { ...entries[0], word: "renamed" },
      ...entries.slice(1),
    ]),
  );
});

test("sense copy and archive is atomic and retains content on the original entries", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "fv-copy-senses-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const db = new Store(cwd);
  const source = make("voisin", "n.m.");
  const target = make("voisin(e)", "adj.");
  source.examples.push({
    id: "e",
    french: "Un voisin",
    translation: "",
    senseId: source.senses[0].id,
  });
  source.senses.push({ ...target.senses[0], id: make("sample").senses[0].id });
  await db.mutate((lib) => {
    lib.words.push(source, target);
  });
  const snapshot = await db.loadHeadwords();
  await assert.rejects(
    db.copySensesAndArchive(
      snapshot.libraryId,
      snapshot.revision - 1,
      source.id,
      target.id,
    ),
    /Entries changed/,
  );
  assert.equal((await db.loadWordContent(source.id)).words[0].archived, false);
  await db.copySensesAndArchive(
    snapshot.libraryId,
    snapshot.revision,
    source.id,
    target.id,
  );
  const after = await db.load();
  const archived = after.words.find((word) => word.id === source.id)!;
  const kept = after.words.find((word) => word.id === target.id)!;
  assert.equal(archived.archived, true);
  assert.deepEqual(archived.senses, source.senses);
  assert.deepEqual(archived.examples, source.examples);
  assert.deepEqual(kept.examples, []);
  assert.equal(kept.senses.length, 2);
  assert.deepEqual(kept.senses[0], target.senses[0]);
  assert.notEqual(kept.senses[1].id, source.senses[0].id);
  assert.deepEqual(
    { ...kept.senses[1], id: source.senses[0].id },
    source.senses[0],
  );
  assert.equal(after.revision, snapshot.revision + 1);
});

test("narrow SQLite reads and revision-guarded updates preserve the word ID and group", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fv-headword-review-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = new Store(root);
  const first = make("apprécier (s')");
  const second = make("aimer");
  await db.mutate((lib) => {
    lib.words.push(first, second);
    lib.groups.push({
      id: "group",
      name: "Pair",
      notes: "",
      wordIds: [first.id, second.id],
      updatedAt: first.updatedAt,
    });
  });
  const before = await db.load();
  const headwords = await db.loadHeadwords();
  assert.equal(headwords.revision, before.revision);
  assert.equal(headwords.words.length, 2);
  assert.deepEqual(Object.keys(headwords.words[0]), ["id", "word", "archived"]);
  const details = await db.loadDuplicateEntries([first.id]);
  assert.equal(details.entries[0].word.id, first.id);
  assert.equal(details.entries[0].reviewed, false);
  await db.updateWord(second.id, (word) => {
    word.mnemonic = "New cue";
  });
  await assert.rejects(
    db.updateWord(
      first.id,
      (word) => {
        word.word = "s'apprécier";
      },
      headwords.libraryId,
      headwords.revision,
    ),
    /Word changed/,
  );
  const fresh = await db.loadHeadwords();
  await db.updateWord(
    first.id,
    (word) => {
      word.word = "s'apprécier";
    },
    fresh.libraryId,
    fresh.revision,
  );
  const after = await db.load();
  const renamed = after.words.find((word) => word.id === first.id);
  assert.equal(renamed?.word, "s'apprécier");
  assert.deepEqual(renamed?.senses, first.senses);
  assert.deepEqual(after.groups, before.groups);
});
