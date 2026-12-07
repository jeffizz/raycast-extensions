# French Assistant

## Grammar Library

Open **Grammar Library** to browse categories or search titles, Chinese and French aliases, rules, and examples. Each grammar note opens directly from the list and can have up to three tags of ten characters each. Use **Move to Category** on a note row to change its category without changing its ID. Use **View Hierarchy** to preview categories and notes recursively from the current category (up to 120 items). Related notes are linked without copying their contents.

Use **Generate from Image** to review one PNG or JPEG (up to 3 MiB) with Codex CLI or a vision model from a configured API connection, including DeepSeek Flash. The picker remembers the last image connection and model without changing AI Settings. Images are sent only after confirmation. **Keep a local copy of this image** is selected by default when saving an image draft; clear it to save only the note. A note with a retained source shows the image without a fixed thumbnail width and offers **Open Source Image** in the default viewer and **Regenerate from Source Image**. Regeneration creates a draft; it never replaces saved text without an explicit edit and save. Examples support tables and grouped lists.

From **Analyze French Text**, open **Review Grammar Points** to find possible local matches, review a draft, or explicitly link a permanent reading to a grammar note. Use **Generate Grammar Drafts** instead to send only the excerpt for a separate grammar-focused request and review up to three drafts. This never changes the original analysis. Grammar backups follow the extension’s WebDAV automatic backup setting and run during grammar activity. In **Dashboard → Backup & Restore → Browse Grammar Backups**, inspect remote files and sizes, back up manually, or restore the latest verified snapshot into an empty grammar library. Retained source images are included. **AI Token Usage** shows Grammar separately for new requests; previously aggregated Analysis usage is not reclassified. OCR and bulk import are not required by this workflow.

Grammar drafts use versioned JSON blocks for rules, notes, tables, and bilingual examples. Review forms offer **Edit Content** for text and cells and **Edit JSON** for the full document. The current grammar database upgrades one-section entries in place, preserving entry IDs, tags, images, and reading links. It does not import the older grammar library from its separate support directory. Add optional revision guidance when regenerating from a source, or use **Revise Grammar Note with AI** to send only the current note and instructions. **Suggest Placement** sends a compact catalog after confirmation; it never saves or moves anything automatically.

A local-first French learning extension for Raycast on macOS. Read and analyse text, manage a personal vocabulary library, look up inflections, and practise pronunciation and conjugation.

French Assistant (`french-assistant`) was formerly French Vocabulary (`french-vocabulary`). The new ID is a separate Raycast extension identity. A side-by-side installation leaves the old extension and its local data intact; it does not automatically import data, credentials, or shortcuts. To carry over a library, analysis history, or Word Chats, use the existing backup and restore workflows. Review the backup destination and restore before enabling automatic backup in the new installation. Reconfigure credentials and shortcuts separately.

## French Basics tools

Open **Browse Vocabulary → Actions → Browse Views → French Basics** for letters, numbers, dates, and times. **Noun Lookup** (offline forms, gender, and articles) and **Noun Pronounce (Selection)** (selection only) remain available from root search. They run independently of the personal vocabulary library, analysis history, and WebDAV. Noun lookup reuses the bundled read-only LeXiK database; alphabet audio plays offline, and other pronunciation uses the shared speech routing. Configure the optional DeepL key and plan in the **French Assistant** extension settings. Reconfigure shortcuts and DeepL settings when moving from the standalone extension.

Run the migrated regression suites from this directory with `for test in tests/basics/test-*.cjs; do node --max-old-space-size=100 "$test" || break; done`.

## Pronunciation tools

**Pronounce (French, Selection)** and **Pronounce (English, Selection)** only read the selection. **Pronounce (French, Clipboard)** is off by default; enable **Pronunciation Clipboard Input** to use it. Clipboard input always undergoes strict local screening, even when selection privacy checks are disabled. Checks are heuristic, not a guarantee. Pronounce accepts up to 250 characters. With a DeepL key configured, accepted text is also sent to DeepL for a Chinese translation, independently of audio playback and audio cache hits. Leave the key empty to skip translation. No translation toggle is required. Optionally set **Translation Toast Duration (Seconds)** to an integer from 3 to 30; leave it blank for Raycast’s default.

Online speech uses the configured Frdic percentage through 175 characters and ElevenLabs above 175, without provider fallback. French and English have separate voice settings. All tools use the same disk audio cache when the effective provider, language, text, and synthesis parameters match. ElevenLabs caches separately by Voice ID by default; turning that off may reuse audio from a previous voice. Cached audio is not encrypted or backed up to WebDAV. Open **Vocabulary Dashboard → Pronunciation → Clear Audio Cache** to clear it with confirmation. Re-enter DeepL settings at extension scope and reassign shortcuts when migrating; old standalone credentials and cache files are not imported.

## Verb tools

**Verb Conjugation** looks up infinitives and reverse-searches inflected forms offline (try “peut”). Under **Actions → Verb Practice**, open **Verb Practice** for the selected verb or **Verb Practice (My Verbs)** to practise a tense or participles across saved verbs. With saved verbs, Return opens **Verb Practice (My Verbs)** and ⌘Return opens **Verb Practice**. Without saved verbs, Return opens **Verb Practice**, and the My Verbs practice action is hidden. The picker still offers **Open Conjugation Table** in Actions. Use Back to return to the lookup. Initial lookup starts from selected text, then tries a short clipboard snippet. Practice does not read either again. Lookup and practice are local until an explicit pronunciation action. Alternate forms, recent lookups, practice counts, and layout preferences belong to the verb tools, not the vocabulary library or WebDAV. To bring over My Verbs, paste one infinitive per line into **Edit My Verbs**. Old history, preferences, and shortcuts are not imported.

Verb audio uses the extension's pronunciation configuration and disk cache, preparing speech separately for each provider from the same ordered conjugation phrases. It does not invoke DeepL. The read-only LeXiK verb database is separate from the noun lexicon; see [LeXiK data notice](assets/LEXiK-NOTICE.md). The bundled conjugation catalogue is tagged academie-francaise-9e. Verify catalogue, glyph and reference-image provenance and redistribution terms before publishing. Run the migrated tests with npm run test:verbs.

## Run

```sh
cd french-assistant
npm install
npm run dev
```

## Commands

- **Browse Vocabulary** — compact two-pane vocabulary, editing, filters, batch selection, pronunciation, and practice inclusion.
  - **Actions → Browse Views → Browse Collocations** — search saved structured collocations from active words, grouped by headword. In Inline Examples mode, press Return to expand, then Return again to speak. Moving to another row closes the preview. In Detail Pane mode, the selected collocation appears on the right and Return speaks the example. Switch modes from the action panel; the choice persists. The top-right dropdown sorts by recent views (default), most views, or headword. Use **Actions → Filter by Part of Speech** to show only collocations linked to a noun, verb, adjective, or adverb sense. The filter combines with search and sorting. Expanding an example or speaking it from the Detail Pane records one local view for its word; moving the selection does not count. Use Open AI Collocation Candidates to review or generate candidates with the existing AI tool.
  - **Actions → Browse Views → Browse Confusion Groups** — manually link words and compare spelling, part of speech, and translations side by side. Browse Views have independent searches and return to the same vocabulary list.
  - **Actions → Browse Views → French Basics** — look up letters, numbers, dates, and times.
