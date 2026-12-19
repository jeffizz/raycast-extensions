# French Assistant: Agent Guide

Applies to this extension directory and its descendants, not sibling extensions.
This is a development guide, not a replacement for the current user request or a complete specification.
Read the relevant code and tests before changing an existing feature. Ask about material ambiguities;
do not reconstruct missing requirements from assumptions about previous conversations.

## French Basics tools

Keep the French Basics view and the two noun commands independent of the personal library, reading history, and WebDAV. Share the bundled read-only LeXiK asset and the pronunciation service, preserving offline alphabet playback and the selected noun article/number rules. DeepL credentials are extension-wide. Keep Pronounce independent of vocabulary storage; select a provider before cache lookup and enforce ElevenLabs above 175 characters. Clipboard input is opt-in and always strictly screened. Pronounce translates with DeepL only when configured.

## Verb tools

Keep Verb Conjugation and its practice views independent of the personal vocabulary database and WebDAV. Only initial lookup can read selection, then a bounded clipboard snippet for local lookup. On verb rows, Return opens the conjugation table and Command-Return opens Conjugation Practice. Launch Conjugation Practice only with My Verbs, opening setup first when empty. Resume My Verbs locally by verb, mode and row, even after clearing. Fall back to the first unanswered available cell if the verb disappears. Clear one page or all pages only in the active mode, preserving counts. On the conjugation table, Return opens Practice [verb] as the first action without an explicit shortcut. Omit My Verbs practice from the table. Temporary single-verb practice starts with the first available person in the matched tense (Present by default). Allow mode switching without altering My Verbs or its progress. Cards follow Raycast appearance. Both practice views share a local color palette, defaulting to Classic. Persist verb and person corners independently of the grid layout across both practice views. Allow Hidden for either or both labels. Persist first-only toggles independently. Show each label at the start of its row or column on every page, following grid transposition. Swap labels when choosing an occupied corner. Launch practice from lookup Actions without reading selection or the clipboard again. Use read-only, cancellable SQLite queries for inflected forms and bound temporary grid previews. Preserve alternate forms and practice grading. Use shared pronunciation only on explicit actions; never send practice answers or invoke translation.

## Working agreement

- Keep code comments, documentation and UI strings in English. Preserve French and Chinese vocabulary data.
  Answer the user in their chosen language.
- At the start of every user turn for this project, check `git status --short`. If there are uncommitted
  changes (staged, unstaged, or untracked), ask whether to commit the existing changes first and wait
  for the user's answer before proceeding with the new request. Prefer the Codex client's structured user
  input prompt with clickable choices `Commit first` and `Continue without committing`. Use a text question
  only when the current client or mode cannot present choices. Reserve permission approval dialogs for
  actions that require permission. Skip the question if the user already explicitly chose.
  Do not commit automatically.
- Inspect the relevant Git diff before editing. Preserve unrelated and user-authored changes.
- Do not commit, push or publish without an explicit request. Use focused semantic commit messages.
  Normally let the user verify behaviour before committing.
- Finish requested implementation and fix actionable build/lint/test failures.
  Report checks actually run; distinguish unit tests from native Raycast acceptance testing.
- Do not run `ray develop` in the normal workflow. Use a temporary background process only for necessary
  runtime debugging and stop it afterward.
- Avoid broad refactors, dependency additions or schema changes for small UI tasks.
- Browse offers AI vocabulary creation for screened searches without an exact headword, even if partial matches exist. Do not read the clipboard or send a request until generation is explicitly triggered.
- Multiple-choice candidates use bounded SQLite pages. Reject overlapping glosses across all target senses.
  Optional background AI may choose existing sense IDs only, never supply option text. Do not block practice on AI.
  Limit automatic requests per open session and report their usage separately. Show AI Assisted only
  on the current question when it uses prepared AI picks, without storing that status in history.
  Keep at most 256 prepared-choice entries on disk. Valid reuse refreshes eviction order, not the 30-day pick or 90-day hint lifetime.
