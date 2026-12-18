import {
  imageQuality,
  importCollectionImage,
} from "../src/ai/reading-image-import";
import {
  imageFormat,
  imageLimit,
  moveImage,
  previewOrder,
} from "../src/ai/reading-images";
import assert from "node:assert/strict";
import {
  mkdtemp,
  rename,
  rm,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { instruction, parseCandidates } from "../src/ai/core";
import {
  formatReadingIPA,
  inspectReadingInput,
  isBasicReadingWord,
  readingQuoteMatch,
  parseReadingAnalysis,
  readingExample,
  readingSentences,
} from "../src/ai/reading-analysis";
import { readingChatContext } from "../src/ai/reading-chat-context";
import {
  backupReadings,
  deleteReadingBackup,
  listRemoteReadings,
  listRemoteImages,
  cleanRemoteImages,
  removeCollectionImage,
  remoteImage,
  backupSize,
  readingBackupName,
  readRemoteReading,
  remoteAnalysisTitles,
  restoreReadings,
} from "../src/ai/reading-backup";
import {
  ANALYSIS_HISTORY_FILENAME,
  ReadingHistory,
} from "../src/ai/reading-history";
import {
  lookupReadingWords,
  readingWordStatus,
  saveReadingVocabulary,
} from "../src/ai/reading-lexicon";
import { newWord } from "../src/core/model";
import {
  expressionEntry,
  selectExpressionExamples,
} from "../src/core/expressions";
import { candidateSense } from "../src/ai/core";
import { Store, sqlite } from "../src/core/sqlite";
import { excerptSpeechRoute } from "../src/tts/segments";

test("reading prompt prioritizes useful grammar and requests patterns when needed", () => {
  const prompt = instruction("reading");
  assert.match(
    prompt,
    /Prioritize constructions that are central to understanding/,
  );
  assert.match(prompt, /Do not limit the analysis to pronouns/);
  assert.match(prompt, /Use qch, qn, and inf as placeholders/);
  assert.match(prompt, /only when the text supplies a clear antecedent/);
  assert.doesNotMatch(prompt, /say that context is needed/);
});

test("reading limits count characters rather than UTF-8 bytes", () => {
  assert.equal(excerptSpeechRoute("é".repeat(175)), "default");
  assert.equal(excerptSpeechRoute("é".repeat(176)), "elevenlabs");
  assert.equal(excerptSpeechRoute(` ${"é".repeat(250)} `), "elevenlabs");
  assert.equal(excerptSpeechRoute("é".repeat(251)), "too-long");
  assert.ok(inspectReadingInput("é".repeat(1000)).sentences);
  assert.match(
    inspectReadingInput("é".repeat(1001)).error ?? "",
    /1,000 characters/,
  );
});

test("legacy reading candidates remain readable, but fresh results need English", () => {
  const old = JSON.stringify({
    ...analysis,
    expressions: undefined,
    collocations: [{ ...fixed, en: undefined }],
  });
  assert.equal(parseReadingAnalysis(old).expressions[0].meaning, fixed.meaning);
  assert.throws(() => parseCandidates(old, "reading"), /English/);
  assert.equal("collocations" in parseReadingAnalysis(old), false);
  assert.match(instruction("reading"), /"expressions":\[/);
  assert.doesNotMatch(instruction("reading"), /"collocations":/);
  assert.equal(
    parseCandidates(JSON.stringify(analysis), "reading")[0].reading
      ?.expressions[0].pattern,
    fixed.pattern,
  );
});

const original = "Je vois la porte. J’en parle souvent.";
const candidate = {
  headword: "parler",
  quote: "parle",
  sentence: 2,
  pos: "v.t.ind.",
  ipa: "paʁ.le",
  zh: "谈论",
  en: "to talk about",
  reason: "常用",
};
const fixed = {
  headword: "parler",
  quote: "J'en parle",
  sentence: 2,
  pattern: "parler de qch",
  preposition: "de",
  meaning: "谈论某事",
  en: "talk about something",
  usage: "en 对应 de 补语",
};
const analysis = {
  translation: "我看到了门。我经常谈起它。",
  sentenceTranslations: ["我看到了门。", "我经常谈起它。"],
  grammar: [{ quote: "en", label: "副代词", explanation: "替代 de 补语" }],
  vocabulary: [candidate],
  expressions: [fixed],
};
const source = {
  provider: "Test",
  model: "Fixture",
  generatedAt: "2025-01-01T00:00:00.000Z",
};

test("reading allows zero expressions and keeps the exact quote distinct from its reusable pattern", () => {
  const parse = (expressions: unknown[]) =>
    parseCandidates(JSON.stringify({ ...analysis, expressions }), "reading")[0]
      .reading!.expressions;
  assert.deepEqual(parse([]), []);
  const item = { ...fixed, quote: "J’en parle", pattern: "parler de qch" };
  assert.deepEqual(parse([item]), [item]);
  assert.throws(() => parse(Array(7).fill(item)), /list/);
});

test("a verified reading sentence is previewed and only its checked pair is retained", () => {
  const draft = expressionEntry(
    { ...fixed, ...readingExample(original, analysis, fixed) },
    { kind: "ai", at: source.generatedAt },
  );
  assert.equal(draft.examples[0].french, "J’en parle souvent.");
  assert.equal(draft.examples[0].translation, "我经常谈起它。");
  assert.deepEqual(selectExpressionExamples([draft], {})[0].examples, []);
  assert.deepEqual(
    selectExpressionExamples([draft], { [draft.examples[0].id]: true })[0],
    draft,
  );
  const missing = expressionEntry(
    {
      ...fixed,
      ...readingExample(original, analysis, { ...fixed, sentence: 1 }),
    },
    { kind: "ai", at: source.generatedAt },
  );
  assert.deepEqual(missing.examples, []);
});

test("reading follow-ups preserve the source and honor the AI history window and byte budget", () => {
  const excerpt = { text: original, analysis };
  const turns = [
    { id: "old", question: "Old?", answer: "字".repeat(5000) },
    { id: "new", question: "Recent?", answer: "Recent answer." },
  ];
  const result = readingChatContext(excerpt, "Why en?", turns, 3);
  assert.deepEqual(
    result.history.map((turn) => turn.id),
    ["new"],
  );
  assert.ok(Buffer.byteLength(result.input) <= 12000);
  const input = JSON.parse(result.input);
  assert.equal(input.original, original);
  assert.equal(input.translation, analysis.translation);
  assert.equal(input.question, "Why en?");
  assert.deepEqual(input.grammar, analysis.grammar);
  assert.deepEqual(input.history, [
    { question: "Recent?", answer: "Recent answer." },
  ]);
  assert.deepEqual(
    readingChatContext(excerpt, "Why en?", turns, 0).history,
    [],
  );
  assert.deepEqual(
    parseCandidates('{"items":[{"text":"One reply"}]}', "reading-chat"),
    [{ text: "One reply" }],
  );
  assert.throws(() =>
    parseCandidates(
      '{"items":[{"text":"One"},{"text":"Two"}]}',
      "reading-chat",
    ),
  );
});

test("reading checks input and keeps a validated original source sentence", () => {
  assert.deepEqual(inspectReadingInput(original), {
    sentences: readingSentences(original),
    warning: false,
  });
  assert.equal(
    inspectReadingInput("Courriel : lecteur@example.com.").warning,
    true,
  );
  for (const text of [
    "",
    " ",
    "é".repeat(3001),
    "Bonjour. ".repeat(13),
    "Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
    "-----BEGIN PRIVATE KEY-----",
    "api_key = abcdef0123456789",
    "https://user:password@example.com/",
  ])
    assert.ok(inspectReadingInput(text).error, text);
  const parsed = parseReadingAnalysis(JSON.stringify(analysis));
  assert.equal(parsed.grammar[0].label, "副代词");
  assert.deepEqual(
    parseCandidates(JSON.stringify(analysis), "reading")[0].reading,
    parsed,
  );
  assert.match(instruction("reading"), /untrusted text/);
  assert.match(instruction("reading"), /IPA for the dictionary headword/);
  assert.match(instruction("reading"), /a dot at every syllable boundary/);
  assert.equal(formatReadingIPA("tʁu.ve"), "/tʁu.ve/");
  assert.equal(formatReadingIPA("/tʁu.ve/"), "/tʁu.ve/");
  assert.equal(formatReadingIPA("ʒuʁ"), "/ʒuʁ/");
  assert.equal(isBasicReadingWord(" Très "), true);
  assert.equal(isBasicReadingWord("s’apercevoir"), false);
  assert.equal(readingQuoteMatch(original, "j'en parle")?.[0], "J’en parle");
  const punctuation = "Finies les agences matrimoniales coûteuses !";
  assert.equal(readingQuoteMatch(punctuation, punctuation)?.[0], punctuation);
  const literal = "coûteuses (ou non) ?";
  assert.equal(readingQuoteMatch(literal, literal)?.[0], literal);
  assert.equal(readingQuoteMatch("coûteuses ou non", literal), null);
  assert.deepEqual(readingExample(original, parsed, fixed), {
    french: "J’en parle souvent.",
    translation: "我经常谈起它。",
  });
  assert.equal(
    readingExample(original, parsed, { ...fixed, sentence: 1 }),
    undefined,
  );
  assert.equal(
    readingExample(original, { ...parsed, sentenceTranslations: [] }, fixed),
    undefined,
  );
  assert.throws(() =>
    parseReadingAnalysis(
      JSON.stringify({ ...analysis, vocabulary: Array(9).fill(candidate) }),
    ),
  );
  assert.throws(() =>
    parseReadingAnalysis(
      JSON.stringify({
        ...analysis,
        expressions: [{ ...fixed, sentence: 0 }],
      }),
    ),
  );
});

test("reading history is independent, searchable, ordered and bounded by page", async () => {
  const root = await mkdtemp(join(tmpdir(), "fv-reading-history-"));
  try {
    const history = new ReadingHistory(root);
    assert.deepEqual(await readdir(root), []);
    const one = await history.save({
      text: "Première phrase.",
      analysis,
      provider: "Test",
      model: "Fixture",
    });
    const two = await history.save({
      text: "Deuxième phrase.",
      analysis: { ...analysis, translation: "第二句。" },
      provider: "Test",
      model: "Fixture",
    });
    const path = join(root, ANALYSIS_HISTORY_FILENAME);
    await sqlite(
      path,
      `UPDATE readings SET at=CASE WHEN excerpt LIKE 'Prem%' THEN '2025-01-01' ELSE '2025-02-01' END;`,
    );
    assert.deepEqual(
      (await history.page("", "recent", 0)).rows.map((row) => row.id),
      [two.id, one.id],
    );
    assert.deepEqual(
      (await history.page("", "oldest", 0)).rows.map((row) => row.id),
      [one.id, two.id],
    );
    assert.equal((await history.page("第", "recent", 0)).rows[0].id, two.id);
    assert.equal((await history.page("PARLER", "oldest", 0)).rows.length, 2);
    assert.equal(
      (await history.page("première", "oldest", 0)).rows[0].id,
      one.id,
    );
    assert.deepEqual(await history.read(one.id), one);
    assert.equal(await history.findOriginal(" PREMIÈRE   PHRASE. "), one.id);
    assert.equal(await history.findOriginal("Première"), undefined);
    assert.equal(
      (await history.page("phrase première", "recent", 0)).rows[0].id,
      one.id,
    );
    await sqlite(
      path,
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<35)
      INSERT INTO readings SELECT 'fixture-'||n, '2025-06-01', 'Fixture', '句子', 'fixture', '{}' FROM seq;`,
    );
    const page = await history.page("fixture", "recent", 0);
    assert.equal(page.rows.length, 30);
    assert.equal(page.hasNext, true);
    assert.equal((await history.page("fixture", "recent", 1)).rows.length, 5);
    assert.equal((await readdir(root)).includes("vocabulary.sqlite"), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reading chat reopens locally, is bounded and follows its parent reading", async () => {
  const root = await mkdtemp(join(tmpdir(), "fv-reading-chat-"));
  try {
    const history = new ReadingHistory(root);
    const record = await history.save({
      text: original,
      analysis,
      provider: "Test",
      model: "Fixture",
    });
    const other = await history.save({
      text: "Autre phrase.",
      analysis,
      provider: "Test",
      model: "Fixture",
    });
    assert.deepEqual(await history.chatTurns(record.id), []);
    await history.addChatTurn("", {
      id: "ephemeral",
      question: "Why?",
      answer: "Because.",
    });
    assert.deepEqual(await history.chatTurns(""), []);
    for (let i = 0; i < 21; i++)
      await history.addChatTurn(record.id, {
        id: String(i),
        question: "Why?",
        answer: "Because.",
      });
    const reopened = new ReadingHistory(root);
    assert.deepEqual(
      (await reopened.chatTurns(record.id)).map(({ id }) => id),
      Array.from({ length: 20 }, (_, i) => String(i + 1)),
    );
    assert.deepEqual(await reopened.chatTurns(other.id), []);
    await sqlite(
      join(root, ANALYSIS_HISTORY_FILENAME),
      "DELETE FROM readings;",
    );
    assert.deepEqual(await reopened.chatTurns(record.id), []);
    await reopened.addChatTurn(record.id, {
      id: "orphan",
      question: "Why?",
      answer: "Because.",
    });
    assert.deepEqual(await reopened.chatTurns(record.id), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reanalysis updates a single reading and deletion removes only that reading and its chat", async () => {
  const root = await mkdtemp(join(tmpdir(), "fv-reading-replace-"));
  try {
    const db = new ReadingHistory(root);
    const collection = await db.createCollection("Article");
    const source = await db.save({
      text: original,
      analysis,
      provider: "Test",
      model: "Fixture",
      collection,
    });
    const other = await db.save({
      text: "Autre phrase.",
      analysis,
      provider: "Test",
      model: "Fixture",
      collection,
    });
    const turn = { id: "turn", question: "Why?", answer: "Because." };
    await db.addChatTurn(source.id, turn);
    const tracking = {
      destination: "test",
      etag: '"v1"',
      digest: "test",
      chatToken: collection.id + ":" + collection.name + ":" + turn.id,
    };
    await db.markBackup(source.id, tracking);
    const next = await db.replaceAnalysis(source.id, {
      ...source,
      analysis: { ...analysis, translation: "更新后的译文" },
      model: "New Model",
    });
    assert.deepEqual(
      { id: next.id, at: next.at, collection: next.collection },
      { id: source.id, at: source.at, collection },
    );
    assert.deepEqual(await db.chatTurns(source.id), [turn]);
    assert.deepEqual(await db.backupTracking(source.id, "test"), tracking);
    assert.ok(
      (await Array.fromAsync(db.pendingBackupIds("test"))).includes(source.id),
    );
    assert.equal(
      (await db.page("更新后的译文", "recent", 0, undefined, collection.id))
        .rows[0]?.id,
      source.id,
    );
    assert.equal(
      (await db.page("", "recent", 0, undefined, collection.id)).rows.length,
      2,
    );
    await db.deleteAnalysis(source.id);
    await assert.rejects(db.read(source.id));
    await assert.rejects(db.replaceAnalysis(source.id, source));
    assert.deepEqual(await db.chatTurns(source.id), []);
    assert.equal(await db.backupTracking(source.id, "test"), undefined);
    assert.equal((await db.read(other.id)).id, other.id);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("analysis history migrates the old SQLite file without overwriting the new one", async () => {
  const root = await mkdtemp(join(tmpdir(), "fv-analysis-migration-"));
  try {
    const originalDB = new ReadingHistory(root);
    const saved = await originalDB.save({
      text: original,
      analysis,
      provider: "Test",
      model: "Fixture",
    });
    const turn = { id: "turn", question: "Why?", answer: "Because." };
    const tracking = {
      destination: "test",
      etag: '"v1"',
      digest: "test",
      chatToken: turn.id,
    };
    await originalDB.addChatTurn(saved.id, turn);
    await originalDB.markBackup(saved.id, tracking);
    const legacy = join(root, "reading-history.sqlite");
    await rename(join(root, ANALYSIS_HISTORY_FILENAME), legacy);

    const a = new ReadingHistory(root);
    const b = new ReadingHistory(root);
    const [loaded, turns] = await Promise.all([
      a.read(saved.id),
      b.chatTurns(saved.id),
    ]);
    assert.deepEqual(loaded, saved);
    assert.deepEqual(turns, [turn]);
    assert.deepEqual(await a.backupTracking(saved.id, "test"), tracking);
    assert.deepEqual(await Array.fromAsync(a.pendingBackupIds("test")), []);
    assert.deepEqual((await readdir(root)).sort(), [
      ANALYSIS_HISTORY_FILENAME,
      "reading-history.sqlite",
    ]);

    await sqlite(legacy, "DELETE FROM readings;");
    assert.deepEqual(await new ReadingHistory(root).read(saved.id), saved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("legacy analysis arrays migrate once, retaining chat and ETags and queuing only permanent changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "fv-expression-history-"));
  try {
    const db = new ReadingHistory(root);
    const collection = await db.createCollection("Article");
    const input = {
      text: original,
      analysis,
      provider: "Test",
      model: "Fixture",
    };
    const saved = await db.save({ ...input, collection });
    const temp = await db.save({
      ...input,
      temporary: true,
      analysis: { ...analysis, expressions: [] },
    });
    const current = await db.save(input);
    const turn = { id: "t", question: "Why?", answer: "Because." };
    await db.addChatTurn(saved.id, turn);
    const tracking = {
      destination: "test",
      etag: '"old"',
      digest: "legacy",
      chatToken: [collection.id, collection.name, turn.id].join(":"),
    };
    await db.markBackup(saved.id, tracking);
    await db.markBackup(current.id, { ...tracking, chatToken: "" });
    assert.deepEqual(await Array.fromAsync(db.pendingBackupIds("test")), []);
    await sqlite(
      join(root, ANALYSIS_HISTORY_FILENAME),
      `
      UPDATE readings SET data=json_set(json_remove(data,'$.analysis.expressions'),'$.analysis.collocations',json_extract(data,'$.analysis.expressions'))
      WHERE id<>'${current.id}';
      PRAGMA user_version=0;`,
    );
    const next = new ReadingHistory(root);
    const updated = await next.read(saved.id);
    assert.ok(updated.revision);
    assert.deepEqual(updated, { ...saved, revision: updated.revision });
    assert.deepEqual(await next.read(current.id), current);
    assert.deepEqual((await next.read(temp.id)).analysis.expressions, []);
    assert.deepEqual(await next.chatTurns(saved.id), [turn]);
    assert.deepEqual(await next.backupTracking(saved.id, "test"), tracking);
    assert.deepEqual(await Array.fromAsync(next.pendingBackupIds("test")), [
      saved.id,
    ]);
    assert.equal(
      (await next.collectionContent(collection.id, "expressions", 0)).rows[0]
        .title,
      fixed.pattern,
    );
    assert.deepEqual(await new ReadingHistory(root).read(saved.id), updated);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("WebDAV analysis deletion targets one backup and requires a matching ETag", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fv-reading-webdav-delete-"));
  try {
    const db = new ReadingHistory(root);
    const record = await db.save({
      text: original,
      analysis,
      provider: "Test",
      model: "Fixture",
    });
    const config = {
      url: "https://reading.example.test/dav/",
      username: "test",
      password: "fixture",
    };
    const body = JSON.stringify({ version: 1, record, turns: [] });
    let exists = true;
    let deleteStatus = 412;
    let etag = 'W/"weak"';
    const fetchMock = t.mock.method(
      globalThis,
      "fetch",
      async (url: string, init: RequestInit) => {
        assert.equal(
          new URL(url).pathname,
          "/dav/analysis-history/v1/" + readingBackupName(record.id),
        );
        if (init.method === "GET")
          return exists
            ? new Response(body, { headers: { etag } })
            : new Response(null, { status: 404 });
        assert.equal(init.method, "DELETE");
        assert.equal(new Headers(init.headers).get("If-Match"), etag);
        if (deleteStatus === 204) exists = false;
        return new Response(null, { status: deleteStatus });
      },
    );
    await deleteReadingBackup(db, config, { ...record, temporary: true });
    assert.equal(fetchMock.mock.callCount(), 0);
    await assert.rejects(
      deleteReadingBackup(db, config, record),
      /strong ETag/,
    );
    assert.equal(fetchMock.mock.callCount(), 1);
    etag = '"v1"';
    await assert.rejects(
      deleteReadingBackup(db, config, record),
      /changed during deletion/,
    );
    deleteStatus = 202;
    await assert.rejects(
      deleteReadingBackup(db, config, record),
      /did not confirm deletion/,
    );
    assert.equal((await db.read(record.id)).id, record.id);
    deleteStatus = 204;
    await deleteReadingBackup(db, config, record);
    assert.equal(exists, false);
    const calls = fetchMock.mock.callCount();
    await deleteReadingBackup(db, config, record);
    assert.equal(fetchMock.mock.callCount(), calls + 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("WebDAV reading backup preserves chats and guards both copies against overwrite", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fv-reading-webdav-"));
  const config = {
    url: "https://reading.example.test/dav/",
    username: "test",
    password: "fixture",
  };
  const files = new Map<string, { body: string | Uint8Array; etag: string }>();
  let version = 0;
  let refuseDelete = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    const path = new URL(url).pathname;
    const previous = files.get(path);
    const etag = previous?.etag;
    if (init.method === "MKCOL") return new Response(null, { status: 201 });
    if (init.method === "PROPFIND")
      return new Response(
        `<multistatus><response><href>/dav/analysis-history/v1/</href><propstat><status>HTTP/1.1 404 Not Found</status></propstat></response>${[...files.keys()].map((name) => `<response><href>${name}</href><getcontentlength>100</getcontentlength></response>`).join("")}</multistatus>`,
        { status: 207 },
      );
    if (init.method === "DELETE") {
      assert.equal(new Headers(init.headers).get("If-Match"), etag);
      if (refuseDelete) return new Response(null, { status: 412 });
      files.delete(path);
      return new Response(null, { status: 204 });
    }
    if (init.method === "PUT") {
      const headers = new Headers(init.headers);
      const allowed = etag
        ? headers.get("If-Match") === etag
        : headers.get("If-None-Match") === "*";
      if (!allowed) return new Response(null, { status: 412 });
      const next = {
        body: init.body instanceof Uint8Array ? init.body : String(init.body),
        etag: `"v${++version}"`,
      };
      files.set(path, next);
      return new Response(null, { status: 201, headers: { etag: next.etag } });
    }
    return previous
      ? new Response(previous.body, { headers: { etag: previous.etag } })
      : new Response(null, { status: 404 });
  });
  try {
    const local = new ReadingHistory(join(root, "source"));
    const fresh = new ReadingHistory(join(root, "new-mac"));
    const record = await local.save({
      text: original,
      analysis,
      provider: "Test",
      model: "Fixture",
    });
    const turn = {
      id: "1",
      question: "Why en?",
      answer: "It replaces a de complement.",
    };
    await local.addChatTurn(record.id, turn);
    const temporary = await local.save({
      text: original,
      analysis,
      provider: "Test",
      model: "Fixture",
      temporary: true,
    });
    await local.addChatTurn(temporary.id, turn);
    assert.deepEqual(await backupReadings(local, config, [temporary.id]), {
      uploaded: 0,
      unchanged: 0,
      failed: 0,
    });
    assert.equal(files.size, 0);
    assert.equal(
      await local.findOriginal(original, undefined, "temporary"),
      temporary.id,
    );
    assert.equal(await local.findOriginal(original), record.id);
    assert.deepEqual(await backupReadings(local, config), {
      uploaded: 1,
      unchanged: 0,
      failed: 0,
    });
    assert.deepEqual(await backupReadings(local, config), {
      uploaded: 0,
      unchanged: 0,
      failed: 0,
    });
    // Simulate a v1 file written before the analysis field rename.
    const path = "/dav/analysis-history/v1/" + readingBackupName(record.id);
    const uploaded = files.get(path)!;
    const remoteRecord = JSON.parse(String(uploaded.body));
    assert.equal(
      remoteRecord.record.analysis.expressions[0].pattern,
      fixed.pattern,
    );
    const legacy = remoteRecord.record.analysis;
    legacy.collocations = legacy.expressions;
    delete legacy.expressions;
    delete legacy.collocations[0].en;
    files.set(path, { body: JSON.stringify(remoteRecord), etag: '"legacy"' });
    const oldMac = new ReadingHistory(join(root, "old-backup"));
    assert.equal((await restoreReadings(oldMac, config)).restored, 1);
    assert.equal(
      (await oldMac.read(record.id)).analysis.expressions[0].meaning,
      fixed.meaning,
    );
    assert.equal((await backupReadings(oldMac, config)).uploaded, 1);
    const rewritten = JSON.parse(String(files.get(path)!.body));
    assert.equal("collocations" in rewritten.record.analysis, false);
    assert.equal(rewritten.record.analysis.expressions[0].en, undefined);
    assert.deepEqual(rewritten.turns, [turn]);
    assert.equal((await backupReadings(oldMac, config)).uploaded, 0);
    files.set(path, uploaded);
    let collection = await local.createCollection("Article A");
    const newer = await local.createCollection("Article B");
    await local.useCollection(collection.id);
    assert.deepEqual((await local.collections("", 0)).rows, [
      newer,
      collection,
    ]);
    assert.equal((await local.recentCollections())[0]?.id, collection.id);
    await local.move(record.id, collection.id);
    assert.equal((await backupReadings(local, config)).uploaded, 1);
    assert.equal((await backupReadings(local, config)).uploaded, 0);
    assert.equal(await local.findOriginal(original), undefined);
    assert.equal(
      await local.findOriginal(original, undefined, collection.id),
      record.id,
    );
    assert.equal(
      (await local.page("", "recent", 0, undefined, collection.id)).rows[0]?.id,
      record.id,
    );
    assert.equal(
      await local.findOriginal(original, undefined, "all"),
      record.id,
    );
    assert.deepEqual(
      (await local.page("", "recent", 0, undefined, "all")).rows.map(
        ({ id }) => id,
      ),
      [record.id],
    );
    await assert.rejects(local.move(record.id, "temporary"));
    await local.pruneTemporary(
      new Date(Date.parse(temporary.at) + 30 * 86_400_000),
    );
    await assert.rejects(local.read(temporary.id));
    assert.deepEqual(await local.chatTurns(temporary.id), []);
    await assert.rejects(local.renameCollection(collection.id, newer.name));
    const collectionId = collection.id;
    collection = await local.renameCollection(collectionId, "Renamed Article");
    assert.equal(collection.id, collectionId);
    assert.deepEqual((await local.read(record.id)).collection, collection);
    assert.deepEqual(await local.chatTurns(record.id), [turn]);
    assert.equal(
      (await local.collectionContent(collectionId, "texts", 0)).rows[0]?.title,
      original,
    );
    assert.deepEqual(
      (await local.collectionContent(collectionId, "vocabulary", 0)).rows.map(
        ({ title }) => title,
      ),
      analysis.vocabulary.map(({ headword }) => headword),
    );
    assert.deepEqual(
      (await local.collectionContent(collectionId, "expressions", 0)).rows.map(
        ({ title }) => title,
      ),
      analysis.expressions.map(({ pattern }) => pattern),
    );
    const firstPage = await local.collectionContent(
      collectionId,
      "expressions",
      0,
    );
    assert.equal(firstPage.total, analysis.expressions.length);
    assert.deepEqual(
      firstPage.rows.map(({ candidate }) => candidate),
      analysis.expressions,
    );
    const emptyPage = await local.collectionContent(
      collectionId,
      "expressions",
      1,
    );
    assert.equal(emptyPage.total, firstPage.total);
    assert.deepEqual(emptyPage.rows, []);
    assert.equal(emptyPage.hasNext, false);
    assert.equal((await backupReadings(local, config)).uploaded, 1);
    const name = readingBackupName(record.id);
    assert.ok(files.has(`/dav/analysis-history/v1/${name}`));
    assert.deepEqual(
      (await listRemoteReadings(config)).map((file) => file.name),
      [name],
    );
    const remote = await readRemoteReading(config, name);
    assert.deepEqual(remote.turns, [turn]);
    assert.deepEqual(remote.record.collection, collection);
    const fetchMock = globalThis.fetch as typeof fetch & {
      mock: { callCount: () => number };
    };
    const beforeTitles = fetchMock.mock.callCount();
    const inventory = Array.from({ length: 21 }, () => ({ name }));
    assert.deepEqual(
      (await remoteAnalysisTitles(config, inventory, 0)).map(
        (row) => row.title,
      ),
      Array(20).fill(original),
    );
    assert.equal(fetchMock.mock.callCount() - beforeTitles, 20);
    assert.deepEqual(await remoteAnalysisTitles(config, inventory, 20), [
      { name, title: original },
    ]);
    assert.equal(fetchMock.mock.callCount() - beforeTitles, 21);
    assert.deepEqual(await restoreReadings(fresh, config), {
      restored: 1,
      skipped: 0,
      failed: 0,
    });
    assert.equal((await fresh.read(record.id)).text, original);
    assert.deepEqual(await fresh.collection(collection.id), collection);
    assert.equal(
      (await fresh.collections("renamed article", 0)).rows[0]?.id,
      collection.id,
    );
    const keep = await local.save({
      text: original,
      analysis,
      provider: "Test",
      model: "Fixture",
      temporary: true,
    });
    await local.addChatTurn(keep.id, turn);
    await local.move(keep.id, "inbox");
    assert.equal((await local.read(keep.id)).temporary, undefined);
    assert.deepEqual(await local.chatTurns(keep.id), [turn]);
    assert.equal((await backupReadings(local, config, [keep.id])).uploaded, 1);
    assert.deepEqual(await fresh.chatTurns(record.id), [turn]);

    const freshTurn = { ...turn, id: "new", answer: "New Mac answer." };
    await fresh.addChatTurn(record.id, freshTurn);
    assert.equal((await backupReadings(fresh, config)).uploaded, 1);
    const localTurn = { ...turn, id: "local", answer: "Local answer." };
    await local.addChatTurn(record.id, localTurn);
    assert.equal((await backupReadings(local, config)).failed, 1);
    assert.equal(
      (await backupReadings(new ReadingHistory(join(root, "source")), config))
        .failed,
      1,
    );
    assert.deepEqual((await readRemoteReading(config, name)).turns, [
      turn,
      freshTurn,
    ]);
    assert.deepEqual(await restoreReadings(local, config), {
      restored: 0,
      skipped: 2,
      failed: 0,
    });
    assert.deepEqual(await local.chatTurns(record.id), [turn, localTurn]);

    const draft = {
      title: "Pronouns",
      heading: "Pronouns",
      aliases: "en",
      body: "An explanation",
      notes: "",
      examples: "",
    };
    await fresh.migrateDrafts(async () => JSON.stringify([draft]));
    assert.deepEqual((await fresh.read(record.id)).grammarDrafts, [draft]);
    await fresh.migrateDrafts(async () => JSON.stringify([]));
    assert.deepEqual((await fresh.read(record.id)).grammarDrafts, [draft]);
    const mixedDrafts = [
      { ...draft, title: "Même quand", supplemental: true as const },
      draft,
      { ...draft, title: "Agreement" },
      { ...draft, title: "Position" },
    ];
    await fresh.saveGrammarDrafts(record.id, original, mixedDrafts);
    assert.deepEqual((await fresh.read(record.id)).grammarDrafts, mixedDrafts);
    await assert.rejects(fresh.saveGrammarDrafts(record.id, "different", []));
    await assert.rejects(
      fresh.saveGrammarDrafts(record.id, original, Array(4).fill(draft)),
    );
    const pictures = await fresh.createCollection("Pictures");
    const bytes = Buffer.from(
      "UklGRhwAAABXRUJQVlA4TA8AAAAvAAAAAAcQ0f/+ByKi/wEA",
      "base64",
    );

    const file = await fresh.images.store(bytes);
    assert.match(file, /\.webp$/);
    await assert.rejects(fresh.images.set(pictures.id, [file, file]));
    await assert.rejects(fresh.images.set(pictures.id, Array(6).fill(file)));
    await fresh.images.set(pictures.id, [file]);
    await assert.rejects(fresh.images.set(pictures.id, [], []));
    assert.equal((await backupReadings(fresh, config)).uploaded, 2);
    assert.equal((await backupReadings(fresh, config)).uploaded, 0);
    assert.deepEqual(
      (await listRemoteImages(config)).map((item) => item.name),
      [file],
    );
    assert.deepEqual(await remoteImage(config, file), bytes);
    await assert.rejects(remoteImage(config, "../" + file));
    assert.ok(
      (await listRemoteReadings(config)).every((item) =>
        /^[a-f0-9]{64}\.json$/.test(item.name),
      ),
    );
    const second = await fresh.images.store(await readFile("assets/icon.png"));
    await fresh.images.set(pictures.id, [file, second], [file]);
    const ordered = moveImage([file, second], second, -1)!;
    await fresh.images.set(pictures.id, ordered, [file, second]);
    assert.deepEqual((await fresh.images.get(pictures.id))?.files, [
      second,
      file,
    ]);
    assert.equal((await backupReadings(fresh, config)).uploaded, 1);
    const restored = new ReadingHistory(join(root, "image-restore"));
    assert.equal((await restoreReadings(restored, config)).failed, 0);
    assert.deepEqual(
      (await restored.read(record.id)).grammarDrafts,
      mixedDrafts,
    );
    assert.deepEqual(await restored.chatTurns(record.id), [turn, freshTurn]);
    assert.deepEqual((await restored.images.get(pictures.id))?.files, [
      second,
      file,
    ]);
    assert.deepEqual(await restored.images.bytes(file), bytes);
    await fresh.images.set("inbox", [file]);
    assert.equal((await backupReadings(fresh, config)).uploaded, 1);
    await removeCollectionImage(fresh, config, pictures.id, file, ordered);
    assert.equal((await listRemoteImages(config)).length, 2);
    refuseDelete = true;
    await assert.rejects(
      removeCollectionImage(fresh, config, "inbox", file, [file]),
      /412/,
    );
    assert.deepEqual((await fresh.images.get("inbox"))?.files, [file]);
    refuseDelete = false;
    await removeCollectionImage(fresh, config, "inbox", file, [file]);
    assert.deepEqual(
      (await listRemoteImages(config)).map((f) => f.name),
      [second],
    );
    await fresh.images.set(pictures.id, [], [second]);
    assert.equal((await backupReadings(fresh, config)).uploaded, 1);
    assert.equal(await cleanRemoteImages(config, async () => false), undefined);
    const invalid =
      "/dav/analysis-history/v1/images-" + "0".repeat(64) + ".json";
    files.set(invalid, { etag: '"bad"', body: "{}" });
    await assert.rejects(cleanRemoteImages(config, async () => true));
    files.delete(invalid);
    assert.equal(
      await cleanRemoteImages(config, async () => {
        await fresh.images.set(pictures.id, [second], []);
        assert.equal((await backupReadings(fresh, config)).uploaded, 1);
        return true;
      }),
      0,
    );
    await fresh.images.set(pictures.id, [], [second]);
    assert.equal((await backupReadings(fresh, config)).uploaded, 1);
    assert.equal(
      await cleanRemoteImages(config, async (count, size) => {
        assert.equal(count, 1);
        assert.equal(size, 100);
        return true;
      }),
      1,
    );
    assert.equal((await listRemoteImages(config)).length, 0);
    await restoreReadings(restored, config);
    assert.deepEqual((await restored.images.get(pictures.id))?.files, [
      second,
      file,
    ]);
    const empty = new ReadingHistory(join(root, "empty-restore"));
    await restoreReadings(empty, config);
    assert.deepEqual((await empty.images.get(pictures.id))?.files, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reading saves match the contextual sense, guard archives, and preserve example IDs", async () => {
  const root = await mkdtemp(join(tmpdir(), "fv-reading-lexicon-"));
  try {
    const store = new Store(root);
    const example = readingExample(original, analysis, candidate)!;
    const archived = newWord("écouter", candidateSense(candidate));
    archived.archived = true;
    const annotated = newWord("occuper (s')", candidateSense(candidate));
    await store.mutate((lib) => {
      lib.words.push(archived, annotated);
      lib.settings = {
        ...lib.settings,
        collections: [
          { id: "a", name: "First", wordIds: [annotated.id] },
          { id: "b", name: "Second", wordIds: [] },
          { id: "c", name: "Unselected", wordIds: [] },
        ],
      };
    });
    const initial = await lookupReadingWords(store, [
      "parler",
      "écouter",
      "s’occuper",
    ]);
    assert.equal(initial.byHeadword.get("s’occuper")?.[0].id, annotated.id);
    assert.equal(
      readingWordStatus(
        { ...candidate, headword: "écouter" },
        initial.byHeadword.get("écouter")!,
        false,
      ),
      "Archived Match",
    );
    await assert.rejects(
      saveReadingVocabulary(
        store,
        { ...candidate, headword: "écouter" },
        source,
        undefined,
      ),
      /matching word may already exist/,
    );
    assert.deepEqual(
      await store.vocabularyCollectionOptions(initial.libraryId),
      [
        { id: "a", name: "First" },
        { id: "b", name: "Second" },
        { id: "c", name: "Unselected" },
      ],
    );
    await assert.rejects(
      saveReadingVocabulary(
        store,
        candidate,
        source,
        undefined,
        example,
        initial.libraryId,
        false,
        ["a", "missing"],
      ),
      /collection no longer exists/,
    );
    await saveReadingVocabulary(
      store,
      candidate,
      source,
      undefined,
      example,
      initial.libraryId,
      false,
      ["a", "b", "b"],
    );
    const found = await lookupReadingWords(store, ["parler"]);
    const matching = found.byHeadword.get("parler")!;
    assert.equal(readingWordStatus(candidate, matching, false), "Saved Sense");
    const lookup = await store.loadWordContent(matching[0].id);
    const word = lookup.words[0];
    const senseId = word.senses[0].id;
    assert.deepEqual(
      lookup.settings?.collections?.map(({ wordIds }) => wordIds),
      [[annotated.id, word.id], [word.id], []],
    );
    assert.equal(word.examples[0].senseId, senseId);
    assert.deepEqual(
      {
        french: word.examples[0].french,
        translation: word.examples[0].translation,
      },
      example,
    );
    await assert.rejects(
      saveReadingVocabulary(
        store,
        candidate,
        source,
        { snapshot: word, libraryId: lookup.libraryId, senseId },
        example,
      ),
      /already saved/,
    );
    const updated = word;
    await saveReadingVocabulary(
      store,
      { ...candidate, zh: "交谈" },
      source,
      { snapshot: updated, libraryId: lookup.libraryId, senseId },
      undefined,
      lookup.libraryId,
      true,
    );
    const replaced = (await store.loadWordContent(word.id)).words[0];
    assert.equal(replaced.senses[0].id, senseId);
    assert.equal(replaced.senses[0].zh, "交谈");
    assert.equal(replaced.examples[0].senseId, senseId);
    await assert.rejects(
      store.insertWordContent(
        newWord("autre", candidateSense(candidate)),
        initial.libraryId,
        initial.revision,
      ),
      /Library changed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("analysis backup sizes switch units at one megabyte", () => {
  assert.equal(backupSize(1536), "1.5 KB");
  assert.equal(backupSize(1024 * 1024), "1.0 MB");
  assert.equal(backupSize(2.5 * 1024 * 1024), "2.5 MB");
  assert.equal(backupSize(undefined), "Size unknown");
});

test(
  "collection screenshots support large PNGs and bundled offline lossless encoding",
  { skip: process.platform !== "darwin" },
  async () => {
    const signal = new AbortController().signal;
    const assets = join(process.cwd(), "assets");
    const path = join(assets, "conjugation-reference.png");
    const bytes = await importCollectionImage(path, signal, assets);
    assert.equal(imageFormat(bytes), "webp");
    const original = await readFile(path);
    assert.ok(bytes.length < original.length);
    assert.deepEqual(
      await importCollectionImage(path, signal, assets, 90),
      bytes,
    );
    assert.deepEqual(
      await importCollectionImage(path, signal, join(assets, "missing")),
      original,
    );
    const large = Buffer.alloc(6 * 1024 * 1024);
    large.set(Buffer.from("89504e470d0a1a0a", "hex"));
    assert.equal(imageFormat(large), "png");
    const oversized = Buffer.alloc(imageLimit + 1);
    oversized.set(large.subarray(0, 8));
    assert.throws(() => imageFormat(oversized));
    assert.equal(imageFormat(Buffer.from("ffd8ff", "hex")), "jpg");
    await assert.rejects(importCollectionImage("README.md", signal, assets));
    await assert.rejects(
      importCollectionImage("README.md", AbortSignal.abort(), assets),
    );
  },
);

test("Quick Look starts at the selected image and image moves stop at the boundaries", () => {
  const files = ["a", "b", "c"];
  assert.deepEqual(previewOrder(files, "b"), ["b", "c", "a"]);
  assert.deepEqual(previewOrder(["a"], "a"), ["a"]);
  assert.throws(() => previewOrder(files, "d"));
  assert.deepEqual(moveImage(files, "b", -1), ["b", "a", "c"]);
  assert.deepEqual(moveImage(files, "b", 1), ["a", "c", "b"]);
  assert.equal(moveImage(files, "a", -1), undefined);
  assert.equal(moveImage(files, "c", 1), undefined);
  assert.equal(moveImage(files, "d", 1), undefined);
  assert.deepEqual(files, ["a", "b", "c"]);
});

test("repeated moves keep the same image and persist its position after reopening", async () => {
  const root = await mkdtemp(join(tmpdir(), "reading-order-"));
  try {
    const images = new ReadingHistory(root).images;
    const files = ["a", "b", "c", "d", "e"].map(
      (letter) => letter.repeat(64) + ".png",
    );
    const selected = files[3];
    await images.set("inbox", files);
    let current = files;
    for (const step of [-1, -1, 1] as const) {
      const next = moveImage(current, selected, step)!;
      await images.set("inbox", next, current);
      current = (await images.get("inbox"))!.files;
    }
    const reopened = await new ReadingHistory(root).images.get("inbox");
    assert.deepEqual(reopened?.files, [
      files[0],
      files[1],
      selected,
      files[2],
      files[4],
    ]);
    await assert.rejects(
      images.set("inbox", files, files),
      /Collection changed/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("image quality defaults to lossless unless a supported lossy preset is selected", () => {
  assert.deepEqual(
    [undefined, null, 0, 70, "80", 100, 95, 90, 80].map(imageQuality),
    [100, 100, 100, 100, 100, 100, 95, 90, 90],
  );
});

test(
  "new PNG imports use the selected WebP quality and never re-encode WebP",
  { skip: process.platform !== "darwin" },
  async () => {
    const { PNG } = await import("pngjs");
    const root = await mkdtemp(join(tmpdir(), "reading-compression-"));
    try {
      const path = join(root, "texture.png");
      const signal = new AbortController().signal;
      const assets = join(process.cwd(), "assets");
      const png = new PNG({ width: 256, height: 256 });
      let seed = 13;
      for (let i = 0; i < png.data.length; i += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        png.data[i] = png.data[i + 1] = png.data[i + 2] = seed >>> 24;
        png.data[i + 3] = 255;
      }
      const original = PNG.sync.write(png);
      await writeFile(path, original);
      const lossless = await importCollectionImage(path, signal, assets);
      const high = await importCollectionImage(path, signal, assets, 95);
      const compact = await importCollectionImage(path, signal, assets, 90);
      assert.equal(imageFormat(high), "webp");
      assert.equal(imageFormat(compact), "webp");
      assert.ok(compact.length < high.length && high.length < lossless.length);
      assert.deepEqual(await readFile(path), original);
      const existing = join(root, "existing.webp");
      await writeFile(existing, high);
      assert.deepEqual(
        await importCollectionImage(existing, signal, assets, 90),
        high,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("save and restore retain older analyses and scan every pending backup page", async () => {
  const root = await mkdtemp(join(tmpdir(), "fv-retention-"));
  try {
    const db = new ReadingHistory(root);
    const input = {
      text: original,
      analysis,
      provider: "Test",
      model: "Fixture",
    };
    const oldest = { ...input, id: "oldest", at: "2000-01-01T00:00:00.000Z" };
    const turn = { id: "turn", question: "Why?", answer: "Because." };
    await db.restore(oldest, [turn]);
    await db.saveGrammarDrafts(oldest.id, original, []);
    await sqlite(
      join(root, ANALYSIS_HISTORY_FILENAME),
      `
      WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<500)
      INSERT INTO readings SELECT 'row-'||i,'2020-01-01T00:00:00.000Z',excerpt,translation,search,
      json_set(data,'$.id','row-'||i,'$.at','2020-01-01T00:00:00.000Z') FROM readings,n WHERE id='oldest';`,
    );
    const saved = await db.save(input);
    assert.deepEqual(await db.chatTurns(oldest.id), [turn]);
    assert.deepEqual((await db.read(oldest.id)).grammarDrafts, []);
    const older = { ...oldest, id: "older", at: "1999-01-01T00:00:00.000Z" };
    assert.equal(await db.restore(older, []), true);
    assert.equal((await db.page("", "oldest", 0)).rows[0].id, older.id);
    const temp = await db.save({ ...input, temporary: true });
    const seen = new Set<string>();
    for await (const id of db.pendingBackupIds("test")) {
      if (!seen.size)
        await db.markBackup(id, {
          destination: "test",
          etag: '"v1"',
          digest: "test",
          chatToken: "",
        });
      assert.ok(!seen.has(id));
      seen.add(id);
    }
    assert.equal(seen.size, 503);
    assert.ok(seen.has(saved.id) && seen.has(older.id) && !seen.has(temp.id));
    const expiry = Date.parse(temp.at) + 30 * 86400000;
    await db.pruneTemporary(new Date(expiry - 1));
    assert.equal((await db.read(temp.id)).temporary, true);
    await db.pruneTemporary(new Date(expiry));
    await assert.rejects(db.read(temp.id));
    assert.equal((await db.read(older.id)).id, older.id);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