- **Practice Vocabulary** — Copy Spelling, Recall Meaning, Recall Spelling, and Noun Gender, with independent FSRS schedules.
- **Vocabulary Dashboard** — statistics, SQLite WebDAV backup/restore, and library health. Under **Vocabulary Maintenance**, use **Import Vocabulary** to paste Excel TSV or CSV and review column mapping and duplicates before saving, or **Archived Vocabulary** to browse and restore archived words without losing notes or review history. The existing **Browse Vocabulary → Actions → Import Vocabulary** shortcut to the import view is also available.

## Analyze French Text

Open **Analyze French Text** to browse local history. Search history by phrase or unordered keywords, or paste a full French excerpt. Press Return on a matching row to open that saved analysis, including fuzzy matches, without calling AI. If the search finishes with no matches, Return analyzes the input. When matches exist but you want a fresh analysis of the input, use **Actions → Analyze as New**. Obvious credentials are blocked and suspected personal data requires confirmation, but the checks are not exhaustive. The default **All Analyses** scope lists and searches permanent history across collections, newest first. The scope dropdown also shows Inbox and up to five recently used collections, and remembers the selected scope. A new permanent analysis saves to the selected collection, or to Inbox in All Analyses. Press ⌘Return for **Analyze Temporarily**. Temporary analyses and their chats stay local and are cleaned up on opening the command after 30 days from creation. Both analysis modes send the text to the configured provider; neither writes to the AI generation cache.

New analyses accept up to 1,000 characters and 12 sentences; longer excerpts are rejected without truncation. On the Analysis Overview row, press Return to speak the French original. Up to 175 characters use the existing Frdic/ElevenLabs preference; 176–250 characters use ElevenLabs only. Text over 250 characters cannot be read aloud from this command. Opening an analysis does not trigger speech. From the overview, a vocabulary row, or a collocation row, use **Actions → Reanalyze Original Text** to request a fresh analysis of the same French text. The reanalysis picker starts on the active connection with its configured model selected. Switch between Codex CLI and API providers with saved keys from the connection dropdown. API providers use their model catalogs. For CLI, choose the configured model, use the CLI default, or enter a model ID manually. These choices apply only to the current request and do not change AI settings. A successful reanalysis replaces the saved result in place, preserving its collection, date, and follow-up chat. **Delete Analysis** requires confirmation. For permanent analyses, it removes the matching backup from the configured WebDAV folder before deleting the local record and chat, even when automatic backup is disabled. A missing backup is fine; a remote error or conflict keeps the local record. Without a WebDAV folder configured, or for temporary analyses, deletion is local only. Grammar notes prioritize useful constructions and include reusable patterns when pronouns, omissions, or word order obscure them.

Read the translation, grammar and pronoun references, contextual TCF study vocabulary, and fixed expressions. Review matches against the current vocabulary library before saving. Use **Actions → Browse Vocabulary** from the overview, a vocabulary row, or a collocation row to open the standard vocabulary browser. Go back to return to the same analysis and refresh its local matches. When adding a new word, optionally select one or more **Vocabulary Collections** in the review form. Leaving the field empty adds the word without collection membership. Saving the verified original sentence with a vocabulary sense is optional. Saving a collocation requires an active word, a selected sense, and a French example with its Chinese translation. Explicitly choose the verified original sentence or generate a new everyday example; generation sends the pattern and chosen sense, not the original passage. Explicit vocabulary saves follow the normal vocabulary backup settings.

From **Analysis Overview**, choose **Actions → Continue with AI**. A chat icon indicates that this reading already has replies. The chat opens with the history on the left and the latest reply on the right. Type a follow-up and press Return to send the excerpt, bounded analysis notes, your question, and the recent turns shown under **Next Request Context** to the configured AI provider. **AI History Window** defaults to 3 turns and can be reduced to 0; the excerpt is still sent. **Hide History List** shows the reply at full width. The latest 20 replies are stored locally with each saved reading and removed when that reading expires. For analyses without history, chat stays in memory only while the analysis is open. Chat never enters the AI generation cache.

Open **Analysis History** to search original text, translations, and extracted headwords, sort by date, or reopen an analysis without making another AI request. Use **Switch Collection** (⌘G) to browse and search the full collection list in reverse creation order, **New Collection** to create and select one, and **Move to Collection** to refile an analysis without switching. The command remembers the current collection; existing analyses belong to **Inbox**. Use **Sort History** to change the order. **Collection Review** in the active collection or collection picker opens originals and translations, detected collocations, or recommended vocabulary in paged lists. Each item links to its source analysis; repeated suggestions are retained in context. Use **Rename Collection** beside the Collection Review submenu to change a custom collection's name without changing its ID or membership. Review defaults to Markdown tables for vocabulary and collocations and chronological Markdown paragraphs for originals and translations. Use **⌘R** to open Collection Review and **Switch Review View** to change review types without leaving the collection. Use **Use List View** to switch layouts; the choice is remembered separately for each review type. Both layouts use the same bounded pages. **Temporary Analyses** is a separate view; **Keep in Collection** makes an entry permanent. The latest 500 permanent analyses are stored in `analysis-history.sqlite`, separate from the vocabulary database. On first use, an existing `reading-history.sqlite` is copied through SQLite, preserving analyses, chats, and backup tracking. The old file is left as a local recovery copy and is not used again.

In **Dashboard → Backup & Restore**, use **Browse Analysis History Backups** or **Restore Analysis History**. The browser displays the original French as the row title. It loads excerpts 20 at a time as you scroll, keeping up to 100 summaries in the current window. Each WebDAV file under `analysis-history/v1/` contains one saved analysis (including the original excerpt) and its saved chat turns. With automatic WebDAV backup enabled, saving an analysis or a chat reply queues that analysis for upload. Opening Analyze French Text or Dashboard also backs up pending records, including older analyses and failed uploads. Temporary analyses and their chats are excluded. Permanent collection membership is included with each analysis and restored on a new Mac. Empty collections are not backed up. WebDAV must support conditional writes and strong ETags; remote conflicts are not overwritten.

On a new Mac, configure the same WebDAV folder and run **Restore Analysis History**; restoring the vocabulary is not required. Restore imports missing records without replacing local copies and keeps the latest 500 locally. Rolling local retention does not delete remote files.

## Headword Maintenance

Dashboard → **Review Pronominal Spellings** lists explicit suffix annotations alongside any existing prefixed spelling and plain verb. **Normalize Pronominal Spelling** changes only an eligible annotated verb in place, for example `apprécier (s')` → `s'apprécier`. The same action is available in Browse and in regular Practice after revealing the answer (or during Copy Spelling). Normalizing does not grade the current question or change its queued expected answer. A prefixed spelling already in active vocabulary or Archive blocks the change. The plain verb is not automatically equivalent; review it before explicitly copying senses or archiving an entry. Dashboard → **Review Potential Duplicates** suggests active groups based on spelling and supported annotations. Compare entries, then archive one, or explicitly copy its distinct senses to a chosen destination and archive the source. Histories and other content stay on their original entries. Use **Ignore This Group** and **Show Ignored Groups → Restore to Review** for intentional variants. The review never renames or deletes words.

## Word Chat

Use **⌘⇧H** to hide or show the history list. With the list hidden, the selected reply uses the full width. **Ask a Question** brings back the input. In Dashboard, **Backup & Restore → Browse Word Chat Backups** lists backups for the current library without restoring or modifying them.