- When a change introduces or supersedes a stable rule, update this guide and relevant documentation/tests.
  Do not accumulate transcripts, temporary status, commit hashes or exhaustive feature history here.

## Project map

Paths below are relative to this extension, within a multi-extension Git repository.

| Area                                        | Start here                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Manifest / validation scripts               | `package.json`                                                                                          |
| Browse and Dashboard archive view           | `src/browse.tsx`, `src/dashboard.tsx`                                                                   |
| Practice and saved-session lifecycle        | `src/practice.tsx`, `src/core/copy-session.ts`                                                          |
| Data model / validation / SQLite            | `src/core/model.ts`, `src/core/sqlite.ts`                                                               |
| FSRS, daily limits, reinforcement           | `src/core/learning.ts`, `daily-limits.ts`, `reinforcement.ts`                                           |
| Collections and membership editing          | `src/core/collections.ts`, `collection-membership.ts`, matching components                              |
| Confusion groups and ordering               | `src/components/related-confusion-groups.tsx`, `group-details.tsx`, `src/core/group-order.ts`           |
| Import and resumable conflict review        | `src/import-vocabulary.tsx`, `src/core/importer.ts`                                                     |
| AI prompts / transport / review / save      | `src/ai/core.ts`, `client.ts`, `workflow.tsx`, `save.ts`                                                |
| Word Family                                 | `src/ai/family.ts`, `family-view.tsx`                                                                   |
| Combined status indicator / personalization | `src/components/status.ts`, `content-status.ts`, `indicator-colors.tsx`, `src/core/indicator-colors.ts` |
| Pronunciation                               | `src/speech.ts`, `src/tts/`, `src/core/frdic.ts`                                                        |
| Backups / logical increments                | `src/core/backup.ts`, `delta.ts`, `src/dashboard.tsx`                                                   |
| Runtime loading / preferences               | `src/runtime.ts`                                                                                        |
| Regression tests                            | `tests/*.test.ts`                                                                                       |

README contains useful feature details, but some older descriptions/shortcuts are historical.
Check implementation and tests rather than restoring an outdated README behaviour.

## Data and safety boundaries

- Never reset, normalize, merge, delete or restore the real vocabulary library merely to debug code.
  Use temporary Store instances and fixtures in tests. Real data operations require a separate explicit request.
- Preserve word/sense IDs, manual content, familiarity, FSRS state, reviews and unrelated relationships
  unless the requested operation explicitly changes them.
- Use guarded Store operations and atomic transactions; do not directly rewrite the live SQLite file.
  Keep optional fields compatible with existing backups. Test SQLite and delta roundtrips for persistence changes.
- Keys/credentials stay out of vocabulary, backups, logs and error output.
  Do not read CLI credential files or silently switch to a paid provider.
- Do not perform actual WebDAV uploads, deletions, resets or restores as part of automated validation.
  Preserve existing safety backups and remote files.
- Do not reintroduce vocabulary deletion, bulk renaming, or general headword normalization.
  Dashboard, Browse and Practice share guarded normalization of explicit pronominal verb annotations.
  Block active and archived collisions; plain verbs are comparison context, not automatically equivalent.
  Browse checks only the selected entry for eligibility. In regular Practice, expose the action after reveal
  or during Copy Spelling, without changing the queued expected answer or recording a grade.
  Dashboard duplicate review never renames or deletes entries. Ignoring a group is reversible locally.
  Explicit sense copying and source archiving are atomic; never move histories, relationships or other content.
  Existing archive/restore and unrelated collection/group management remain separate capabilities.

## Grammar Library

- Open a library entry into a split preview and show reading grammar draft results in split view by default. Use Command-H to switch between split and full detail while preserving the selected row. Preview only the selected note. Render only the current category, search and page results. On entry select the first child category or first note. Return to the parent with Option-Shift-Left, including from empty categories. Show the entire path with slash separators and no parent row. Offer only independent Quick Look for the selected note’s validated image in split and full detail, without a shortcut. Append category entry counts in parentheses to the category title, with a single intervening space.

