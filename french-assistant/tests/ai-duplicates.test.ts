import test from "node:test";
import { readFileSync } from "node:fs";
test("candidate rows use hover icons and preserve the original detail preview", () => {
  const source = readFileSync(
    new URL("../src/ai/workflow.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(!source.includes('"Add / Save"'));
  assert.ok(source.includes('tooltip: "Possible Overlap"'));
  assert.ok(source.includes('tooltip: "Already Covered"'));
  assert.ok(!source.includes("## Save Action"));
  assert.ok(source.includes("## Existing Match"));
  const family = readFileSync(
    new URL("../src/ai/family-view.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(family.includes("tooltip: linked"));
  assert.ok(!family.includes("text: linked"));
});
import assert from "node:assert/strict";
import { emptyLibrary, newWord } from "../src/core/model";
import { candidateSense, parseCandidates, instruction } from "../src/ai/core";
import {
  duplicateContext,
  candidateMatch,
  generationInput,
} from "../src/ai/duplicates";
import { saveAI } from "../src/ai/save";
const base = { pos: "n.m.", ipa: "pla", zh: "菜肴，盘", en: "dish" };
const word = () => newWord("plat", candidateSense(base));
test("discovery remains primary and mixed matched/new results are preserved", () => {
  for (const task of ["senses", "mnemonic"] as const) {
    assert.match(instruction(task), /Generation is the primary task/);
    assert.match(instruction(task), /NOT an exhaustive dictionary/);
    assert.match(instruction(task), /never for novelty/);
    assert.match(instruction(task), /every returned candidate to match/);
    assert.match(instruction(task), /correct imprecise or mixed local wording/);
  }
  const w = word();
  const senses = parseCandidates(
    JSON.stringify({
      items: [
        { ...base, match: "equivalent", existingRef: "0" },
        { ...base, pos: "adj.", zh: "平淡的", en: "flat", match: "new" },
      ],
    }),
    "senses",
  );
  assert.equal(senses.length, 2);
  assert.equal(candidateMatch(senses[1], w, "senses"), undefined);
  const c = {
    pattern: "servir un plat",
    meaning: "端上一道菜",
    en: "serve a dish",
    preposition: "",
    french: "Je sers un plat.",
    translation: "我端上一道菜。",
  };
  const collocations = parseCandidates(
    JSON.stringify({
      items: [
        { ...c, match: "equivalent", existingRef: "0" },
        { ...c, pattern: "un plat de qch", match: "new" },
      ],
    }),
    "collocations",
  );
  assert.equal(collocations.length, 2);
  assert.equal(collocations[0].existingRef, undefined);
  assert.equal(collocations[1].match, undefined);
});
test("duplicate advice references must resolve locally and exact matches remain detectable", () => {
  const w = word();
  const c = parseCandidates(
    JSON.stringify({
      items: [
        { ...base, zh: "菜肴，一盘菜", match: "equivalent", existingRef: "0" },
      ],
    }),
    "senses",
  )[0];
  assert.equal(candidateMatch(c, w, "senses")?.senseId, w.senses[0].id);
  assert.equal(candidateMatch(c, w, "senses")?.status, "equivalent");
  assert.equal(
    candidateMatch({ ...c, existingRef: "99" }, w, "senses"),
    undefined,
  );
  assert.equal(
    candidateMatch({ ...c, pos: "adj." }, w, "senses")?.status,
    "overlap",
  );
  assert.equal(
    candidateMatch({ ...c, match: "overlap" }, w, "senses")?.status,
    "overlap",
  );
  assert.equal(candidateMatch(base, w, "senses")?.status, "equivalent");
  assert.equal(
    candidateMatch({ ...c, headword: "se plat" }, w, "senses"),
    undefined,
  );
  assert.throws(() =>
    parseCandidates(
      JSON.stringify({ items: [{ ...base, match: "certain" }] }),
      "senses",
    ),
  );
});
test("sense candidates recognize known annotations without merging different constructions", () => {
  for (const [stored, lemma] of [
    ["aller (à)", "aller"],
    ["décider (de + inf.)", "décider"],
    ["fictif(ve)", "fictif"],
    ["gentil(le)", "gentil"],
    ["régulier(ère)", "régulier"],
    ["ami(s)", "ami"],
    ["ami(e)", "ami"],
    ["ami(es)", "ami"],
    ["gentil(les)", "gentil"],
    ["ami,e", "ami"],
    ["trouver(se)", "se trouver"],
    ["enfuir(s’)", "s'enfuir"],
  ]) {
    const w = { ...newWord(stored, candidateSense(base)), word: stored };
    assert.equal(
      candidateMatch({ ...base, headword: lemma }, w, "senses")?.senseId,
      w.senses[0].id,
      stored,
    );
    assert.equal(w.word, stored);
  }
  for (const [stored, candidate] of [
    ["aller (figuré)", "aller"],
    ["parler (à)", "parler (de)"],
    ["trouver(se)", "trouver"],
    ["trouver", "se trouver"],
    ["décider (de + inf.)", "decider"],
  ]) {
    const w = newWord(stored, candidateSense(base));
    assert.equal(
      candidateMatch(
        { ...base, headword: candidate, match: "equivalent", existingRef: "0" },
        w,
        "senses",
      ),
      undefined,
      stored,
    );
  }
});

test("an annotated headword with only a matching Chinese gloss is possible overlap", () => {
  const s = {
    pos: "v.i.",
    ipa: "a.le",
    zh: "适合，相配；合意",
    en: "to suit / to go well with",
  };
  const w = newWord("aller (à)", candidateSense(s));
  const match = candidateMatch(
    { ...s, en: "to suit somebody", headword: "aller" },
    w,
    "senses",
  );
  assert.equal(match?.status, "overlap");
  assert.equal(match?.senseId, w.senses[0].id);
});

test("an explicit update to an annotated pronominal word keeps its original spelling and sense ID", () => {
  const lib = emptyLibrary();
  const s = {
    pos: "v.pr.",
    ipa: "sə.tʁu.ve",
    zh: "位于",
    en: "to be situated",
  };
  const w = newWord("trouver(se)", candidateSense(s));
  lib.words.push(w);
  const id = w.senses[0].id;
  saveAI(lib, {
    word: structuredClone(w),
    spelling: w.word,
    task: "senses",
    items: [{ ...s, headword: "se trouver", en: "to be located" }],
    targets: [id],
  });
  assert.equal(lib.words.length, 1);
  assert.equal(w.word, "trouver(se)");
  assert.equal(w.senses[0].id, id);
  assert.equal(w.senses[0].en, "to be located");
});

test("duplicate context is bounded, sense-scoped and contains no notes or learning records", () => {
  const w = word();
  w.notes = "private";
  w.mnemonic = "private";
  w.examples = [
    {
      id: "e",
      senseId: w.senses[0].id,
      french: "Un plat.",
      translation: "一道菜。",
    },
    { id: "other", senseId: "other", french: "Secret", translation: "Secret" },
  ];
  const context = duplicateContext(w, "examples", w.senses[0].id);
  assert.equal(context.length, 1);
  assert.equal(context[0].ref, "0");
  assert.ok(!JSON.stringify(context).includes("private"));
  assert.ok(!JSON.stringify(context).includes("Secret"));
  assert.equal(
    candidateMatch({ french: "Un plat." }, w, "examples", w.senses[0].id)
      ?.status,
    "equivalent",
  );
  assert.equal(
    candidateMatch({ french: "Un bon plat." }, w, "examples", w.senses[0].id),
    undefined,
  );
  w.senses = Array.from({ length: 40 }, (_, i) => ({
    ...candidateSense(base),
    zh: "x".repeat(1000) + i,
  }));
  assert.equal(duplicateContext(w, "senses").length, 32);
  assert.equal(duplicateContext(w, "senses")[0].zh.length, 240);
  assert.match(instruction("collocations"), /practical core expressions/);
});

test("both prompts prioritize reusable expressions and share French pattern notation", () => {
  for (const task of ["collocations", "reading"] as const) {
    const prompt = instruction(task);
    assert.match(prompt, /common, practical core expressions/);
    assert.match(prompt, /Never pad the list/);
    assert.match(prompt, /general grammar rules/);
    assert.match(
      prompt,
      /idioms, discourse connectors and conversational formulas/,
    );
    for (const pattern of [
      "permettre qch à qn",
      "passer de qch à qch",
      "avoir du mal à + inf",
      "il vaut mieux que + subj.",
      "que + ind.",
      "en revanche",
      "ça vaut le coup",
    ]) {
      assert.ok(prompt.includes(pattern), pattern);
    }
  }
  assert.match(
    instruction("reading"),
    /at most 6 expressions actually used in the supplied text/,
  );
  assert.match(
    instruction("collocations"),
    /exactly one item for that requested expression/,
  );
});

test("expression suggestions may be empty and are limited to five per word", () => {
  const suggestions = (items: unknown[]) =>
    parseCandidates(JSON.stringify({ items }), "collocations");
  assert.deepEqual(suggestions([]), []);
  assert.throws(() => parseCandidates('{"items":[]}', "senses"));
  const items = [
    {
      pattern: "passer de qch à qch",
      meaning: "从某事转到另一事",
      en: "move from one thing to another",
    },
    {
      pattern: "il vaut mieux que + subj.",
      meaning: "最好……",
      en: "it is better that",
    },
    { pattern: "en revanche", meaning: "相反", en: "on the other hand" },
    { pattern: "ça vaut le coup", meaning: "值得", en: "it is worth it" },
    {
      pattern: "avoir du mal à + inf",
      meaning: "做某事有困难",
      en: "have difficulty doing something",
    },
  ];
  assert.deepEqual(
    suggestions(items).map((item) => item.pattern),
    items.map((item) => item.pattern),
  );
  assert.throws(() => suggestions([...items, items[0]]), /up to 5 expressions/);
});

test("example matching includes word-level entries without mixing senses", () => {
  const w = word();
  const senseId = w.senses[0].id;
  w.examples = [
    { id: "word", french: "Quel plat !", translation: "好一道菜！" },
    { id: "sense", french: "Un plat.", translation: "一道菜。", senseId },
    {
      id: "other",
      french: "Une autre phrase.",
      translation: "",
      senseId: "other",
    },
  ];
  assert.deepEqual(
    duplicateContext(w, "examples", senseId).map(({ french }) => french),
    ["Un plat.", "Quel plat !"],
  );
  assert.equal(
    candidateMatch({ french: "Quel plat !" }, w, "examples", senseId)?.status,
    "equivalent",
  );
  assert.equal(
    candidateMatch({ french: "Une autre phrase." }, w, "examples", senseId),
    undefined,
  );
});

test("usage generation input stays stable after saving, but local matches reflect current entries", () => {
  const w = word();
  const senseId = w.senses[0].id;
  const tasks = ["examples", "collocations"] as const;
  const input = (task: (typeof tasks)[number]) =>
    generationInput(w.word, w, task, senseId);
  const before = tasks.map(input);
  const example = { french: "Il sert un plat.", translation: "他端上一道菜。" };
  const collocation = { pattern: "servir qch à qn", meaning: "给某人端上某物" };
  assert.equal(candidateMatch(example, w, "examples", senseId), undefined);
  assert.equal(
    candidateMatch(collocation, w, "collocations", senseId),
    undefined,
  );
  w.examples.push({ id: "e", ...example, senseId });
  assert.deepEqual(tasks.map(input), before);
  for (const task of tasks) {
    assert.doesNotMatch(input(task), /existingContent|Il sert|servir qch/);
    assert.doesNotMatch(instruction(task), /existingContent|existingRef/);
  }
  assert.equal(
    candidateMatch(example, w, "examples", senseId)?.status,
    "equivalent",
  );
  assert.equal(
    candidateMatch(
      { ...example, french: "Il apporte un plat." },
      w,
      "examples",
      senseId,
    )?.status,
    "overlap",
  );
  assert.equal(
    candidateMatch(
      { french: "Une autre phrase.", match: "equivalent", existingRef: "0" },
      w,
      "examples",
      senseId,
    ),
    undefined,
  );
  w.senses[0].en = "meal";
  assert.notDeepEqual(tasks.map(input), before);
});

test("mnemonics compare the saved cue with exact or validated AI matches", () => {
  const w = word();
  w.mnemonic = "联想到餐桌上的盘子。";
  assert.deepEqual(duplicateContext(w, "mnemonic"), [
    { ref: "0", text: w.mnemonic },
  ]);
  assert.equal(
    candidateMatch({ text: w.mnemonic }, w, "mnemonic")?.status,
    "equivalent",
  );
  const draft = {
    text: "想象餐桌上有一盘菜。",
    match: "overlap",
    existingRef: "0",
  };
  const [parsed] = parseCandidates(
    JSON.stringify({ items: [draft] }),
    "mnemonic",
  );
  assert.equal(candidateMatch(parsed, w, "mnemonic")?.status, "overlap");
  assert.equal(
    candidateMatch({ ...parsed, existingRef: "1" }, w, "mnemonic"),
    undefined,
  );
});