Open **AI Vocabulary → Chat About This Word** from Browse, or from the current Practice question after revealing its answer. Both entry points use the same conversation for that word. Questions and completed Markdown replies are saved automatically in a separate local SQLite file. History has no turn limit; page back to read older replies. Unanswered questions can be prepared for retry without resending automatically.

Use **Actions → AI History Window** to choose 0, 1, 3 (default), 5, 7, or 9 recent complete turns. This preference applies to all Word Chats on this Mac. The next-request section shows how many turns fit in the request budget. Opening history does not call AI. Sending uses the configured API or isolated Codex CLI connection, never an automatic fallback. Clear Chat History affects only the current conversation; it cannot retract requests already sent to a provider.

With automatic WebDAV backup enabled, chat changes are backed up independently as per-word JSON files. Opening Dashboard also retries pending Word Chat uploads automatically. On a new Mac, restore the vocabulary first, then choose **Restore Word Chats** in Dashboard; it imports missing conversations without overwriting local ones. WebDAV must support strong ETags and conditional writes. A cleared chat is backed up as an empty marker; server-managed snapshots are outside the extension’s control. Individual backup files are limited to 4 MiB; a chat above this size stays available locally. This is backup and restore, not cross-device live sync.

## AI vocabulary assistance

**Dashboard → AI Token Usage** shows a cross-channel comparison for Overall, Basic, Word Chat, Multiple Choice, and Analysis, followed by provider/model details. Analysis includes reading analysis, its follow-up chat, and examples generated from its collocation review. Basic covers other tracked AI requests. Calls with missing token data still count as calls; token shares use reported counts only. The new counters start fresh, and **Reset Usage Statistics** starts a new local tracking period without modifying vocabulary, chats, or analyses. The start date and inclusive calendar-day count appear above the table.

Configure **Dashboard → AI Settings & Keys** first. Each provider (OpenAI, Gemini, DeepSeek, OpenRouter) has one local encrypted key/model; saving activates it. Keys are excluded from library backups. Save the API key first, then select a model from the fetched catalog; manual model IDs are no longer used. JSON-mode support is required. Refresh is explicit, uses the entered key, caches model IDs locally and does not send vocabulary. A failed refresh retains the cache. Initial setup and Refresh Models only retrieve the provider catalog; they never call a generation model for analysis. The full-width picker applies local heuristic rules: suggested models first, unknown models selectable, recognized incompatible endpoints last and not selectable. Labels are not compatibility certification. Previous AI analysis caches are no longer read. Open Official Pricing links to the provider's pricing page; no prices are guessed. No vocabulary or learning records are sent. Saved learning models never change automatically. Generation supports API and Codex CLI connections with the same candidate-review contract. Connection tests are explicit paid requests using the saved configuration, not unsaved form values. No automatic retries or provider fallback occur.

In **Browse Vocabulary**, a valid short search with no exact headword in the library offers **Add Vocabulary with AI**. If there are partial matches, use **Add “…” with AI** in the selected result’s Actions. It prefills the search text without reading the clipboard. The Dashboard action remains available. Input screening is heuristic, not a guarantee of privacy. Generate Candidates sends the displayed word and selected meanings directly, without a second send confirmation; saving still requires confirmation. Existing words must use their existing AI action rather than silently creating duplicates.

Browse and regular practice expose **AI Vocabulary** for senses, examples, short unified mnemonics and sense-specific collocations/preposition patterns. Press **⌘I** in Browse or regular practice to open **AI Vocabulary**. From an AI vocabulary tool, press **⌘I** (or choose **Actions → Switch AI Vocabulary Tool**) to open another tool for the same word without returning to the word list. Switching does not save draft edits or candidate selections. Group details expose **Generate Comparison with AI**, limited to 2–6 selected words. Requests send the target spelling and meanings plus bounded task-specific existing content for comparison, never FSRS, learning history, general notes or keys belonging to another provider. OpenRouter involves downstream model providers.

**AI Vocabulary → Word Family** in Browse and Practice first shows saved sense-specific relationships (also visible in reverse). Alongside saved links it always loads AI candidates, reusing a 30-day disk cache or generating on a cache miss using only the current word and selected sense; saving links keeps the candidates visible; Find More with AI and Regenerate remain available. New headwords may be selected for creation. Existing headwords, including archived words, allow linking only, optionally to an explicitly selected sense; no senses are appended or replaced. Headword matching preserves accents and pronominal forms. Saving rechecks duplicates atomically and stores optional word JSON links with AI provenance, included in SQLite and incremental backups without new tables. No learning state or confusion groups are changed.

Candidate review shows saved senses, examples, collocations, or mnemonics alongside AI candidates. Examples and collocations show the selected sense and word-level entries. Senses and standard mnemonic generation include up to 32 relevant existing entries (fields limited to 240 characters) with temporary references in the same generation request. AI equivalent/overlap advice is validated against that snapshot; unknown references cannot suppress candidates. Covered candidates sort last and cannot be selected for addition until explicitly overridden with Treat as New. Update Existing Sense explicitly maps a candidate to the original ID; nothing updates automatically. Partial overlap remains selectable. Examples and collocations are generated without saved content, then compared locally against the current entries. Saving examples or collocations does not invalidate their generation cache. Local overlap is heuristic, not a semantic assessment. Word Family continues using local headword/link checks, never semantic matching or whole-library uploads.

Candidate selection defaults to none. Return selects/deselects; Actions edit candidate fields, map each replacement to an existing sense (preserving ID and grammatical metadata), choose an optional Collection, or append/replace text. Saving requires a second confirmation. Duplicate mappings and stale content are rejected. Examples retain an optional sense reference. Mnemonics and collocations use separate optional word JSON fields, leaving Notes unchanged; group comparisons append/replace group Notes. These content changes join normal SQLite/incremental backups without schema migration and never grade cards. Practice keeps its current question snapshot; re-entry reads updated content.

**AI Vocabulary → Mnemonic** chooses 1–2 very short Chinese cues from morphology, word family, semantic links, words similar in spelling, sound, or meaning, or known anecdotes. Mnemonics omit usage examples and do not use web search. The prompt labels folklore or disputed origins and forbids invented stories and source URLs. Results are unverified.

Requests have 60-second timeouts, cancellation, 12,000-character input and 200 KB response limits, and at most 8 candidates of bounded length. The disk cache is keyed by task/input/provider/model/prompt version, keeps standard generation results for up to seven days / 30 files. Word Family has a separate 30-day / 300-file cache, and Examples and Collocations together have their own 30-day / 300-file cache. It contains generated content, not credentials; it is local and not backed up. Regenerate explicitly makes another paid request. No live provider request is part of automated testing. IPA syllabification, meanings and historical accuracy remain human-review responsibilities.

AI-created or replaced senses record source, provider, model and generation time; newly imported senses record Import. Unknown legacy provenance is not inferred. Gender provenance remains separate.

New collocations are independent records in optional word.collocationEntries, each with a stable ID, sense reference, pattern, meaning, optional preposition, example, translation, source and creation time. Selected entries are deduplicated by sense and normalized pattern. Legacy Markdown collocations and Notes are preserved unchanged; both formats are displayed and backed up. No new SQLite table is required.