- Generate from Topic sends only the screened topic after confirmation using the Grammar Library task model. Accept one structured draft or an empty result for an unreliable topic, uncached and independent of reading history. Review before saving.
- Keep grammar independent of vocabulary and reading history; store notes, categories and retained sources under the extension support path, never in Git. Grammar backups follow the existing WebDAV automatic backup setting. Keep the remote namespace separate; verify snapshots and retained images before publishing the index or restoring into an empty library. Batch image checks are explicit and keep only paths and results in memory. Generate and review one image at a time; never stage or back up unsaved batch items.
- Scope grammar to reusable rules and constructions; keep vocabulary-specific patterns in Expressions. Preserve entry IDs when editing or moving categories. Notes may belong to up to five nested categories, without a primary category. Taxonomy proposals are read-only; whole-library requests send metadata only, and focused requests may additionally include the selected note or draft after confirmation.
- Keep reading analysis prompts and results separate from opt-in grammar drafting. Reading grammar drafting sends only the inspected original excerpt using an explicitly selected connection and model. Keep drafts separate from the analysis payload and saved-note links in Grammar Library. Explore Related Grammar remembers its own model and parameters, shows its provider in the action title, reuses saved drafts and sends the inspected excerpt without a second confirmation on a miss or explicit regeneration. Explicitly request a JSON object in the grammar prompt. Keep Explore Related Grammar second on the original result row, before Continue with AI. In Grammar Drafts, Return toggles split and full detail and Review as New Note opens the editable form directly. In Related Grammar, Command-Return on typed text sends the screened topic and original excerpt, preferring relevant original sentences as examples. Prepend and select its single draft. Mark manual drafts with a pencil and allow confirmed removal only for these drafts, preserving saved notes. Keep up to two supplements across excerpt regeneration alongside up to three excerpt drafts within 320,000 bytes. Match local notes by draft titles and aliases without source subtitles. Use the image draft example note conventions for both text prompts. Keep GRAMMAR-PROMPTS.md in sync. Remember image model choice separately from AI Settings; never silently switch the connection.
- Bound search pages and hierarchy previews. Hierarchy previews read only category and note titles, never bodies or images. Open one source image at a time. Image generation requires explicit confirmation. Use a vision API or pass the single image as a Codex CLI attachment within its temporary isolated directory; do not enable image or filesystem tools. Keep images only on explicit save. Regeneration from a retained image must create a reviewable draft, preserving the original entry ID and image when updating in place. Never save a draft without review. Do not make live paid requests in automated validation.

- Inline examples are the default. Example layout and translation visibility are separate local display preferences. New grammar drafts use versioned block JSON with example translations stored separately. Store a required JSON document and bounded tags directly in the SQLite entry row, with derived search text on save. Upgrade the current database transactionally from one section per entry; preserve reading links and image fingerprints. Do not import the separate older grammar library. Keep placement and guided revision opt-in, separate, and uncached; disclose reduced placement catalogs before sending. Inline only groups with a unique matching Markdown heading in the rule and example content; render unmatched groups separately and preserve comparison tables. Never rewrite saved notes when switching layouts.

## Analysis collections