Dashboard → AI Token Usage shows local totals by provider and model, starting with this update. Generation, catalog analysis, tests and regeneration are counted using reported input/output usage; Gemini thought output is included when reported. Missing usage is labeled unknown, not assumed zero. Local cache hits add no tokens. This is not billing reconciliation and cannot recover historical usage.

### Codex CLI connection

In **Dashboard → AI Settings & Keys → Codex CLI**, use **Check and Activate Codex CLI**. Installation and ChatGPT login are checked without inference; install and log in using the official CLI beforehand. API configuration is retained separately. Switch back through **Use API Connection**. No credentials are read or copied by extension code, and API-key login is rejected for the CLI path.

A recent CLI supporting `--ignore-user-config`, `--ignore-rules`, `--ephemeral` and JSON events is required (local preflight checked 0.169.0). Each request has a new temporary workspace, minimal/workspace-only read permissions, command-network access disabled, user config/rules/AGENTS instructions disabled, and shell/apps/plugins/hooks/browser/multi-agent tools disabled. Model operations still require Codex's network connection. No shell command string or vocabulary in process arguments is used: input goes through stdin. API-key environment variables are not inherited. Configured user models/providers are deliberately ignored. Leave Model (Optional) empty to use the CLI's built-in default, or enter an exact model ID to pass through --model. The choice persists locally, separates cached results and usage by model, and never silently falls back when unavailable. CLI/admin behavior may change across versions; incompatible configurations fail rather than relaxing permissions.

Tasks time out after 120 seconds; cancellation terminates the process group and temporary workspaces are removed after exit. Output is bounded to 1 MB before the shared candidate validation. Tool-operation events reject the result. The CLI never receives the vocabulary database path or writes vocabulary itself. Subscription usage is not unlimited or a fixed credit charge. Source-search mode remains API-only. Catalog analysis and API connection tests remain explicitly API operations.

Failed CLI generation exposes **Retry with API**; it requires confirmation of the stored API provider/model and does not change the default connection. Caches are separated by connection; Regenerate bypasses them. Dashboard usage has a separate `codex-cli` group based on CLI-reported tokens, not a subscription balance or API bill. Offline tests cover fake process execution, environment filtering, login status on stderr, UTF-8 transport, candidate validation, timeout and cancellation; no real inference is run by tests.

## Collections

Collections are named word lists, separate from Confusion Groups. A word may belong to multiple collections without copying vocabulary or creating new FSRS cards. Rename or delete them through **Browse / Practice → Actions → Manage Collections**. Renaming preserves the collection ID and membership; deletion removes only the collection.

In Import Preview, use the **Import Collection** dropdown to select a collection or choose **Choose or Create Collection…**. The destination is saved with the import-review draft. Successful import adds every imported word head, including exact duplicates, Keep Existing and merged rows. Collection membership and imported changes commit together; conflicts must still be resolved first. Creating a collection explicitly saves an empty collection even if import is later cancelled.

Browse supports **Filters → Collection** and **Actions → Collection**. Existing sorting, both layouts, searching, and Copy Spelling operate within the selected collection. Add/remove the current word or the deduplicated selection using collection Actions. These do not change global practice inclusion or familiarity. Processing progress is separately scoped to each collection; switching collections pauses processing.

**Practice → Actions → Practice Source** opens combined Browse-style filters: Collections (multiple selections match any), Part of Speech and Familiarity (All / No Status / Fuzzy / Know). All conditions intersect and are saved independently per mode in library settings and backups. The old Fuzzy Only / Know Only choices are read compatibly. Collection selection is now inside Practice Source rather than a separate Action. Missing/deleted collections match no words until another collection is chosen. Browse and Practice share the same word-level POS/familiarity predicate, including legacy Unknown as Fuzzy.

Due dates, shared per-mode daily limits and global exclusions still apply; archived or practice-excluded words cannot be enabled by source filters. New sessions use the current filters; Resume retains its captured queue and order. Resumable sessions are scoped by collection and skip removed members on reopening. Browse Copy Spelling uses its Browse results instead of saved Practice Source filters. Collections and membership are included in full SQLite backups and logical increments. No database schema migration is needed.

## Browsing

The dropdown selects **Recently Used** (default), **Import Order**, **Import Order (Reverse)**, **A → Z**, or **Random**. Random order remains stable until Shuffle Again. Recently Used considers edits, review answers, and viewing a word for approximately half a second. Viewing is persisted without making the list jump under the cursor; only reopening the command applies a new activity order. Edits and refreshes update content without moving existing words; newly imported words appear after the captured order.

The list shows only the first POS. **List Part of Speech** selects Right (default), Below Word, or Hidden. One status slot combines familiarity and practice: orange question mark = Fuzzy, green check = Know; a blue ring means included in practice. Included words without familiarity show only an empty blue ring. Legacy Don't Know records appear as Fuzzy. A separate blue check at the left marks temporary batch selection, not familiarity.

The top-right dropdown also offers **Recent Mistakes (7 Days)**: words with a recall error in the seven-day interval ending at the latest recorded recall error, newest error first. This is not anchored to today, so an inactive week does not empty the view. Copy errors and correct attempts do not move the interval. Existing search and filters still apply.

Details use compact POS / translation / translation lines, with a divider only between senses, without EN/CN prefixes. **Translation Display** selects Chinese First (default), English First, Chinese Only, or English Only for details, Senses, comparisons, and practice. Missing translations are omitted; a fully empty sense shows a dash. Notes/examples are user-authored and are not automatically translated or filtered by language. Status symbols share one compact SVG accessory. IPA is hidden by default; Show IPA is available as an action. **Manage Senses** edits the original IPA, POS, translations, noun gender, and number. A sense is one analysis/translation under a word, such as tableau = painting versus tableau = chart. Notes support Markdown; examples are individually editable and pronounceable. Both translation fields remain editable even in a single-language display mode.

### One-hand shortcuts

| Shortcut | Browse action                                                           |
| -------- | ----------------------------------------------------------------------- |
| ⌘B       | Speak word, then un/une/des mnemonic phrases                            |
| ⌘S       | Find similar words                                                      |
| ⌘E       | Edit word and notes                                                     |
| ⌘D       | Open Frdic dictionary                                                   |
| ⌘T       | Add/remove word from practice; if a selection exists, add the selection |
| ⌘X       | Select/deselect the current word                                        |
| ⇧⌘X      | Select all filtered words                                               |
| ⇧⌘T      | Remove Selection from Practice                                          |
| ⇧⌘C      | Clear Selection                                                         |
| Return   | Speak without changing selection                                        |
| ⌘G       | Add to a confusion group                                                |
| ⇧⌘G      | Add selected words to a group                                           |
| ⌘1 / ⌘2  | Mark Fuzzy / Know (top-level actions)                                   |
| ⌘F       | Filters                                                                 |
| ⌘R       | Refresh                                                                 |

Batch selection uses check icons within the current Browse session. In **Actions → Selection**, choose **Set Range Start** on the first word, then **Select Range to Here** on the last word. This replaces the selection with the inclusive range in the current sorted and filtered results, in either direction, including words beyond the rendered page. Multiple sense rows select their shared word only once. If sorting or result membership changes, set the start again; stale ranges are rejected rather than silently selecting different words. Clear Selection also clears the range start. Selection itself does not edit vocabulary.

Selected words support collection membership, practice exclusion, archive/restore, confusion groups and **Mark Selection Fuzzy / Mark Selection Know / Clear Selection Familiarity**. Bulk familiarity updates are transactional, do not change FSRS or practice flags, and clear the selection after success. Existing single-word familiarity shortcuts continue to act on the current word.

## Performance and Unicode fixes

The old nested SQLite JSON-aggregation load took about 33 seconds on the actual 1,366-word library; plain-row transactional loading now measured about 43 ms (data loading only, not an end-to-end UI benchmark). Browse initially renders 80 rows and only the selected word gets a detail/action tree. Normal word edits use a targeted row transaction, rather than generating writes for the entire library. Browse currently loads review history to compute the recent-error window; the database benchmark above measures the lighter history-free loading path, not the current full Browse command.

SQLite stdout is decoded after concatenating binary chunks, fixing split UTF-8 sequences. Previously persisted replacement characters cannot be reversed without original text. Reimport original rows to repair uniquely matched damaged translation/IPA fields while retaining word/sense IDs, notes, and review history. Import preview shows a repaired count. Never reset the library to repair two fields.

## Import

Large previews load vocabulary without review history, clone only touched words, memoize calculations, and render only the selected conflict detail. Conflict and word pages contain at most 50 items each. Resolving a conflict saves the decision locally before advancing to the next unresolved row (across pages); after the last one, selection moves to the summary. Repeated decisions can reveal new conflicts in later rows; all must still be resolved before import.

The latest review draft (input rows, mapping and decisions) is saved in local SQLite metadata, not WebDAV backups. Reopen **Vocabulary Dashboard → Vocabulary Maintenance → Import Vocabulary** and choose **Resume Import Review** after exiting or a command crash. Starting a different preview replaces this single draft; a changed library can invalidate old decisions and require review again. Successful import clears the draft. This cannot recover choices lost before draft saving was introduced.

Conflict shortcuts: **⌘1 Keep Existing**, **⌘2 Update Existing**, **⌘3 Add as New Sense**, **⌘4 Merge Fields**. When several existing senses match, Update asks for a target and Merge provides a target picker; neither silently picks one for saving.

**Merge Fields** offers Existing, Incoming, and (for Chinese/English) **Combine Both: Existing First / Incoming First**, with live result previews. Combined translations are separated by a semicolon and space (`; `); empty or identical complete values are not repeated. Existing values are the defaults; explicitly selecting an empty Incoming field clears that field. This preserves one sense and its ID/learning references, rather than merging two already-stored senses.

Import Preview flags likely duplicates when the same spelling/POS shares a translation after punctuation, spacing and usage-marker normalization. Each flagged row requires an explicit **Keep Existing**, **Update Existing Sense**, or **Add as New Sense** decision. Incoming and existing fields are shown together; multiple candidates can be targeted individually. Keep is the safe first action but is not silently accepted. Unresolved rows block confirmation. Updates retain IDs and learning references and replace only non-empty imported lexical fields. Clearly different meanings remain separate, and exact duplicates are skipped. Decisions are revalidated against current data at commit time; changed conflicts require reopening the preview.

Paste five columns in any order: French word, POS, IPA, English, Chinese. Headers have English/French/Chinese aliases. Without a header the French/English assignment is a suggestion that must be confirmed. Quoted multiline cells, escaped quotes, TSV, and CSV are supported.

The supplied `tests/sample.tsv` has 28 rows → 27 word heads and 28 meanings. The two tableau rows retain distinct meanings. chinois(e) and Chinois(e) remain distinct. Original IPA and spelling annotations are preserved. The sample is not automatically loaded into the real library.

Accents and capitalization are significant for identity; search ignores them. Exact lexical duplicates are skipped. Different translations/POS remain separate meanings. Missing fields are filled only when another populated translation matches and there are no conflicting populated fields. New words are automatically included in practice. Reimport does not undo an explicit exclusion.

## Confusion groups and comparisons

Similarity score:

```text
min(1, 0.5 × bigram Dice + 0.5 × normalized Levenshtein similarity
       + 0.15 if one normalized word contains the other)
```

Automatic candidates below **50%** are hidden. Explicit manual group connections are retained regardless of score. There is no semantic/IPA-neighbour model.

From Similar Words use **Link Any Word Manually** even when there are no suggestions, or use ⌘G in Browse. Group members are freely selectable from the entire library. Names automatically use member spellings (e.g. demain · matin · main); names can be customized. **Browse Group Members** and related-group details open the same full-width list by default, one sense per row. Return speaks the selected word without advancing. Show/Hide English Meanings is remembered locally and respects Translation Display (English Only hides the toggle). Move Word Up/Down moves all senses together; Sort A–Z and Use Library Order save the resulting member order in the group's existing wordIds array. Saved ordering is per group, survives reopening and full/incremental backups, and never reorders the library. Titles matching the current comma-space or legacy middle-dot member spelling sequence are regenerated in the saved order using comma-space; custom titles remain unchanged. Title and order updates commit together without changing notes. These are explicit reorder operations, not continuously reapplied sort modes. View Comparison Table opens a generated comparison in saved order; View Group Notes opens only the group's Markdown notes. The list and comparison table do not display group notes. Ordering uses a guarded group-row transaction without loading review history.

## Pronunciation and annotation cleanup

Stored spelling is unchanged. Speech and spelling practice automatically remove parenthetical/bracket annotations and everything after the first comma, including full-width Chinese punctuation:

- reposer(se) → reposer
- curieux,se → curieux
- sculpteur(trice) → sculpteur
- ancien(ne) → ancien

No manual pronunciation form is required. An optional override remains for unusual cases.

Nouns are spoken once alone, then with **un/une** (or des for plural forms); le/la/les phrases are not spoken. Unknown or ambiguous gender is not guessed. The bundled LeXiK noun extract can fill unambiguous gender/onset data but does not overwrite user/import gender or provide translations. Generated indefinite phrases are mnemonic aids; mass nouns or special usages can use a phrase override.

Word and article phrases are requested together, not downloaded separately. Frdic separates segments with sentence punctuation plus Tab, following the french-pronounce conjugation formatter's boundary technique. Eleven v3/v4/v4 Turbo use sentence boundaries plus [short pause], without extra paragraph breaks; known legacy v2 models use a 0.8-second SSML break. Unknown model IDs use punctuation and paragraph boundaries without assumed tag support. Single-segment requests remain unchanged. Only segment boundaries are separated: liaison inside un ami remains normal. Pauses generated by TTS are not a guaranteed acoustic duration or isolation; test the chosen voice/model. Combined audio gets a separate cache identity, so old individual clips are not reused as combined speech.