- Keep folders inside Analyze French Text. Preserve Collection terminology and IDs. Allow five folder levels, one parent, same names across folders, recursive collection counts, natural and manual sibling ordering and confirmed empty-folder deletion only.
- On initial launch, wait for the local Auto-Open Reading View preference (default on, shared across collections, toggled in Analysis History). Open saved Text for the restored custom collection only when enabled. Changing the preference affects future launches only. Keep history accessible after Back and refresh. While reading or selecting a sentence, group Expressions, Vocabulary (Recommended) and Images under Collection. Use native Back to return to the originating view. Never start clipboard import on automatic open.
- Each custom Collection has one optional Text, independent of Images and Analyses. Compare pasted originals after whitespace reflow. Check the clipboard once for an image on Add Text. Read it again only on explicit paste. Never send automatically. Confirm sends, review OCR and Chinese translations before saving, and discard OCR images. Keep generation uncached. Preserve sentence IDs on append and keep reading position and display preferences local.
- Open generated Text drafts in Reading View and return there after every save. Always reopen Text in Reading View. Offer List View in Actions without a shortcut or persistence. Preserve natural paragraphs separately from sentence IDs. Live selection takes precedence over asynchronous resume storage.
- Keep List View for filtering, search and editing. In saved Reading View, Return, Control-N and Control-P resume the last selected sentence without moving. If unavailable, Control-P starts at the last sentence and the others at the first. During selection Return speaks the original without moving. Control-N advances and Control-P moves back. Wrap immediately in full text. In Follow Current Paragraph, warn at either boundary and wrap only on a second move in the same direction. Reset confirmation on movement, selection restart or mode change. Default to manual scrolling and keep the same full Detail mounted on selection entry, movement and exit. Remember Follow Current Paragraph locally and offer it without a shortcut. In that mode keep a stable context window with the entire active paragraph until crossing a paragraph boundary. Command-Return analyzes or opens the selection. Control-[ returns to clean text. Render translations as plain paragraphs. Never persist or copy cursor styling.
- Reuse the existing analysis flow for a selected sentence. Back up directory metadata and individual texts independently with conditional writes and missing-only restore. Never remove analyses when editing or removing Text. Isolate directory conflicts from unrelated backups and restores. Prefer current placement over the recovery path stored with a text.

## Memory and performance

Raycast's approximately 100 MB extension heap limit is a practical constraint.

- Do not load or clone the complete learning history for settings/content tasks.
  Prefer `load(false)`, targeted row operations and `updateSettings` where appropriate.
- Practice grading updates one word, one review and (except Copy) one card atomically.
  Compute daily eligibility without loading all review history into Node.
- Reuse existing vocabulary references. Keep rendered rows and caches bounded; avoid global growing maps.
- Open Browse Expressions, Browse Confusion Groups, and French Basics from Browse Vocabulary → Actions → Browse Views, not root search. Keep the parent list mounted and leave the subviews' search state independent.
- Browse Expressions counts, filters and sorts active expression entries in SQLite. Keep one bounded page and one inline preview or detail row. Cancel superseded queries. Count views locally per expression on expansion or explicit detail speech and exclude them from backups.
- Keep Analyze French Text as the shortcut launcher for the Analysis History view so global hotkey recall can resume the view.
- Analyze French Text rejects new excerpts over 1,000 characters. Original-text speech is explicit and
  uses ElevenLabs only for 176–250 characters and rejects longer text; up to 175 uses the existing provider preference.
  Send only the explicitly confirmed excerpt through the configured AI transport.
  Reanalysis uses the same input checks and replaces the result in place, preserving ID, date, scope, and chat.
  Confirm analysis deletion. For permanent records, conditionally delete their configured WebDAV backup first;
  keep the local record and chat if remote deletion cannot be confirmed. Never upload or remotely delete temporary records.
  Explain useful grammar first; use qch, qn, and inf to show underlying patterns when they clarify a construction.
  Never put readings in the generation cache. Use `analysis-history.sqlite`; snapshot the legacy database
  only if the new path is absent, and never overwrite an already-initialized database.
  Default to all permanent analyses, newest first. Persist the scope and keep the recent collection dropdown bounded.
  Keep permanent analyses until manual deletion, including after save or restore. Page through all pending backups with a stable cursor. Prune only temporary analyses after 30 days. Keep temporary analyses separate and save new analyses to Inbox from the all-history scope.
  Keep collection review paged in SQLite; do not load all analyses to list excerpts or suggestions.
  Rename custom collections atomically while preserving IDs and backing up the updated membership name.
  Keep one history page and one analysis in Node;
  resolve only the bounded candidate headwords and save through targeted, guarded word transactions.
  New words from reading analyses may join multiple vocabulary collections in the same guarded insert.
  Load only collection IDs and names for the picker, not the member lists.
  Reading follow-up chat keeps at most 20 turns per saved reading in local SQLite, pruned with its parent.
  Unsaved readings keep their chat only in view state. Keep a 12 KB request budget.
  Show which turns the next explicit send includes. WebDAV reading backups are separate from vocabulary,
  include drafts and up to 20 chat turns per permanent reading, process one reading at a time, use conditional writes, and restore missing records only.
  Never back up temporary or unsaved readings, drafts or chats. Keep saved Text second (Command-Return) before Analyses in permanent collections and the picker. Without saved Text, keep Analyses second and offer Add Text only for custom collections. Keep Move to Collection and Switch Collection under Manage Collections without shortcuts. Return opens Quick Look for the collection starting at the selected image. Use the same independent Quick Look process for one or multiple images. Activate it by PID on launch only so Raycast can regain focus. Use Option-Shift-Up/Down to reorder without wrapping, avoiding Command-Up/Down list navigation. Preserve selection and back up the ordered index. Allow five PNG, JPEG or WebP images per permanent collection (16 MiB, 25 megapixels and 8,192 pixels per side each). Use the bundled offline WebP worker for eligible PNG screenshots. Persist Image Compression locally across collections for new imports only. Default to lossless. Map legacy quality 80 to 90. At quality 95 or 90 keep the smallest of the original PNG, lossless WebP and requested lossy WebP, preferring lossless on ties. Never require a system encoder or recompress existing files. Keep grammar image limits independent. Keep Paste Image and Choose Image Files without shortcuts under Add Image. Read only image data or a local file URL on explicit paste. Dashboard defaults to paged analysis backups and switches to paged image metadata with KB/MB sizes. Download one image only on preview. Back up verified images separately by hash with conditional collection indexes. Restore missing sets only. On removal update the tracked remote index conditionally, then delete only unreferenced images with strong ETags. Confirm Dashboard cleanup and recheck all remote indexes before deletion. In list view, load grammar and related-grammar actions for the selected original only.
- Word Family matches a batch of candidates in one vocabulary scan, retaining only requested hits.
  Do not replace this with repeated full scans or a persistent whole-library alias index.
- Collection-selection mode checks are memoized against selection and collection changes.
  No extra database/history query is needed per row or selection.
- Heap-limited tests are useful but do not prove a long-running native Raycast session cannot exceed the limit.

## Established interaction contracts

- Use public Raycast APIs and prefer appropriate `@raycast/utils` hooks/helpers over custom async state.
  Inspect installed types when unsure. Keep loading, error, cancellation and empty states useful.
- Familiarity and enrichment share ONE SVG accessory slot, always the rightmost accessory.
  Ratings, POS and archive badges precede it across Browse/archive, Practice layouts and group details.
  Ring colours are locally configurable; multiple content types use a rounded diamond outline.
  Browse and Practice combine Word Chat into the same SVG: a solid corner dot with transparent clearance,
  or a speech bubble around the familiarity glyph when no enrichment is present. Both use the same local colour.
  Status tooltips list familiarity and enrichment only; the chat shape is its own indicator.
  Fetch chat presence in batches for rendered rows only, never load transcripts or index all chat IDs.
  Candidate statuses use compact icons/tooltips rather than long text squeezing list rows.
- Translation order/visibility is persistent per relevant surface; respect English Only.
  Do not break pronunciation, rating or navigation shortcuts while changing list layouts.
- Familiarity actions can mark Fuzzy or Know, but do not expose a clear-to-Unmarked action.
  Preserve Unmarked as a stored state and filter.
- Practice inclusion remains available separately from archiving; the single-word exclusion action has no shortcut.
  Do not restore the old practice-inclusion blue ring.
- Collections store member word IDs in library settings; words can belong to multiple collections without duplication.
  Browse scope is selected through Filters, not a redundant Collections scope Action.
  Full membership sets identical (including all unassigned): Edit Word Collections permits add/remove.
  Mixed membership sets: Add to Collections permits additions only; cancelling a pending addition must not remove
  an existing membership. Sharing just one collection is NOT identical membership.
  Changes are drafts until Save Changes; leaving without saving must not mutate data.
- Import preserves annotated spellings. Conflicts require explicit, resumable decisions saved before advancing.
  Do not silently strip arbitrary parentheses/commas or merge imported words/senses.
- Group order is stored in existing wordIds. Generated titles follow order; custom titles and notes are preserved.
  Related-group lookup is based on the current word, not the intersection with selected additions.

## Learning invariants

- Recall dimensions have independent schedules. Copy Spelling/reinforcement must not create normal FSRS ratings.
- Recall Meaning list hints start with the first saved example of the selected sense, defaulting to
  the first sense. After the first example is shown, Command-H cycles only that sense for the question.
  Multiple-choice hints use the actual answer sense and also cycle on Command-H. Generate and save
  examples for a missing sense only on an explicit hint action. Preserve examples of other senses.
  Keep one displayed example per question, show its translation after reveal or answer, and speak the
  sentence on Return. Analyze French Text from an example saves a temporary analysis and returns to the
  same practice view. Open multiple choice as a child so native Back returns to the normal session.
  Study This Word loads missing notes sequentially on open, preferring saved data and then the shared AI tool cache.
  Senses, Examples, Mnemonic, Expressions and Word Family each have a bounded local disk cache (90 days, 400 entries).
  AI generation cache hits refresh the last-used timestamp. Expiry and capacity eviction use that timestamp.
  Study and AI Examples automatically save the first batch when a word or expression has no examples. Keep other study previews unsaved. The optional single example offered when creating an expression is a separate opt-in.
- Preserve current session order, answer/reveal state and progress during unrelated content/relationship edits.
  Archive/global practice exclusions apply independently of source filters.
- Recall Meaning reinforcement is configurable (Again 0–3, Hard 0–2; defaults 2/1). Both zero clears the queue.
  Sample 2–7 completed normal questions per appearance and keep a global gap of at least 3 normal questions.
  Count repeated words, persist remaining counts and delays across sessions, and never force immature choices at the end.
  Multiple-choice answers are ungraded; selection movement alone must never submit an answer.
  Return on the multiple-choice question row speaks the prompt before answering and resumes practice after feedback.
- Recall Meaning familiarity linkage is opt-in, default Off:
  first success on Unmarked gives Know; failure gives Fuzzy; Fuzzy needs two consecutive Good/Easy successes.
  Preserve the existing small streak/reset semantics and do not double-count saved answers.
- Revealing a meaning in list layout keeps the selected sense focused for grading.
  New sessions select the first question; resumed sessions use explicit Return to Current Question navigation.
  Attach actions to each question row. Persist the next question before opening multiple choice,
  then advance the mounted practice list and select the next row when the child closes.
- Daily usage classifies cards by earlier same-mode ratings in SQLite. Keep review cards in due order.
  The second row counts distinct eligible words in the current source and mode before daily limits. **New\*** counts words with no rated card, **Due\*** counts words with any due card, and **Total** includes future words too. Copy Spelling shows only Total and Practice Time. New Card Order selects and orders new cards before applying their quota (Order Added by default).
  New Card Placement interleaves them proportionally by default, or puts them before or after reviews.
  Persist both selections locally and independently for each recall mode. Prioritize Individually Added New
  Cards defaults on per mode and ranks words without an import batch ID first within the current source,
  preserving New Card Order within each group. Keep review order and source eligibility independent.
- Practice time is local and grouped by mode and local calendar day. Count intervals between practice
  interactions, skipping gaps over two minutes. Keep elapsed time out of vocabulary backups.
- Overview and daily statistics derive from stored records. Do not introduce separate counters that drift
  from authoritative data without an explicit design.

## AI and lexical boundaries

- Only send task-relevant current vocabulary/meanings, never the entire library, learning history or credentials.
  Generation and saving are distinct: validate, preview, select, then explicitly confirm saving.
  Confirmed AI comparisons replace group notes; they never append.
- Word Chat is stored separately by library and word ID. Keep the history boundary and request payload
  driven by the same bounded context selector. The local history-window preference limits complete turns sent,
  not stored history, and never bypasses the request byte budget. Do not cache chat answers in the generation cache.
- Word Chat uses independent per-word WebDAV backups with clear markers and guarded updates;
  restoring chats must not overwrite local conversations or modify vocabulary data.
- Model Selection Guide research is a separate, explicitly confirmed, uncached task with its own remembered researcher. Only this task may enable Codex live web search with official domain filters. Require a completed search event and reject other tool operations. Send only built-in profiles and links to Codex, then check its picks locally against fresh public data. API research fetches public sources anew before each update and sends every compatible stable candidate from those sources without a local ranking cutoff. Keep compact metadata within 48 KB and fail explicitly on overflow. Limit Gemini thinking for research only. Validate all eight tasks and vision eligibility for each ranked choice before replacing the dated report. Stack the first choice and up to two distinct alternatives in one cell. Keep reasons hidden initially and toggle them locally. Never switch learning models.
- API model setup/refresh fetches a catalog and uses local assessment; it must not automatically pay for AI analysis.
- Codex runs independent, ephemeral, isolated tasks through the existing adapter with cancellation/time/output bounds.
  Preserve its tool/network/config restrictions. API retry is explicit and never a silent fallback.
- In practice, show the entire AI Vocabulary menu only after the current answer is revealed.
  Browse does not use this restriction.
- Word Family is inside AI Vocabulary, immediately before Chat About This Word. Show saved links and cached/generated candidates.
  Example, expression and mnemonic review shows saved content separately from AI candidates.
  Mnemonics use one or two very short cues from morphology, word family, semantic links,
  words similar in spelling, sound, or meaning, or known anecdotes, without usage examples.
  Keep multiline mnemonic cues together in Study This Word.
  Generate examples and expressions without saved content, using the shared study caches.
  Compare those candidates locally against current entries; Senses and Mnemonic keep their existing policy.
- Existing Word Family headwords (including archived records) allow linking only to a compatible specific sense,
  not adding/replacing senses or linking a mismatched POS. Same-batch genuinely new heads can share multiple senses.
- Variant matching is conservative: recognize supported suffix annotations and explicit complete variants such as
  nouveau(nouvelle), but never strip arbitrary parentheses. Keep accents and pronominal distinctions.
  Word Family maps explicit suffix and reflexive labels to matching headwords but preserves construction
  annotations. AI sense matching may compare known constructions to plain lemmas within the current word.
  Match keys do not rewrite local spellings.
- Senses/expressions prioritize common, core, accurate content, not novelty relative to local data.
  Equivalent candidates may still be returned and explicitly used to update existing content; never auto-overwrite.
- Provenance is shown in Manage Senses, not ordinary word details.
  AI noun onset comes from the same response (unknown if uncertain); known onset is not overwritten.
- Store expressions as independent vocabulary entries with optional entryType (default word). Use expr. on rows. Preserve import format. Confirm single-entry conversion only, block linked entries and preserve IDs, history and batch. Filter Browse and Recall Meaning by entry type, ignoring POS for Expressions Only. Keep separate sessions by type, shared daily quotas, same-type choice pools and no spelling, copy or gender practice for expressions.
- Expressions may have independent editable relatedHeadword and sourceHeadword links. Keep the AI core and the distinct originating word, and allow either to be missing from the library. Guard conversion at both ends. Resolve in both directions by spelling on demand. No per-row link indicators or global index. Study This Word shows up to five active saved expressions, then distinct AI previews to fill vacancies. Expression AI tools are Senses, Examples and Chat only.
- Share selection and notation across AI Vocabulary and reading. Prioritize common, practical expressions worth recalling as a unit, including lexical frames, idioms, connectors and conversational formulas. Skip free combinations and grammar rules. Accept zero suggestions. Limit suggestions to five per word across all meanings or one sense, without binding entries to that sense. Reading extracts up to six from the text with exact quotes. Preserve fixed wording, accents, prepositions, reflexives and complement order. Use qch, qn, inf, à + inf, de + inf, que + subj. and que + ind. only in patterns.
- New AI expressions require Chinese and English meanings. When adding new vocabulary with AI, treat an all-expr. sense selection as one expression. Keep existing and imported entry types unchanged. Show the shared save form for AI expressions and reading expressions. Offer optional multiple vocabulary collections and show each paired French and Chinese example with its own unchecked Save Example box. Save selected memberships and content atomically. Check active and archived matches across types before insert. Require review for variants and updates. Store and restore only analysis.expressions. Retain Chinese-only candidates already in this format. Both glosses must match the abstraction of the pattern. Keep concrete source details in the translation or usage. Use the same bounded spelling and slash-alternative checks for reading results, collection review and saving. Distinguish exact, possible and archived matches and never auto-merge.
- Map every learning generation task in `src/ai/model-scopes.ts`. Dashboard → AI Models and local Choose AI Model actions share eight task preferences. Resolve explicit one-time reanalysis first, then task overrides, then Global Default. Unavailable overrides fail closed. Open every picker on the current task or inherited provider and exact model, including one-time reanalysis. Keep provider configuration independent of global activation. Store only connection and model identifiers in task preferences.
- Keep model and parameter changes separate from generation. Preserve input, selection, current results and their provenance. Resolve the model again for explicit regeneration. Read one model per Study load or multi-image import. Keep Related Grammar and Grammar Images parameters separate per connection and model. Preserve explicit first selection or opt-in to inheritance before automatic related grammar drafting.
- Keep grammar taxonomy suggestions read-only. Validate proposed paths and assignments, page the tree and reuse only a matching catalog, model and prompt. Keep one independent grammar topic per related draft. Empty typed-topic results preserve existing drafts.
- Read meaningful fragments in order and explain relevant verb forms and pronoun slots. Allow empty AI IPA without erasing known pronunciation. Keep comparison examples below the table.
- Keep the numbered selection guide and generation cache in Dashboard → AI and new candidates in AI Models actions. Show the tier before Suggested. In model settings refresh provider catalogs after seven days without generation or switching. Cap the API shortlist at five distinct models. Rank by task, capability and 30-day successful usage. Keep the full catalog searchable and paged. Include effective instructions in generation cache keys.
- Show the effective provider in AI generation and regeneration actions when known. Label model selection separately where it precedes sending. Keep only credential-free model names and status in label state and avoid per-row settings lookups. Keep related grammar generation first and topic generation second in the empty or failed view so Return and Command-Return stay distinct.
- Record reported usage, distinguish unknown from zero and exclude cache hits. Do not issue real paid AI/TTS
  requests just to prove a code change works unless explicitly requested.

## Validation and delivery

For code changes, run from this extension directory (install dependencies if needed):

```sh
npm run typecheck
npm run lint
npm test
npx ray build -e dist -o dist
git diff --check
```

Use the explicit build command above: the package build script alone does not specify the output directory.
Use `&&` between checks; a successful tail command does not mean tests passed.
Add behavioural tests for changed logic; source-inspection tests alone are insufficient for data changes.
For memory-sensitive matching/scheduling changes, consider the relevant tests with
`node --max-old-space-size=100 --import tsx --test tests/<relevant>.test.ts`.

When local runtime functionality changed, install the verified `dist` through the available native Raycast
developer tool, passing both build path and editable sourcePath. Do not publish automatically.
Documentation-only edits do not require rebuilding/reinstalling or making paid/network calls.
End with a concise summary, actual validation results, installation status and any native acceptance-test caveats.