ElevenLabs pause references: [official pause/SSML compatibility](https://elevenlabs.io/docs/help-center/technical/do-pauses-and-ssml-phoneme-tags-work-with-the-api), [official audio-tag pause guide](https://elevenlabs.io/blog/how-to-add-pauses-in-ai-voiceover).

### Pronunciation providers

- Frdic uses anonymous `/api/v2/speech/speakweb` requests, with French language and Base64-encoded text using the service's `QYN` text prefix (not an account token).
- Frdic requires no account token, speech authorization mode, voice, or speed setting. ElevenLabs has its own keys and synthesis preferences.
- HTTPS audio redirects are handled with an upper bound; insecure redirects are rejected. The Frdic referer is not forwarded across origins.
- Downloads have a 20 MB limit and audio validation. HTTP/network/non-audio errors never include response bodies.
- The local cache is keyed by anonymous endpoint version and text. Dashboard → Pronunciation → Clear Audio Cache removes it.

All pronunciation uses weighted random Frdic / ElevenLabs selection, before cache lookup. **Frdic Probability (%)** is 0–100 (default 100 for backward compatibility); ElevenLabs gets the remainder. The ratio is probabilistic per pronunciation sequence, not an exact quota. A word and its article phrases use one provider/voice and one combined synthesis payload (key retries may still issue further attempts). Random mode never falls back across providers.

Use **Vocabulary Dashboard → Pronunciation → Manage ElevenLabs Keys** to add authorized keys in this extension's encrypted Raycast LocalStorage. Keys and local usage are independent of french-pronounce and excluded from SQLite/WebDAV exports. Active keys are selected by weight; authentication errors and exhausted credits mark keys Invalid until manually reactivated. Other failures are recorded; another eligible key may be tried once, without switching providers. Cache hits do not consume API requests.

Configure French voice IDs, model and synthesis parameters in extension preferences. Voice IDs are selected randomly with separate caches; effective request settings/model also separate cache entries. The existing Frdic cache remains usable. Clear Audio Cache clears both providers. ElevenLabs requests send pronunciation text and a key only to api.elevenlabs.io, reject redirects, time out after 25 seconds and validate bounded MP3 responses. API requests can consume credits. Manual and automatic practice speech share this route. Real playback and account/model/voice compatibility need acceptance testing.

## Practice

Regular practice Actions include **Add to Confusion Group**. Search the full library by word or meaning, independently of Practice Source, and select one or more words with Return. **Choose Group** opens a searchable group list. **Create New Group** displays the selected words joined with comma-space. Choose an existing group to merge directly; its title is regenerated from all merged members joined with comma-space. Member IDs and displayed words are deduplicated, and existing group notes and identity are preserved. The current question is always included; memberships are deduplicated. Archived words are hidden by default and can be included from Actions. Saving returns to the mounted practice session without changing its input, reveal state, queue, familiarity, eligibility or FSRS. Group changes use normal SQLite backup handling. The search renders up to 80 matching words; refine the query to find more specific matches.

Recall Meaning provides **Enable / Disable Update Familiarity from Rating** in session Actions. This local preference persists and defaults to Off. When enabled, Again/Hard marks Fuzzy and resets the success streak. Unmarked words become Know on their first Good/Easy; Fuzzy (including legacy Unknown) needs two consecutive Good/Easy ratings to become Know. Know remains Know on success. A single optional word JSON field stores only 0/1 (absence means 0), persists across sessions, and travels through full SQLite and incremental backups without a schema migration. Manual familiarity actions reset it; normal meaning ratings while the link is off also reset it. Other modes and reinforcement do not count. Existing backups remain readable and do not need replacement. The global word familiarity and normal FSRS review commit in the same SQLite transaction, with immediate icon updates across sense rows. This never adds an extra review, changes another mode's FSRS, or retroactively changes earlier answers. Reinforcement choices and manual familiarity edits do not trigger this link. The active queue stays fixed; new sessions apply updated familiarity filters.

All four regular practice modes offer **Manage Current Word** actions: Mark Fuzzy, Mark Know, Archive Word and Remove from Practice. Copy Spelling retains ⌘1 / ⌘2; recall modes use ⌘⇧1 / ⌘⇧2 so rating and gender shortcuts remain unchanged. Archive uses ⌘⇧A and exclusion uses ⌘T. These edit the word globally without adding FSRS reviews. Familiarity edits keep the current question and queue order; archive/exclusion advances without grading and skips any later senses of that word. Both layouts immediately refresh existing familiarity icons (no familiarity symbol for Unmarked), and archived rows show the archive icon. Reinforcement questions keep their separate answer controls.

Recall Meaning offers **Actions → Multiple Choice Settings**. Again queues 0–3 questions (default 2); Hard queues 0–2 (default 1). An explicitly disabled legacy setting stays off. Setting both counts to zero clears the pending queue and disables insertion. A new Again or Hard rating replaces that word's pending task rather than adding to it. Each question matures after a single random draw of 2–7 completed normal questions, including repeats. At least three normal questions separate multiple-choice appearances. Mature questions wait in order; the count drops after each answer regardless of correctness. After the final normal question, a choice can appear only if already eligible. Otherwise pending tasks retain their sampled delays across Recall Meaning sessions. Multiple-choice answers do not update FSRS.

**AI-Assisted Questions** in Multiple Choice Settings is off by default. When enabled, pending questions are prepared automatically in the background with the configured API or Codex connection. There is at most one concurrent request and up to two requests per open practice session. Each request handles one question, with up to twelve existing candidates and a 2,400-byte vocabulary payload. AI chooses numbered picks and may suggest up to two easily confused French headwords per request. Up to five valid suggestions per target and language can accumulate, with newer suggestions taking priority. Suggestions require an unambiguous existing local match and are considered only when preparing a later question; option text is always the existing library gloss. Unready or invalid cached picks fall back to local choices without waiting for the network. The small on-disk cache stores only sense references and fingerprints: prepared picks expire 30 days after preparation and hints can be reused for up to 90 days after the entry was written. The cache keeps up to 256 entries and evicts the least recently used entries first. Reusing valid picks refreshes eviction order without extending their lifetime. The cache is local and not included in WebDAV backups. Disabling AI stops preparation and bypasses AI picks. Dashboard → AI Usage reports Multiple Choice input/output separately as a subset of overall usage. Missing usage is unknown, not zero.

Choice questions suspend spelling input and use ⌘1–4 for A–D. If the answer sense has a saved example, press ⌘H or choose **Show Example Hint** to show and select one French sentence above option A. Press Return on the hint to speak it without submitting an answer. Each question starts with the hint hidden. After answering, the displayed hint also shows its translation. Feedback identifies the correct answer and each option's French word; Continue advances without recording an FSRS review or daily usage. Reinforcement always uses the same full-width list, regardless of normal practice layout. Initial focus is on the question header, not an answer. Before answering, Return on the question header pronounces the word without submitting. After answering, Return resumes practice; Speak Word is still available from Actions. After deliberately selecting an option, Return submits that option; ⌘1–4 and Actions also submit explicitly. Mouse clicks and arrow keys only move selection and never submit an answer. Option rows appear only after the question header is initially selected, preventing automatic answer submission during mounting. After feedback, Continue returns to the original practice layout. Press Return once more on Return to Current Question to select and scroll to the pending normal question; this navigation does not reveal, grade or advance the card. Automatic restoration is intentionally disabled because inserting preceding rows can leave native scroll position behind selection. Distractors prioritize confusion groups, saved family links, and spelling similarity above 60% among bounded candidates, then shared collections and other library entries. Matching POS and non-overlapping translation fragments are still required. These are conservative lexical heuristics, not semantic guarantees; fewer than three acceptable distractors postpones the question. Current Practice Source and global eligibility apply to reinforcement targets. Tasks and answers are local metadata, not WebDAV learning history.

Copy Spelling, Recall Meaning and Recall Spelling provide **Use List Layout / Use Detail Layout**, remembered independently per mode. List layout uses one sense per row without duplicating practice questions. Recall Meaning hides translations until Reveal Meaning, then offers Again / Hard / Good / Easy (⌘1–4); grading advances to the next question. Future meanings stay hidden. Recall Spelling displays meanings without showing the French answer until checked; incorrect answers temporarily open the detail comparison and retain the two-Return workflow.

With Auto Pronunciation enabled, Recall Meaning supports **On Word Entry / After Reveal**, while spelling modes support **On Word Entry / After Submit**. Both timings prepare current-word audio on entry, checking the selected provider's local cache before requesting audio. Delayed playback reuses the prepared request and provider/voice selection. Meaning reveal playback does not block grading; advancing cancels obsolete loading/playback. Layout, pronunciation and timing toggles do not create review records; FSRS is updated only by grading or checking an answer.

Copy Spelling starts directly when no resumable progress exists. Only unfinished sessions show the chooser with **Resume Session**; **Start New Session** uses the current order and filters and asks before replacing progress. Progress is local-only, stores compact word references, and is saved after checked answers and explicit skips. Old full-word session records are read compatibly. The practice list renders at most 80 nearby rows, not the entire queue. Know words come last while preserving relative order within both groups. Unsubmitted partial input is not saved.

Recall practice uses the original scheduled order. Browse → **Copy Spelling** starts Copy Spelling from all current search/filter results (not just the rendered page), preserving their exact displayed order, including Random and processing-session remaining words. The queue is fixed when started and does not mark processing items done. Archived/globally excluded words and unusable spellings are skipped. Copy pronunciation settings still apply.

All non-archived words are included by default. Browse → Remove from Practice (⌘T) or Remove Selection from Practice explicitly excludes words; Add to Practice restores inclusion. No vocabulary is copied: `practice` is the only inclusion flag and is mirrored in the SQLite column and word JSON. Loading never migrates false to true. Archiving temporarily excludes a word without changing its practice flag.

Typed answers preserve accents and capitalization. Copy Spelling and Recall Spelling submit and advance immediately when input fully matches the expected spelling (Unicode NFC-equivalent input is accepted). Partial input never counts as an error. Press Check Spelling/Return to check an incorrect answer: it is saved immediately, and the page remains for comparison; Continue advances without saving it twice. Feedback is a single-column table with two content rows: correct spelling first, then the input, without per-character highlighting.

- Copy Spelling: vocabulary and full details are visible; copying is tracked separately and does not change FSRS.
- Recall Meaning: left list shows the actual vocabulary. Reveal, then rate Again/Hard/Good/Easy using ⌘1–4.
- Recall Spelling: POS/translations are visible, while the French answer and potentially revealing notes/examples/article phrases stay hidden until Check Spelling. Checking then shows the word, comparison, and full details.
- Noun Gender: ⌘1 = masculine/un, ⌘2 = feminine/une. Ambiguous analyses are excluded.
- ⌘B manually speaks in every mode, including Recall Spelling before checking.
- Each mode and active practice session provides **Enable Auto Pronunciation / Disable Auto Pronunciation**. Changes are saved immediately per mode in SQLite and survive reopening, including Browse Copy Spelling. Default is Off. Noun Gender omits revealing articles before checking. Dashboard no longer has Practice Settings.
- Practice Source uses Collections, Part of Speech and Familiarity filters. Per-mode Selected Words lists and Browse Add Selection to Practice have been retired. Legacy selected-source settings behave as Default Library while retaining source filters, pronunciation and daily limits; old backup fields remain readable but no longer restrict practice. Existing saved sessions keep their captured queues. Global practice inclusion, vocabulary, Collections and FSRS history are unchanged.
- **⌘⇧E** ends the session, waits for any in-flight answer write, and returns to Practice, including when another queue row is selected. ⌘Return is reserved by Raycast for the secondary action.

Each checked spelling/gender answer and each graded meaning answer is committed immediately to local SQLite, independently of completing the queue. Leaving early does not discard these records, including an error still displayed for comparison. Unchecked partial input is not an answer and is not saved. Copy attempts do not change FSRS; correct recall spelling uses Good, incorrect recall spelling uses Again. A new session builds a new due/new queue from persisted scheduling rather than resuming an exact queue cursor. Answers, End Session and completion check WebDAV backup intervals when enabled; closing the command directly preserves committed local records but does not guarantee remote backup. Short-term due cards are included when starting the next finite session.

### Daily recall limits

Recall Meaning, Recall Spelling and Noun Gender each provide **Actions → Daily Limits**. Defaults: 10 new cards per local calendar day, unlimited review cards. Blank review limit means unlimited; zero pauses a category. Settings persist in library backups. Counts use distinct submitted cards across all sources, not reserved queue slots; repeated reviews do not use additional slots, and new cards first studied today remain in today's new category. Due reviews precede new cards; selected ordering applies within each category. The mode details show today's usage and due cards in the current source.

Resumed queues preserve their order and check today's allowance on submission. If the allowance is exhausted, progress remains saved; continue tomorrow or increase the limit. **All Included Words (Extra Practice)** bypasses due-date and daily limits for a new session, but still records answers and updates FSRS; its activity also counts toward today's usage. Resuming always checks daily limits. Copy Spelling is unaffected. Daily limits never change FSRS timestamps by themselves.

## SQLite and WebDAV backup

All reads/edits are local in `environment.supportPath/vocabulary.sqlite`. No per-word WebDAV query. **No manual Local Snapshot task is required.** Safety copies are automatically created before imports/restores/resets; these are internal recovery protection, not the main backup workflow.

1. Create an existing dedicated HTTPS WebDAV folder.
2. Configure its URL, username, and app password in preferences.
3. Dashboard → **Backup & Restore → Create Vocabulary Library Backup**.
4. Optionally enable Automatic WebDAV Backup. Dashboard → Backup & Restore → Backup Settings configures intervals (default: 5 minutes incremental, 24 hours full). Checks happen on command opening, word browsing, edits, and practice answers. No background timer runs while the command is closed. Checks are throttled to once per 15 seconds; Dashboard indicates pending changes.

WebDAV uses **SQLite full snapshots plus JSON logical increments**. A local hash baseline identifies changed word/group/card/review rows; increments contain those rows, collection ID order (also representing deletions), and library settings. This is not a byte-level SQLite/WAL diff: generating an increment reads the local library, and its ID lists grow with library/history size. The normal path only transfers the new increment and index, not the complete SQLite file. A missing baseline, different library, increment over 8 MB, or 128 increments causes a full snapshot. Overdue full snapshots run even without new edits; manual full backup always creates a new snapshot.

Remote:

```text
latest.json
snapshot-<timestamp>-<uuid>.sqlite
delta-<timestamp>-<uuid>.json
snapshot-<older-timestamp>-<uuid>.sqlite
```

`VACUUM INTO` creates a consistent standalone SQLite copy, including committed WAL data; the live database file is not naively copied. The uploaded bytes are downloaded and SHA-256 verified before the latest index changes. Credentials, Raycast extension preferences, local backup state, audio, and the separate lexicon are excluded. Dashboard practice/backup settings are library data and are included. Existing index updates require a strong ETag/conditional PUT. After a verified full snapshot and its new index are published successfully, obsolete increments referenced by the previous index are deleted. Failed deletions remain visible as cleanup pending and retry on subsequent interval checks, even without new library changes or another upload. Indexed full snapshots are pruned to the configured count (default 5, including the active snapshot; range 1–100). Older untracked snapshots are not swept. Interrupted/conflicting uploads may leave unreferenced files; they are not blindly swept. Files are not client-side encrypted.

### New computer

1. Install the extension; configure the same WebDAV folder.
2. Choose **Restore Vocabulary Library**.
3. Review and confirm replacement; continue using the downloaded SQLite library data.
4. Enable optional automatic backup. Frdic requires no credentials; configure ElevenLabs keys separately if used.

Download verifies the full snapshot checksum, SQLite signature/integrity/schema and data structure, then downloads and validates every increment checksum, revision continuity and restored library before offering restore. Restoration transactionally replaces library tables instead of overwriting an open WAL database; current local data gets an automatic safety copy first. This is backup/restore, not multi-device merge. Unknown or changed remote backups cannot be overwritten blindly.

Legacy JSON remote backups are still readable; the next backup writes SQLite. Under **Backup & Restore → Vocabulary Library**, **Verify Remote Vocabulary Backup** verifies the remote snapshot and increments. **Replace Remote Vocabulary Backup** archives the current remote copy before publishing a new snapshot of the local library. **Export Vocabulary Backup File** exports a standalone `.sqlite` file, and **Restore Vocabulary from File** accepts SQLite or legacy JSON. These actions do not include Word Chat or Analysis History. Download/restore limit: 128 MB. The implementation loads the personal library/review history in memory, not designed for unlimited multi-million-event archives.

## Reset test data

Open **Vocabulary Dashboard**, then Library Overview → Action Panel → **Reset Entire Library** → **Continue to Final Confirmation** → **Delete Everything**. Cancelling the confirmation leaves the library unchanged. This clears all local words (including archived words), senses, notes, examples, groups, practice inclusion, scheduling cards, and review history. An automatic safety copy is created first. Preferences, audio cache, safety copies, and remote WebDAV backups are intentionally preserved. Dashboard reset first requires a verified WebDAV full backup plus a permanent `permanent-backup-<timestamp>-<uuid>-<sha256>.sqlite` copy. Failure cancels reset. A revision guard rejects reset if local data changed during upload. The next backup after reset uses a full snapshot. Manage permanent archives in Backup & Restore → Browse Vocabulary Library Backups: download verifies checksum/integrity; deletion requires confirmation. Archives are excluded from automatic retention. Restore downloaded archives via **Restore Vocabulary from File**; restoration replaces the local library, not merges it.

## License and tests

Code: MIT. Bundled noun data: LeXiK derived noun extract, separately CC BY-SA 4.0; see `assets/noun-lexicon-LICENSE.txt`. Uses macOS `/usr/bin/sqlite3` and `/usr/bin/afplay`, no native Node database addon.

```sh
npm test
npm run typecheck
npm run build
npm audit
```

Tests use temporary databases, mock speech responses, and a localhost binary WebDAV server, not personal credentials or real remote data. Real Raycast UI rendering, anonymous Frdic playback, installed dictionary opening, and the actual WebDAV service still need acceptance testing.

## LeXiK usage and backup interpretation

`src/lexicon.ts` queries the bundled offline `assets/noun-lexicon.sqlite` by normalized noun form. Import confirmation and the word action **Enrich Noun Data from Lexik** call it. It fills unknown gender only when the matching forms agree on one masculine/feminine value, and fills unknown onset only when the gender-filtered candidates agree. Existing values are preserved. Parenthesized spellings are skipped. It does not supply translations, IPA, speech audio, verb inflections, or similarity scores. Gender/onset feed noun practice and article/mnemonic generation.

Always interpret the remote folder through `latest.json`, not file counts. It names one active full snapshot and its ordered delta chain; historical snapshots and orphaned or cleanup-pending deltas may coexist. An empty active chain means the active SQLite alone represents the latest **backed-up** revision, not necessarily the latest local edits. Restore downloads and verifies the named snapshot and deltas, applies logical deltas in memory, previews the reconstructed library, then transactionally replaces local tables after a safety copy.

### Operational limitations

- This is backup/restore, not multi-device synchronization. Remote changes require inspection/restoration rather than merging.
- Historical full snapshots tracked by the index are pruned; older untracked or orphaned files remain untouched and can still consume storage.
- Library/review history is loaded in memory; delta generation includes collection ID lists, so increments are not constant-size.
- Automatic backup runs on extension activity, not while Raycast is closed. Live Raycast rendering, actual pronunciation playback and the real WebDAV endpoint require manual acceptance testing.

## Processing sessions

In Browse, choose **Start Processing Session** directly. The session captures all words in the active/archive view, regardless of current filters. Change sorting, search and filters at any time while processing; these operate on the remaining words, never restoring completed items. New imports are not added until a new session. **Mark as Done** (⌘⇧D) removes the current word from this queue only. It does not change vocabulary, familiarity, practice inclusion, or review history.

**Pause Processing Session** returns to ordinary browsing. Reopen Browse and choose **Resume Processing Session** to continue. Progress is saved after every completed item in local SQLite metadata, separate from the library and WebDAV backups. Active and archived browsing have separate sessions, scoped to the library ID. Deleted words and words no longer in the relevant archive view are not displayed. **Discard Processing Session** removes only progress; starting a new session asks before replacing saved progress. Sorting, search and filtering remain available while processing. A filtered empty view does not necessarily mean the session is complete. Existing saved sessions retain their original membership.

Start or resume processing with **⌘⇧P**. Mark the current word done with **⌘⇧D**.

## Backup actions and status

Return refreshes Library Overview and opens Browse Vocabulary Library Backups in Backup & Restore. Restore Vocabulary Library and Create Vocabulary Library Backup have no dedicated shortcuts and are not primary actions. Create Vocabulary Library Backup uses the normal full-snapshot pipeline and forces a new retained snapshot, even when unchanged.

**Check Remote Backup Health** downloads and verifies the active snapshot and increment chain without changing local data. Restore performs these checks before preview; reset verifies its newly uploaded standalone permanent backup before clearing data, rather than auditing every historical file. Existing `archive-before-reset-` files remain supported; new permanent backups use `permanent-backup-`.

**Unbacked Changes** means a revision mismatch, not an active upload. Browsing activity can change the revision. **No Backup Recorded** means there is no recorded backup for the configured destination; it is not a live assertion that the remote folder is empty.

## Remote backup inventory

Dashboard → **Backup & Restore** → **Browse Vocabulary Library Backups** reads the live index and directory via PROPFIND. It shows file names, sizes and modification times, classifying active snapshots/increments, retained snapshots and untracked files. Refresh with ⌘R. Listing errors are shown separately from readable index metadata. This is read-only metadata inspection, not checksum verification.

## Retention and practice controls

Dashboard → Backup & Restore → Backup Settings → **Full Snapshots to Keep** sets how many indexed full SQLite snapshots to keep (default 5, including current; set 3 for the latest three). Retention runs after a new backup is verified and its index published. Failed deletions remain pending and retry. Snapshot history is stored in the remote index so another restored computer can continue retention. Files created before history tracking, and unpublished orphan uploads, are never blindly deleted.

JSON increments referenced by the previous active chain are deleted only after successful full publication; active increments and `latest.json` are never pruned. Historical full SQLite files are standalone historical states, not copies of the latest incremental state.
