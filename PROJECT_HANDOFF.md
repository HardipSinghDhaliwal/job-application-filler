# AI Job Application Filler — Project Handoff

## What This Is
A Chrome extension (Manifest V3) that helps Hardip Singh Dhaliwal automate his job applications. It auto-fills forms, generates cover letters, sends application emails via Gmail, tracks all applications, and syncs with Gmail to detect new ones. Built with vanilla JS — no frameworks.

**Extension folder:** this is the user's selected workspace folder (`job-application-filler/`). Edit files directly here. After any change, the user reloads the extension at `chrome://extensions` (toggle off → on, or click the refresh icon).

---

## Version: 1.58.0

- **v1.58.0 — tooling and permissions (Nov 2026):**
  - `npm run check` (node --check all JS, manifest parses, every referenced file exists), `npm run lint`
    (ESLint 10, 0 errors; 17 style warnings in older code), `npm test` (node:test, 66 tests), `npm run verify`.
  - Permissions: job sites, `debugger` and `clipboardRead` are optional and requested at use (see the
    permissions section). Settings → Site access shows what is allowed and can allow/remove all sites.
  - After updating, open Settings → Site access once: if Chrome kept the old all-sites grant it says
    "Allowed on all sites"; otherwise the first Fill on each site asks.

- **v1.57.0 — history sync per run (Nov 2026):** `sync-history.js` (runs inside `JafSyncSecure.sync`, needs the
  unlocked key). tailoredHistory is no longer one 400 KB–1 MB blob: each entry is an encrypted secure_blobs row
  `th:<id>`, plus an encrypted `th:index` (`entries {id:{hash,date}}`, `tombstones {id:t}`). Rows are pushed
  before the index; only changed entries go up and only missing ones come down. Deletes/cap drops = tombstones
  (row deleted, tombstone pruned after 90 days). Migration from the old `tailoredHistory` blob runs once,
  verifies the index before setting `syncHistoryState.migratedAt`, and never deletes the old blob; entries an
  older build still writes there are merged in. Per-field merge for profiles/pii and the "list names first,
  download only what to merge" change shipped in v1.55.0.

- **v1.56.0 — structure (Nov 2026):** popup.js and background.js split into files under 500 lines, code
  moved verbatim (see File Map). bg-lib.js became docgen.js + page-inject.js, shared with the panel, so
  coverToPdf/resumeToPdf/clToLatex/soqToLatex and the injectors exist once (the panel now uses the
  worker's Workday-safe injectCoverPdfIntoFileInput). history.js `addHistoryEntry` is the single
  tailoredHistory writer: one entry per run (`lastTailorRunId` for the panel, a fresh id per Smart
  Apply), cap 50, through JafStorage. Removed: autopilot-apply.js (unused), tmp/. UI audit notes → docs/.
  - **Adding panel code:** a new top-level `let/const` goes in panel-state.js (it loads before every
    function); new functions go in a topic file; event wiring goes at the end of panel-wiring-5.js.
  - **Adding worker code:** new handler files go in background.js's importScripts list, before job-scan.js.

- **v1.55.0 — sync fixes, per-task profiles, untrusted-text delimiters (Nov 2026):**
  - **Settings sync:** every Settings write goes through `JafStorage.set/remove` (options.js `save`/`drop`), so
    SYNC and ENCRYPT keys are marked dirty; before this a phone/address change in Settings never got pushed.
    Popup Smart Apply toggles, SOQ draft and theme too. Backup import accepts only the keys Settings exports.
  - **Dirty tracking (storage.js):** one storage key per group (`syncDirty_<group>`, atomic across worker and
    pages), cleared only if unchanged since the push started (`dirtySnapshot` → `clearDirty(groups, snap)`).
    Encrypted keys mark their own blob (`secure:pii|resume|pdf|tailoredHistory`). Legacy `syncMeta.dirty`
    migrates once. `JafStorage.set` marks/stamps only values that actually changed.
  - **Per-field merge (sync-merge.js, new):** per-key edit times (`syncT_<key>`, hybrid clock `syncClock`); the
    newer edit wins per field; remote stamps >5 min ahead are treated as now; a stamp with no value = cleared;
    no value and no stamp never clears the other side. Profiles: times travel in `profiles.data.__fieldTimes`
    (no schema change). Secure blobs: payload `{__v:2, data, t}`; v1 bare objects still read.
  - **sync-secure.js:** lists `name, updated_at` only; downloads a blob's ciphertext only to merge it; pushes only
    changed blobs; never blindly overwrites a newer remote blob; a removed PDF no longer comes back.
  - **Routine profile conflict** (pre-v1.55 untimed data only) shows as status 'conflict' and opens the chooser;
    it used to report 'ok' and stall profile sync forever.
  - **profile-builder.js (new, shared):** `profileText(profile, purpose, fields)`. Only 'fill' gets ENCRYPT-tier
    answers, and only those the form's fields ask for (`sensitiveFieldsAsked`). SSN is never in any prompt: the
    panel fills SSN fields locally (`ssnLocalFills`) or lists them in "Still needs you"; the worker drops SSN
    fields from fill requests. Fill rule 30 no longer hard-codes "Race is Asian".
  - **Untrusted text:** `untrusted(label, text)` (background.js) = `JafInstr.neutralize` + `=== LABEL (UNTRUSTED
    DATA) ===` markers, plus `UNTRUSTED_DATA_RULE` in the system prompt: fill fields + posting, cover letter, SOQ,
    email, follow-up, Gmail sync; scoring text neutralized inside its existing wrapper.
  - **Tests:** `npm test` (node:test): tests/sync.test.js, tests/prompts.test.js, tests/tailor-instructions.test.js.
  - **All devices should run v1.55+:** older builds ignore the v2 secure payload and `__fieldTimes`.

- **v1.54.0 — Tailoring instructions (per-run "Instructions (optional)" box):**
  - `tailor-instructions.js` (`JafInstr`, pure, loaded by background + popup + tests): combine box + ticked
    presets, hash, `neutralize()` (turns `===` / `%%JAF-REPORT` in the JD and the instructions into harmless text),
    the C1–C10 rules, `parseReport()`, `presentConflicts()`, `escapeTyped()`, `roleCompare()`, `buildBaseUpdate()`
    (clones an existing entry's markup — `\textbf{..} \hfill ..\\` or `\resumeSubheading` — and runs every typed
    value through `JafLatex.escapeText`; roles, projects, certifications, date updates; anything else → Resume Facts).
  - `handleTailorResume(..., instructions)`: with instructions, C1–C10 go before FINAL VALIDATION and a
    `=== CANDIDATE INSTRUCTIONS ===` section goes before the JD section in the user message. Without
    instructions the prompt is unchanged (the JD is still neutralized). Returns `{text, questions, instructions,
    instructionsHash}`; the R9 JSON gains an `instructions` object (applied, notApplied, conflicts, newFacts).
    The "Present" conflict and LaTeX escaping of typed text are also done in code.
  - Popup (`tailor-instructions-ui.js`): box (draft `tailorInstructionsDraft`, LOCAL), presets
    (`tailorInstructionPresets`, SYNC/settings), "Instructions applied" block in the Resume check (applied / not
    applied / conflicts / pages / new-role checks / base-vs-this-resume table), and the base-update card with a
    .tex diff: "Update base resume" | "This resume only". Nothing touches the base without that click.
    `lastTailorInstructions` (LOCAL) holds the last run; stale note when the box changes after a run.
  - Revision pass reuses the last run's instructions. Smart Apply uses ticked presets only.
  - No tailoring result cache exists (every Tailor is a fresh AI call); the hash is stored on the last run and on
    each `tailoredHistory` entry (`instructions`, `instructionsHash`).
  - Fixed: popup `saveTailoredHistory()` read `lastTailoredResume`, which the LaTeX-only popup never writes.
  - `ATS_TEXT_CHECK` now also returns `pages` (offscreen pdf.js `numPages`).
  - Settings follows `baseResumeTex` / `resumeFacts` / `resume` changes made from the popup, so a stale open
    Settings tab can't write the old value back.
  - Tests: `node tests/tailor-instructions.test.js` (no AI); `tests/tailor-test.html` → "Run instruction tests"
    (5 scenarios, about 5 AI calls + 2 compiles).

- **v1.53.0 — Resume source switch (LaTeX source | Uploaded PDF):**
  - Setting `resumeSource` ('tex' | 'pdf', SYNC/settings). `JafCheck.resumeSourceOf(st)` resolves it: the saved
    choice wins when that resume exists, else the .tex, else the PDF, else 'none'.
  - `resume-source.js` (`JafResumeSource.mount(el)`): the two-button switch, mounted in Settings
    (`#resumeSourceSwitch`, top of the Resume card) and the popup Tailor section (`#tailorResumeSource`).
    Both follow `chrome.storage.onChanged`; an option with nothing saved is disabled.
  - Background: `profileText()` leaves `RESUME_SLOT`; `callProvider()` (now async) fills it via
    `resolveResumeContent()`. LaTeX → the .tex's text, no PDF. PDF → Claude/Gemini get the PDF itself (no text),
    other providers get the PDF's extracted text. Mode 'text' (internal) = use `profile.resume` as given:
    the popup's after-score and job-scan's batch set it.
  - Tailoring: LaTeX → `systemLatexEdit` + template; PDF → `systemLatex` from the PDF (no template).
  - `getBaseResumePdf({from})`: LaTeX → compiled .tex (strict: no silent fallback to the uploaded PDF);
    PDF → the uploaded file. Settings prebuilds the LaTeX PDF with `from: 'tex'` regardless of the switch.
  - `RESUME_CONTEXT` message → `{mode, text}`; the Resume check and self-test use it (roles are compared
    only against a LaTeX base; PDF mode says "not compared").

- **v1.52.0 — the saved .tex is the single resume source:**
  - `getBaseResumePdf()` / `BASE_RESUME_PDF` (background.js): compiles `baseResumeTex` once per change and
    keeps it in `baseResumePdf` (LOCAL). Used by popup Fill (base upload when not tailoring) and the email
    attachment when "use tailored" is off. Uploaded `pdfBase64` is only a fallback when the compile fails.
    Settings builds it on load/save and shows `#baseResumePdfStatus`.
  - `resumeTextOf(profile)`: Resume Text, else `JafCheck.texToResumeText(baseResumeTex)`. Used by
    `profileText` and job-fit scoring. `callProvider` now attaches the PDF to Claude/Gemini only when there is
    no text version (saves ~5-9k tokens per call on a 3-page PDF).
  - Settings fills Resume Text from the .tex on save unless you typed your own (`resumeTexHash`, ENCRYPT,
    `resume` blob). Settings marks the `secure` group dirty for resume/baseResumeTex/resumeFacts/resumeTexHash.
  - "No resume found" checks (Settings + 4 popup paths) accept the .tex; popup profiles carry `baseResumeTex`.
  - `autopilot-apply.js` still reads `profile.pdfBase64`, but it is not loaded by background.js (dead code).

- **v1.51.0 — Resume review rules, Resume check report, Resume Facts (Oct 2026):**
  - **Tailoring prompt** (`handleTailorResume`): new REVIEW STANDARDS block R1–R9 after rule 35
    (target role first, lead with relevance, one 8–12 skills list, outcomes with only sourced
    numbers, verb variety, no AI phrasing, education dates, ATS-safe output, REPORT block).
    Rules 12, 21, 22, 26, 28, 37, 38 and the format lines were edited to match. Rules 1–6,
    rule 36, the JD wrappers and the source-preservation check are byte-identical to v1.50.
    Roles stay reverse-chronological; relevance moves sections and bullets only.
  - **REPORT block:** the model appends `%%JAF-REPORT` + one JSON line `{"questions":[...]}` after
    `\end{document}`. `splitTailorReport()` removes it (wherever it lands) and anything after
    `\end{document}`; `handleTailorResume` now returns `{ text, questions }`.
  - **Icons:** `JafLatex.stripIcons()` (latex-guard.js) removes \fa*, marvosym and bare
    moderncv icon commands from the body. Applied to tailored output and in `handleCompileLatex`.
    Icons and pdfLaTeX bitmap glyphs extract as junk characters (the base template's
    `\textbullet` came out as U+0088 x36). Fixed template: `\input{glyphtounicode}`,
    `\pdfgentounicode=1`, `\renewcommand{\textbullet}{\ensuremath{\bullet}}`, no `\phone{}`.
  - **Revision pass fix:** "Work these into my resume" never sent `baseResumeTex`, so it ran under
    the fresh-LaTeX prompt. `handleTailorResume` now loads it from storage when missing.
  - **Resume check** (`resume-check.js`, `JafCheck`, no AI calls): target role in summary, quantified
    bullets, skills count/duplicates, verbs >2 + weak openers, roles missing dates, skills not
    backed by a bullet, ATS text check (new `ATS_TEXT_CHECK` message: compile → offscreen pdf.js →
    junk chars / missing contacts / section order), tilde approximations, numbers not in sources,
    roles changed vs base. Shown in the popup (`#tailorCheckBox`) after Tailor and after the
    revision pass; stored as `lastTailorCheck`; never written into the resume. Questions get an
    answer box + "Save to Resume Facts".
  - **Resume Facts** (`resumeFacts`, Settings): ENCRYPT tier, in the `resume` secure blob. Added to
    the tailoring system prompt inside the candidate profile as `=== RESUME FACTS ===`. Settings
    writes go through raw `chrome.storage`, which does not mark sync dirty, so options.js marks
    `secure` dirty for this key (other Settings fields still don't — pre-existing gap).
  - **Self-test:** `tests/tailor-test.html` (open at `chrome-extension://<id>/tests/tailor-test.html`)
    tailors the saved base against 3 fixture postings (`tests/postings.js`) and grades the 6
    Part 5 criteria. About 9 AI calls + 3 compiles per run.

- **v1.44.0 — UI/motion pass (design tokens, type scale, contrast, decoration removal):**
  New `tokens.css` is the single source of colour, type, spacing, radius, depth and motion
  for all four surfaces. It REPLACED the per-file "DARK MODE (generated)" blocks — 279 lines
  of `!important` rules that matched on the literal text of inline style attributes and broke
  silently if a space was added. Dark mode is now a token swap under `:root.dark`; theme.js
  was not changed. 17 type sizes collapsed to a 5-step scale; secondary text moved off
  #888/#999/#aaa/#bbb (all failed WCAG AA) onto --ink-secondary #6b7280 (4.83:1). The brand
  gradient and 11 accent hues collapsed to one accent with four fixed meanings. 120 of 122
  emoji-as-icons removed from the UI surfaces (emoji in popup.js/background.js LLM prompts
  and theme.js's toggle glyph deliberately untouched). Motion was mostly deleted, per the
  frequency gate: the overdue-follow-up infinite pulse, the tracker hover lift, and six
  `transition: all` sites are gone; the progress bar moved from animating `width` to
  `scaleX`. One addition: a modal entrance. prefers-reduced-motion and hover gating now
  exist product-wide (both were entirely absent). See UI_AUDIT_PHASE1_VERIFIED.md.

- **v1.43.0 — "Compile & Upload" retry fix (compile cache + decoupled upload):**
  - ROOT CAUSE: compile and upload were one atomic step — a successful compile was DISCARDED when no upload field was found, so the retry recompiled from scratch. The retry then failed because the popup loses focus when you click the page/file dialog, which kills the popup's in-flight `await sendMessage` and surfaces as "compile failed" (no LaTeX detail in the error confirmed it was the request dying, not a document error). Waiting didn't help, so it was never texlive.net throttling.
  - `handleCompileLatex` now caches compiled PDFs by source hash — in-memory `COMPILE_CACHE` + `chrome.storage.local.compileCache` (last 3, survives worker eviction). Identical source = instant return, no network.
  - popup `tailorCompileUploadBtn` keeps the compiled PDF in `lastCompiled {key,b64}`; if the source hash matches it skips the compile entirely and goes straight to upload. A failed upload now KEEPS the PDF and says "PDF compiled and kept — click the resume upload box, then press again (no recompile)". Error text also hints to keep the popup open.
  - NOTE: same pattern still exists in the SOQ/CL compile buttons (`soqPdfBase64`, `clPdfBase64`) — they'd benefit from the same reuse, but the background cache already makes their retries network-free.


## File Map (v1.56.0 — trust this over older notes)

```
manifest.json            MV3 manifest
background.js            Service worker entry: importScripts list, side panel, PDF offscreen doc, message router
  bg-common.js           resume source per the switch, deAiDashes, enforceLimit, parseJSON, untrusted(), banned vocab
  bg-providers.js        callProvider + OpenAI-compatible / Claude / Groq / Gemini callers
  bg-analyze.js          job-fit scoring (handleAnalyzeJob, also used by job-scan.js)
  bg-fill.js             relays the fill engine's AI prompt (JAF_AI → handleEngineAI)
  bg-writing.js          cover letter, SOQ, application email, follow-up
  bg-tailor.js           resume tailoring rules + handleTailorResume + splitTailorReport
  bg-latex.js            LaTeX compile (cache/retry/diagnosis) + base resume PDF
  bg-smart-apply.js      Smart Apply (tailor → compile → upload in the worker)
  bg-gmail.js            Gmail OAuth, account detection, send, Gmail sync
  job-scan.js            careers-site scan engine
Shared (worker + pages)
  storage.js             key table + tiers, JafStorage, dirty tracking, per-field edit times
  profile-builder.js     profileText(profile, purpose, fields), SSN + sensitive-field helpers
  history.js             addHistoryEntry — the only tailoredHistory writer
  docgen.js              coverToPdf, resumeToPdf, clToLatex, soqToLatex
  page-inject.js         functions injected into job pages (PDF/cover letter/SOQ uploads)
  resume-check.js        Resume check (no AI)       tailor-instructions.js   per-run instructions (JafInstr)
  latex-guard.js         LaTeX escape/validate/repair   usage-tracking.js    token log
  sync-*.js              sync: auth, api, crypto, merge, settings (profile), secure (blobs), jobs, engine, ui
popup.html               Side panel. Scripts, in order: panel-context, latex-guard, resume-check,
                         tailor-instructions(+ -ui), profile-builder, history, resume-source, storage,
                         docgen, page-inject, panel-state, panel-core, panel-docs, panel-tailor-check,
                         vendor/jaf-core (match, facts, rules, plan, ai, fill), panel-fill,
                         panel-wiring-1..5, theme
  panel-fill.js          Fill: host for the shared engine (every frame, AI via the worker)
vendor/jaf-core/         shared fill engine, copied from the jaf-core repo by npm run sync-core
                         (hash-checked by npm run check; edit jaf-core, never the copy).
                         page-collect.js + page-apply.js are injected into job pages.
  panel-state.js         top-level element handles + state (all let/const; loads before any function runs)
  panel-*.js             the old popup.js, moved verbatim (functions first, wiring in original order)
options.html / .js       Settings     tracker.html / .js   tracker     job-search.html / .js   careers scan
content.js               LinkedIn / Indeed Easy Apply detection
tests/                   npm test (node:test): *.test.js; tailor-test.html runs in the extension;
                         npm run baseline: fill accuracy before (v1.58) and after on tests/fixtures/baseline
Unwired (loaded by nothing): autopilot.html, autopilot-ui.js, autopilot.js, jobright-apply.js
```

---

## User Profile (Hardip Singh Dhaliwal)

- **Email**: hsingh061600@gmail.com
- **Phone**: 559-574-0950
- **Location**: Fresno, CA
- **Work Auth**: US Citizen
- **LinkedIn**: LinkedIn.com/in/hardip-singh-457a19349
- **GitHub**: GitHub.com/HardipSinghDhaliwal
- **AI Provider**: Claude (API key saved in extension storage)
- **Education**: B.S. Computer Science, CSU Fresno, 2024, GPA 3.4
- **Current Job**: Dispatcher / Logistics Coordinator, Khalsa Transportation Inc., Jan 2026–Present
- **Previous**: USDA Research Assistant (Jan–May 2024), Verizon via Alorica (Mar 2019–Dec 2022)
- **Desired Title**: Software Engineer
- **Salary**: $85,000
- **Languages**: English, Punjabi

---

## All Features (fully implemented)

### 1. Auto-Fill Forms
- Content script collects all form fields from every frame (handles iframes: Workday, iCIMS, etc.)
- Sends fields + full profile to AI → returns JSON fill map → applies fills using native React/Vue-compatible setter
- Handles: text, select, radio, checkbox
- Injects saved resume PDF into file upload inputs
- **Eligibility detector**: keyword-matches yes/no questions (age, transport, background check, drug test) and fills them client-side without AI
- AI uses general knowledge to fill employer addresses, phone numbers, job duties, reasons for leaving when not in profile

### 2. Job Fit Analysis (popup → "🎯 Job Fit")
- Paste or grab job description from current page
- AI returns: match score (0–100), match level label, matched keywords (green chips), missing keywords (red chips), salary range estimate
- Score circle color-codes green/yellow/red

### 3. Cover Letter Generation (popup → "📝 Cover Letter")
- Two styles selectable via A/B toggle buttons:
  - **Style A**: Achievement-focused (numbers-forward, direct)
  - **Style B**: Story/narrative (warm, human)
- Editable preview before copy/save
- Style saved as `lastCoverLetterStyle` in storage for A/B tracking
- Options: Copy, Fill Text (auto-type into page), Export as .txt / .doc / .pdf

### 4. Email Application (popup → "📧 Email")
- Paste job description → AI writes application email
- Preview subject + body, edit before sending
- **Attachment options (new):**
  - ☑ Resume (PDF) — checked by default, shows saved filename
  - ☐ Cover Letter — expands panel with Style A/B selector and Generate button
  - Cover letter generation uses the EXACT same logic as the Cover Letter button: full profile keys, same API key/resume validation, same A/B tracking
  - Preview is editable before sending
  - Warning if cover letter selected but not yet generated
- "From:" dropdown lists all connected Gmail accounts
- Sends via Gmail API with selected attachments

### 5. Easy Apply Automation (popup → "⚡ Easy Apply")
- Content script detects LinkedIn/Indeed Easy Apply buttons on page
- Popup shows ⚡ button only when detected
- Clicks Apply, walks multi-step form using auto-fill logic
- **Stops before submitting** — shows "Confirm & Submit" confirmation bar
- After submit, auto-triggers "Log It" flow to add to tracker

### 6. Application Tracker (popup → "📊 Tracker" → opens tracker.html)
- Full-page dashboard showing all tracked applications
- **Stat cards at top (Total / Applied / Interview / Offer / Rejected)** — clicking any card filters the table to that status; active card gets an outline highlight; clicking Total resets to all
- Fields per application: Company, Job Title, Status, Date, URL, Location, Notes, Cover Letter Style, Got Response
- Inline status dropdown — change status without opening edit form
- Sort by company or date (click column headers)
- Search by company/job title/location
- Filter dropdown also syncs with stat card clicks
- Export to CSV
- Empty state shown when no results match filter

### 7. Follow-Up Email (tracker → "📩 Follow Up" button per row)
- Only shows for Applied applications with no response
- Pulses orange after 5+ days since application
- Button label shows days elapsed (e.g. "📩 Follow Up (7d)")
- Smart email pre-fill: checks `recruiterEmail` on app → checks notes for human email → extracts `careers@domain` from job URL → warns if no-reply/ATS
- AI generates personalized follow-up (company, job title, days elapsed, notes)
- **Attachment options in modal (new):**
  - Resume checkbox → shows saved filename as confirmation
  - Cover Letter checkbox → expands panel with Style A/B + Generate + editable preview
  - Sends with whichever attachments selected
- Saves recruiter email and logs follow-up date in notes after sending

### 8. Gmail Sync (tracker → "📧 Sync Gmail")
- Searches **entire Gmail history** (no date limit, no result cap)
- Paginates through all results (500 per page via `nextPageToken` loop)
- Fetches metadata for every email in batches of 20
- AI parses in batches of 50 to stay within token limits
- Preview modal before importing — checkboxes per detected application
- De-duplicates against existing tracker entries by company name

### 9. Multi-Gmail Account Support (Settings → Connected Gmail Accounts)
- "Connect Account" triggers OAuth with `prompt: 'select_account'`
- Fetches email via userinfo API, saves to `gmailAccounts` array in storage
- Set Default (★) — used for all sends unless overridden
- "From:" dropdown in both popup email and tracker follow-up modal

### 10. A/B Cover Letter Analytics (tracker)
- Shows when enough A/B data exists (1+ of either style)
- Compares response rates between Style A and Style B
- Highlights winner and percentage difference
- Shows "need 3+ for stats" when data is thin

### 11. AI-Tailored Resume (popup → "✨ Tailor Resume" — standalone section, v1.4.0)
- Own toggle button (row with ⚡ Easy Apply) and own section: works for BOTH website applications and email applications
- Own job description input with 📋 Grab from Page (saved as `savedTailorDesc`)
- Two output formats via A/B-style picker (persisted as `lastTailoredFormat`):
  - **📄 Plain (ATS)** — plain-text resume; exports 📋 Copy / ⬇️ .txt / ⬇️ .pdf, plus **⬆️ Upload to Page (.pdf)** which converts the text to PDF and injects it into the page's resume file input (`injectPdfIntoFileInput`, all frames) — this is the website-application flow
  - **🍃 LaTeX (Overleaf)** — optional; AI outputs a complete compilable single-file .tex (pdfLaTeX, common packages only); exports ⬇️ .tex and **🍃 Copy & Open Overleaf** (copies source, opens overleaf.com/project)
- **v1.5.0:** all tailored-resume PDF output (⬇️ .pdf, ⬆️ Upload to Page, email attach) uses `resumeToPdf()` in popup.js — a purpose-built formatted PDF generator (base-14 Helvetica/Helvetica-Bold, no libraries): centered bold name, contact line, ruled ALL-CAPS section headers, bold role/date subheadings, hanging-indent bullets, multi-page. It parses the plain-text structure the AI emits (name first line, contact second, ALL-CAPS sections, "- " bullets). `coverToPdf()` remains for cover letters only. This makes Overleaf unnecessary for producing a polished PDF
- **v1.6.0:** professional filenames + integrated cover letter:
  - `candidateFileName(suffix)` in popup.js builds filenames from the profile's `fullName` (e.g. `Hardip_Singh_Dhaliwal_Resume.pdf`) — nothing says "tailored" anywhere the recruiter can see. Used by all tailor exports, Upload to Page, email resume attach, and email CL attach (new `coverLetterName` param on `handleSendEmail`; tracker follow-up falls back to `Cover_Letter.txt`)
  - Cover letter lives in the Tailor section: "Also write cover letter" checkbox (default on) + Style A/B select. The ✨ button fires GENERATE_TAILORED_RESUME and GENERATE_COVER_LETTER **in parallel** (Promise.all); results land in two editable panels. CL panel actions: 📋 Copy / ⬇️ .pdf (`coverToPdf`) / ⬆️ Upload to Page (`injectCoverFile` targets cover-letter file inputs). CL text persists as `lastTailorCL`; style saved to `lastCoverLetterStyle` for A/B tracking
- **v1.7.0:** ATS scoring, gap-fix loop, resume history:
  - **Before/after ATS score** (plain mode only): generation fires a third parallel ANALYZE_JOB with the BASE resume; after the tailored resume arrives, a second ANALYZE_JOB scores it (profile.resume overridden with tailored text, pdfBase64 nulled so the old PDF isn't read). Score row shows "🎯 ATS Match before → after" with delta color-coding (+<5 flags "⚠️ low gain"). Persisted as `lastTailorScores` {before, after, missing, company, jobTitle}. ANALYZE_JOB JSON now also returns `company` and `job_title`
  - **Fix-the-gaps loop**: still-missing keywords render as red chips + "🔧 Work these into my resume" button → GENERATE_TAILORED_RESUME with `fixKeywords` + `currentDraft` params triggers a REVISION PASS prompt (work keywords in ONLY where truthful, keep structure) → auto re-scores and updates chips
  - **Resume history**: `saveTailoredHistory()` runs on successful ⬆️ Upload to Page and tailored email send. Saves to `tailoredHistory` (max 50): {id, company, jobTitle, date, scoreBefore/After, resumeText, coverLetter}. Company/title come from the ATS analysis. Tracker rows show a 📄 button (company-name match, case-insensitive substring both ways) → `resumeModal` with the exact resume/CL sent, score, copy + .txt download
- **v1.8.0 — Certifications & Licenses:**
  - Settings card "📜 Certifications & Licenses": multi-file PDF upload (click or drag-drop, 5MB/file, same-name replaces), list with per-file Remove. Stored as `certifications` [{name, base64}]; `certNames` (comma-separated, no .pdf) auto-maintained and fed into `profileText` ("Certifications & Licenses" line) so form-fill AI knows what the candidate holds. Both keys included in backup export/import. Added `unlimitedStorage` permission
  - Popup "📜 Certs" section: lists saved certs with checkboxes → "⬆️ Upload Selected to Page" injects them via `injectCertFiles` (all frames): targets file inputs matching cert/license/credential/qualif/transcript/diploma, falls back to generic non-resume inputs; uses one `multiple` input for all files or distributes across inputs
  - Email attachments: "📜 Certifications" checkbox attaches all saved certs; `handleSendEmail` gained `extraAttachments` [{name, base64, mime}] param (works for SEND_FOLLOWUP too if ever passed)
- **v1.9.0 — Jobright-style tailoring + skip-filled fields:**
  - Tailoring prompt (`contentRules` in handleTailorResume) rewritten after analyzing a Jobright-tailored resume vs Hardip's own for an MD Anderson IAM job. Now enforces: verbatim keyword lifting from the posting, summary-first strategy (degree + strongest relevant cert + job's domain phrase in sentence one, never lead with unrelated experience), competencies ordered by job relevance, "familiarity with X" framing for adjacent skills, cutting references/irrelevant blocks, CERTIFICATIONS section elevated when posting emphasizes certs. Explicitly HARDENED against Jobright's bad behavior: never alter dates/durations, never invent duties (Jobright stretched a 1-day contract to 2 years — background-check risk)
  - Auto-fill now SKIPS already-filled fields: `collectFormFields` ignores text/textarea with values, selects with a real (non-placeholder) selection, radio groups with a checked option, checked checkboxes. `applyFills` additionally refuses to overwrite non-empty fields it didn't fill itself (`data-ai-filled` marker exempt). Benefits both ✨ Fill and ⚡ Easy Apply
- **v1.10.0 — Tailor within the user's own LaTeX template:**
  - New Settings field "Resume LaTeX Source" (`baseResumeTex` in FIELDS/storage) — Hardip pastes his Overleaf .tex there
  - In LaTeX tailor mode, if `baseResumeTex` exists, `handleTailorResume` uses `systemLatexEdit`: edits the EXISTING source's content (posting-vocabulary tailoring per contentRules) while preserving documentclass/preamble/fonts/layout/custom commands — like Jobright edits the user's own template rather than regenerating. Without a saved source, falls back to fresh-LaTeX generation as before
  - `baseResumeTex` added to popup tailor PROFILE_KEYS; appended to the user message as "CANDIDATE'S EXISTING LATEX RESUME SOURCE"
- **v1.11.0 — In-extension LaTeX compilation (no Overleaf round trip):**
  - `COMPILE_LATEX` message → `handleCompileLatex(source)` in background.js: POSTs the .tex to **texlive.net/cgi-bin/latexcgi** (pdflatex, the service behind learnlatex.org — same TeXLive engine family as Overleaf); verifies %PDF magic bytes; falls back to **latexonline.cc** GET; surfaces the first `!` LaTeX error line on failure
  - Popup LaTeX mode gains "🍃 Compile & Download PDF" (`tailorCompileBtn`, latex-only via refreshTailorFormatUI) — downloads via `downloadBase64` as `<Name>_Resume.pdf`
  - host_permissions added: texlive.net, latexonline.cc. NOTE: resume content is sent to these public services when compiling
  - Untestable from the Cowork sandbox (texlive.net blocked by its allowlist) — verified against the documented latexcgi API; user-side testing required
- **v1.12.0:** LaTeX mode also gets "⬆️ Compile & Upload to Page" (`tailorCompileUploadBtn`): COMPILE_LATEX → injects the compiled PDF into the page's resume file input via `injectPdfIntoFileInput` (all frames), saves to resume history on success — full website-application flow without leaving the popup even for LaTeX users
- **v1.12.1 (bugfix):** "📋 Grab from Page" now runs in ALL frames and picks the frame with the longest description — iCIMS (e.g. careers-cotiviti.icims.com) and similar ATSs render the job description inside an iframe, so the top-frame-only grab returned nothing
- **v1.12.2 (Paycom fill fixes):** after required-field errors on a Paycom application:
  - Consent/acknowledgment checkboxes (acknowledge, agree, certify, consent, disclosure, terms, authorize, "i have read", confirm) are auto-checked client-side alongside the eligibility radios — no AI round trip
  - `applyFills` text/select fills now simulate real typing: focus() + focus event → native setter → `InputEvent('input', {inputType:'insertText'})` (fallback plain Event) → keyup → change → blur — SPA ATS frameworks (Paycom etc.) ignore bare value assignment
  - FILL_FORM prompt rules 17–19: MM/DD/YYYY date format (match placeholder format if shown), month/year dates → 1st of month, current-job end date → "Present" in text fields / __SKIP__ + "currently employed" checkbox for strict date fields, consent checkboxes always "true"
- **v1.12.3 (Paycom round 2):**
  - Custom checkbox support: `collectFormFields` now also collects `[role="checkbox"]` non-input elements (idx `cbx:<order-index>`, labels from aria-label/labelledby/closest label/parent text); `applyFills` clicks them. Fixes "Acknowledge Disclosure"-type widgets that aren't real checkboxes
  - Prompt rule 18 updated (required strict-date end date with no "current" checkbox → today's date as last resort) + new rules 20 (Referral Source never skipped — "Job Board"/"Indeed"/closest select option) and 21 (Job Duties never skipped — summarize from resume)
  - **Post-fill report**: after filling, `reportEmptyRequired` runs in all frames and lists required-but-still-empty fields (inputs/textareas/selects/radio groups/custom checkboxes) in the status bar: "⚠️ Still needs you: X · Y · Z" — tells the user exactly what to finish by hand and gives concrete debugging info for future fixes
- **v1.41.0 — cover-letter rubric + surfaced tier errors:**
  - `handleCoverLetter` prompt rebuilt around a strict hiring-manager rubric: 4-paragraph structure (hook / evidence-with-numbers / differentiator+Swap-Test / close ≤45 words), ≤8 tools by exact posting strings, full banned-vocabulary list, language mechanics (≤20-word avg, active voice, ≤2 em dashes, ≤1 "not just X but Y", no adverb-adjective stacking), content prohibitions, signature block, and an internal validate-then-regenerate pass. Outputs the clean letter ONLY (kept single-letter output so preview/PDF/copy/upload still work — the 3-part "Gaps & Verify / Validation report" contract was intentionally NOT surfaced in-extension; could be a future side panel). Style A = evidence-led open, Style B = operational-observation open; both obey the rubric. deAiDashes still strips em dashes.
  - **Silent tier-failure fixed:** in two-tier fill, if the fast or quality model call errored it was dropped silently (this is why Claude — out of tokens — left the essay questions blank while free models filled the rest). The merge now collects those errors into `result.warning`, and the popup shows "⚠️ A model call failed — some answers were skipped… check that provider's key/credits" after the fill.
- **v1.40.0 — Cerebras default model fix:** `llama-3.3-70b` was retired from Cerebras's free/public endpoint (now a paid Dedicated Endpoint → HTTP 404 "no access"). Default changed to `gpt-oss-120b` (free-tier). Current free Cerebras models: `gpt-oss-120b`, `llama3.1-8b`, `qwen-3-235b-a22b-instruct-2507`, `zai-glm-4.7`.
- **v1.39.0 — Show/Hide on all six key boxes:** added Show buttons + `toggleVisibility` handlers for Cerebras/OpenRouter/DeepSeek (toggleCerebrasKey/toggleOpenrouterKey/toggleDeepseekKey) so every provider's key input behaves identically.
- **v1.38.0 — unified AI Provider settings (one clean section):** removed the old 3-tab switcher; the AI Provider card is now the ⚡Fast/🧠Quality dropdowns (all 6 providers) + a flat list of all six API-key boxes (Cerebras/OpenRouter/DeepSeek each with an optional model box). options.js: tab listeners guarded with `?.`, `aiProvider` now mirrors `qualityProvider`, soft "add a key for X" notice instead of hard gsk_/sk-ant validation. Popup header pill shows the Quality model (all six) and opens Settings on click.
- **v1.37.0 — configurable models + clearer errors:** `cerebrasModel`/`openrouterModel`/`deepseekModel` settings (callProvider falls back to defaults). `callOpenAICompat` error now shows the failing model + HTTP status. Fixes Cerebras 404s from churned model IDs — user pastes the exact model from the provider dashboard.
- **v1.36.0 — reach every frame + retry (iCIMS "no fields" fix, part 2):** the fill now enumerates EVERY frame via `chrome.webNavigation.getAllFrames` and injects per-frame (reaches nested/srcdoc frames allFrames can miss), and retries ~4× with 800ms waits while the form renders. Added `webNavigation` permission. "No fields" message now reports the frame count for diagnosis.
- **v1.35.0 — inject into cross-origin iframes (fixes iCIMS "no fields found"):**
  - Added `"https://*/*"` and `"http://*/*"` to `host_permissions`. Before, the extension relied on `activeTab`, which only covers the top frame + same-origin frames — so ATSes that render the application inside a CROSS-ORIGIN iframe (iCIMS especially; also some Workday/SmartRecruiters embeds) returned zero fields because `executeScript({allFrames:true})` couldn't inject into that frame. Broad host perms let it reach every frame. NOTE: reloading the extension will prompt Chrome to re-approve ("read and change data on all websites") — expected for a form-filler.
- **v1.34.0 — more providers + neutral labels:**
  - Added Cerebras, OpenRouter, DeepSeek (all OpenAI-compatible). New `callOpenAICompat(url,key,model,headers,system,user,raw)` + `callProvider(provider,profile,system,user,raw,pdf)` dispatcher in background.js — every handler now routes through `callProvider` (5 standard switch blocks + null-pdf block + Gmail-sync batch + handleFillForm callP all refactored). Keys: `cerebrasKey`/`openrouterKey`/`deepseekKey`. Models: Cerebras `llama-3.3-70b`, OpenRouter `meta-llama/llama-3.3-70b-instruct:free`, DeepSeek `deepseek-chat`. `host_permissions` += api.cerebras.ai, openrouter.ai, api.deepseek.com.
  - Settings: the ⚡ Fast / 🧠 Quality dropdowns now list all six providers by NAME only (dropped the "(free/paid/fast)" tags — a user could be on any plan), plus password inputs for the three new keys. Registered in options.js FIELDS and popup.js PROFILE_KEYS (added after groqKey everywhere).
  - callProvider throws a clear "No <Provider> API key — set it in Settings" if the selected provider has no key. New providers are text-only (no PDF vision) — they use the resume TEXT like Groq does.
- **v1.33.0 — two-tier AI routing (fast/free for simple fields, quality/paid for essays):**
  - Settings → AI Provider now has two dropdowns: ⚡ Fast model (simple fields) and 🧠 Quality model (essays & documents), saved as `fastProvider` / `qualityProvider` (each = groq|gemini|claude; both default to `aiProvider` when unset → original single-call behavior, fully backward compatible).
  - `handleFillForm`: if fastP===qualP, one call as before. Else TWO calls — essay/open-ended fields (textarea, ce:, wordLimit, or "why/describe/explain/…") AND sensitive fields (SSN/DOB/driver's license) go to the QUALITY model with the FULL profile; everything else goes to the FAST model with a LEAN profile (`leanProfileText` strips SSN/DOB/DL — a yes/no or city field never needs them, and they never reach the cheaper tier). Results merged; post-processing unchanged.
  - Generators routed to QUALITY: cover letter, tailored résumé, SOQ, job-fit analysis, follow-up email, application email (`profile.qualityProvider || aiProvider`). Bulk `handleSyncGmail` routed to FAST (cheap, high volume). `fastProvider`/`qualityProvider` added to popup PROFILE_KEYS.
- **v1.32.0 — repeated-section fix (stop duplicating the same job across employer blocks):**
  - `collectFormFields` now, at the end, handles repeated sections: (a) any label that appears more than once gets `occurrence` / `occurrenceTotal` (e.g. 2 of 3) so the AI aligns a DIFFERENT history entry per block; (b) already-filled siblings of an empty field are surfaced as read-only context rows `{idx:'ctx:N', filled:true, value}` (capped 30) so the AI won't reuse a value that's already on the form. `ctx:` idx matches no applyFills branch, so it's never written.
  - FILL_FORM prompt rule 33: for repeated employer/education/reference sections, fill each occurrence with a different entry (occurrence 1 = most recent), never duplicate, `__SKIP__` extras; `filled:true`/`ctx:` rows are context-only (don't answer them, don't reuse their value). Confirm-type duplicates (Confirm Email) still repeat.
- **v1.31.0 — SOQ (Statement of Qualifications) — ported from the home build:**
  - New popup section (🏛️ SOQ toggle, next to 📜 Certs): paste/grab the SOQ prompt(s)/criteria, ✨ Generate SOQ, editable preview with live word count (target ≤550), 📋 Copy / ⬇️ .pdf / ⬆️ Upload to Page. Also an SOQ attachment checkbox in the Email section.
  - `background.js`: GENERATE_SOQ handler + `handleGenerateSOQ` (narrative first-person SOQ prompt for government/CA-state jobs — strictly prose, no lists, ≤550 words, truthful, mirrors posting terminology; deAiDashes'd).
  - `bg-lib.js` + `popup.js` (kept in sync): `soqToLatex` (12pt one-page LaTeX with centered header) and `injectSoqPdfIntoFileInput` (keyword match soq/statement/qualif/supplemental, fallback to a spare non-resume/non-cover file input). `popup.js` adds `soqPdfBase64` (COMPILE_LATEX), all SOQ handlers, and a reverse-close listener so opening another section closes SOQ. Storage keys: `savedSoqPrompt`, `lastSOQ`.
  - Email send: SOQ attaches as a LaTeX-compiled PDF via `extraAttachments` (compile failure blocks send, LaTeX-only rule).
  - NOTE: source folder job-application-filler2 was v1.20; ported surgically into v1.30 (no wholesale file copy, since v1.30 had diverged with the matcher/injector/dark-mode work).
- **v1.30.0 — resume upload: drag-drop fallback for widget uploaders (PCRecruiter etc.):**
  - `injectPdfIntoFileInput` (BOTH bg-lib.js and popup.js copies) now, if no settable `<input type="file">` works, simulates a drag-drop of the PDF onto the upload container (elements matching upload/attach/drop/jabber/resume). Covers PCRecruiter "AttachmentJabber", plupload, Dropzone.js, jQuery File Upload — widgets that read the drop's dataTransfer instead of a file input. Uses `DragEvent` with `dataTransfer` (falls back to defineProperty).
  - LIMITATION (told to Hardip): if a site's upload is a button that opens the native OS file dialog with NO underlying file input and NO HTML5 dropzone, no extension can automate it — manual upload only. Needs live confirmation on PCRecruiter (cfstaffing) whether the drop path takes.
- **v1.29.0 — shared robust matcher for ALL dropdown/choice fields (not just Workday):**
  - Extracted the v1.28 scorer into one `pickBest(answer, items, getText)` helper at the top of `applyFills` (punctuation-insensitive, whole-word so male≠female, negation-aware, token-overlap fallback). Now used by: native `<select>` (NEW — previously it just did `el.value = answer`, which silently failed whenever option text ≠ value; now matches by option text then value and dispatches input/change), react-select **comboboxes** (replaced the weak exact-then-includes matcher), **radio groups** (replaced exact+single-candidate-substring), and **Workday wd:** dropdowns. So the male/female and negation fixes apply on every site, every widget type.
  - Offline-verified 9/9 across Male/Female, Yes/No, veteran (terse + long), disability long text, ethnicity, race.
- **v1.28.0 — dropdown matcher: punctuation-insensitive + token overlap + NEGATION-AWARE:**
  - Confirmed via Hardip's exported config that his EEO fields ARE all set correctly (gender Male, race Asian, veteran "I am not a protected veteran", disability full CC-305 text). The Workday mis-fills were matching bugs, not data.
  - `applyFills` wd: option matching now canonicalises punctuation (commas/periods/curly apostrophes) and adds a token-overlap tier, so long EEO option phrasings match. CRITICAL: added negation polarity — a negative answer ("...not a protected veteran") can NEVER match an affirmative option ("Protected Veteran") on the fuzzy tiers (`negOf()` gate), which would otherwise record the opposite of the truth on ATSes with terse options. Verified offline 9/9 (Male/Female, Yes/No, veteran terse+long, disability long, ethnicity, race).
  - v1.27's Gender→Male / Race→Asian profileText defaults are now just harmless fallbacks (his real values are used).
- **v1.27.0 — Gender default + fix male/female mis-match on dropdowns:**
  - `profileText` now defaults **Gender to "Male"** when the profile has none (Hardip's value; same pattern as Race → Asian). The wrong "Female" was the AI guessing on an empty profile field.
  - **Fixed the substring trap**: "male" is a substring of "female", so the old Workday option matcher (`includes`) could pick the wrong one. `applyFills` wd: matching is now a scored match — exact (1000) → whole-word `\b` containment (800, so "male" won't hit "female") → prefix (600) → plain substring shorter-preferred (400) → answer-contains-option (300). Verified offline: Male→Male, male→Male, Female→Female, veteran long-text and "Decline to self-identify" all match correctly.
  - Veteran status already defaults to "I am not a protected veteran" in profileText and is covered by rule 30 (always answer EEO); the better matching should make it land in the Workday dropdown now. If it still misses, the field likely wasn't detected on that page — needs a live look.
- **v1.26.0 — Workday "Select One" dropdown support:**
  - Workday application questions use custom button dropdowns (`aria-haspopup="listbox"`), not `<select>` — so nothing was detecting/filling them (only the textarea filled). `collectFormFields` now collects any visible `[aria-haspopup="listbox"]` control still showing "Select One"/empty as a field `{idx:'wd:<pos>', type:'wdselect'}`, with the label pulled from the enclosing `[data-automation-id^="formField"]` container. These route to the AI (the client-side eligibility path only grabs radio/checkbox).
  - `applyFills` handles `wd:` async: scrollIntoView → pointerdown/mousedown/mouseup/click to open → ArrowDown → poll up to ~2.2s for the listbox options (`[role=option]`, `[data-automation-id*=promptOption]`, `[data-automation-id=menuItem]`, `[class*=__option]`) → click the exact/substring match; Escape if none. Index alignment: both functions query the same selector in the same order.
  - Prompt rule 32: wd: fields = hidden-option dropdowns; answer with the exact short option text (Yes/No/country/etc.), apply eligibility defaults, never true/false.
  - UNTESTED on live Workday (no Chrome here) — needs Hardip to confirm the open/click sequence matches his Workday tenant's option markup.
- **v1.25.0 — Workday cover-letter fix + resume-checkbox gating (bug fixes):**
  - **Resume checkbox now also gates the plain stored-résumé upload** in the normal fill (popup.js): `injectPdfIntoFileInput` for `pdfBase64` only runs when `smartResumeChk` is checked. Fixes "a résumé was added even though Resume was unchecked" when Smart Apply wasn't engaged.
  - **CL no longer lands in the wrong field**: `injectCoverPdfIntoFileInput` dropped its generic "any non-résumé file input" fallback — it now only targets inputs explicitly labeled cover/letter/motivation/statement (and not résumé). That fallback was dumping the cover letter into an unrelated Workday file input.
  - **Workday "Resume/CV" multi-file support** ('doc-multi'): `scanCoverLetterTarget` now returns 'doc-multi' when the only document target is a `multiple` file dropzone (Workday). `handleSmartApply` routes the CL there via new `injectCoverPdfIntoDocArea` (adds the CL as an extra file; Workday keeps the already-uploaded résumé in its own state). Guarded: if résumé is also being uploaded (`wantResume`), the résumé owns that shared area and the CL is skipped to avoid a clash — so this path is for the "cover letter only" case (Resume unchecked).
  - UNTESTED on live Workday (no Chrome in the build env) — the append-vs-replace behavior of Workday's dropzone needs Hardip's confirmation.
- **v1.24.0 — Smart Apply document checkboxes (📄 Resume / ✍️ Cover letter):**
  - Two checkboxes under the Smart Apply toggle in popup.html (`smartResumeChk`, `smartCLChk`, both default ON, persisted as `smartResumeEnabled`/`smartCLEnabled`). "Include: 📄 Resume  ✍️ Cover letter".
  - The `SMART_APPLY` message carries `includeResume`/`includeCoverLetter`; `handleSmartApply(…, opts)` skips resume tailoring/upload when resume is off, and skips the CL scan+generation when cover letter is off. Cover letter, when on, still respects the v1.23 target scan (only made if a CL field exists) — so no wasted tokens.
  - Use case: multi-step apps where resume is on step 1 and cover letter on a later step — uncheck Resume on the CL step so only the cover letter is generated/uploaded.
  - Status reflects choices: "📄 resume off" / "✍️ cover letter off" (unchecked) vs "no cover-letter field (skipped)" (on but no field). `smartApplyStatus` gained `resumeOff`/`clOff`.
- **v1.23.0 — Smart Apply: cover letter only when the form can take one (no wasted tokens):**
  - `handleSmartApply` now scans the page for a cover-letter target BEFORE generating the CL (`scanForCLTarget` → `scanCoverLetterTarget` in bg-lib.js, all frames): 'file' (a cover-letter file input), 'textarea' (an explicit cover-letter textarea), or null. Resume tailoring runs in parallel with the scan, so no added wall-clock.
  - If null → the cover letter is NOT generated and NOT compiled (the token/compile waste Hardip flagged). If 'file' → compile to PDF + inject as before. If 'textarea' → type the CL text straight into the box via new `injectCoverTextIntoTextarea` (no compile). CL target detection is conservative (explicit "cover letter" wording) so it won't fight the normal fill's open-ended answers.
  - Status now reports "✍️ no cover-letter field (skipped)" when there was nowhere to put one (both popup renderSA blocks). `smartApplyStatus` gained `clSkipped`/`clTarget`.
- **v1.22.0 — URL formatting fix + EEO race always-answered:**
  - `fullUrl(v)` in background.js turns a bare handle/domain into a complete `https://` URL (LinkedIn → `https://www.linkedin.com/…`, GitHub → `https://github.com/…`, others → `https://<domain>`). Applied in `profileText` (so the AI sees full URLs) AND as a post-fill safety net in `handleFillForm` for any field whose type is `url` or whose label/name/htmlContext/axLabel mentions linkedin/github/portfolio/website/url. Fixes ATS validators rejecting bare "LinkedIn.com/in/…".
  - Prompt rule 31: URL/link fields must output a complete https:// URL, never a bare domain.
  - Race: `profileText` now defaults Race to "Asian" when the profile has none (Hardip's choice). Prompt rule 30: voluntary EEO self-ID (gender, race, ethnicity, Hispanic/Latino, veteran, disability) must ALWAYS be answered from profile values, never skipped; fall back to "Decline to self-identify" only if truly unknown. Fixes the AcuityMD/Greenhouse "Please identify your race" combobox being left blank.
- **v1.21.0 — Accessibility-tree field detection (experimental):**
  - New `enrichFieldsWithAX(tabId, fields)` in popup.js uses the Chrome DevTools Protocol (`chrome.debugger` + `Accessibility.getFullAXTree` + `DOM.getDocument`) to attach the accessible NAME/role/description/required that a screen reader computes for each control. `attachHtmlContext` now tags each field element with a unique `data-jaf-uid`; the AX pass joins AX nodes back to fields by that uid (works across same-process iframes; the uid is stripped before the AI call). Adds `field.axLabel/axRole/axDescription/axRequired`.
  - Wired into BOTH fill flows (main ✨ Fill and the secondary single-frame fill). Fill status shows "N AX-labeled". FILL_FORM prompt gains rule 29: axLabel is the most authoritative field description — prefer it over label/htmlContext; axRequired=true ⇒ required.
  - Requires the new `debugger` manifest permission (Chrome shows a "started debugging this browser" banner during each fill while attached; it detaches immediately after). Best-effort: silently skips if DevTools is open on the tab or the permission is denied. Cross-origin iframe fields aren't covered (separate CDP targets) — they fall back to label/htmlContext.
  - Toggle off with `chrome.storage.local.set({axTreeEnabled:false})` (default on). NOTE: untested in the sandbox (no Chrome) — needs live testing to confirm it helps.
- **v1.20.0 — HTML context capture (ported from the home build):**
  - `collectFormFields` (popup.js) now attaches `field.htmlContext` to each field: the sanitized raw HTML of a compact container around the field (`pickHtmlContainer` = smallest ancestor within 4 hops holding <=3 controls; `sanitizeHtmlContext` strips scripts/styles/imgs and all attributes except a whitelist — id/name/type/placeholder/required/aria-*/role/for/value/maxlength/min/max/pattern; capped ~700 chars, radio groups ~900). Radio groups attach the sanitized common ancestor of all options.
  - FILL_FORM prompt gains rule 28 (HTML CONTEXT): read `htmlContext` for exact question wording/format/units; if it disagrees with the bare `label`, trust `htmlContext`.
  - NOTE: this is the FIRST-PASS capture only. The home build also has a REPAIR-PASS variant (`attachRepairHtml` + `elementHtml`) tied to its bulk-apply engine — NOT ported here.
- **v1.19.0 — Dark mode (all pages):**
  - New shared `theme.js` (loaded on popup/options/tracker/autopilot): persists choice in `chrome.storage.local` key `theme` ('dark'|'light'), defaults to the OS `prefers-color-scheme`, applies a `dark` class to `<html>`+`<body>`, syncs every open page via `storage.onChanged`, and drives a `#themeToggle` button (🌙/☀️)
  - Toggle button: inline in the header for popup (before the provider pill) and autopilot (before the Tracker link) to avoid covering existing controls; floating top-right on options/tracker. Neutral translucent style so it shows on light and dark headers
  - Dark CSS is GENERATED, not hand-written: `/tmp/darkgen.py` parses each page's `<style>` block (depth-aware; handles `@media`/`@keyframes`) plus inline `style=` attributes, and emits `body.dark ...` overrides using property-aware light->dark maps (BG/TEXT/BORDER). Brand gradients and white button text are left intact. Delimited by `/* === DARK MODE (generated) === */ ... /* === END DARK MODE === */` and the script is idempotent (safe to re-run to regenerate). NOTE: darkgen.py lives in /tmp (sandbox) — if the palette/UI changes, re-derive it or edit the generated block directly
- **v1.18.0 — salary fill: AI decides fair pay per job (NO fixed floor):**
  - Supersedes v1.17.0's $85k-floor logic. Rule 5 now: determine a smart, fair number for the specific job — ignore any "desired salary" in the profile. If the posting states pay (JOB POSTING section or the field's own label), base the answer on it (upper-middle of a range; match/slightly-above a single "from" figure). If no pay is stated, estimate fair current-market pay from title + seniority + location. Same formatting handling (hourly ÷2080 @ $0.50, annual @ $1,000, separate min/max inputs). The `jobDescription` wiring from v1.17.0 is unchanged and still feeds the posting in
  - Hardip's decision: no personal salary floor at all — the AI is trusted to price each role
- **v1.17.0 — market-aware salary fill (desired salary is now a FLOOR, not the target):**
  - FILL_FORM rule 5 rewritten: salary/expected-pay/compensation fields no longer just echo `profile.salary`. The AI now targets a fair current-market rate for the specific role + the candidate's location + the seniority the posting asks for, using the Desired Salary ($85k) strictly as a floor (never enter below it). If the posting advertises a range: range top >= floor -> market-aligned number in the upper-middle of the advertised band (never above its top); range top < floor -> enter the floor. No range -> best market estimate, floor-clamped. Handles hourly (/2080, round $0.50), annual (round $1,000), and separate min/max inputs (floor->min, market->max)
  - `handleFillForm(profile, fields, jobDescription = \'\')` now takes the grabbed job posting; appended to the user message as a "JOB POSTING" section so the AI can read the advertised range. Wired from both popup FILL_FORM senders and the background dispatcher. NOTE: the range signal only works when a description has been grabbed (Tailor -> Grab from Page) or Smart Apply is used; otherwise falls back to the AI\'s own market knowledge, still floor-clamped
- **v1.16.1 (combobox fix — Greenhouse "typed true into the Privacy Policy dropdown"):**
  - Greenhouse/react-select "dropdowns" are DOM text inputs; the AI treated one as a consent field and typed "true". `collectFormFields` now tags inputs with role=combobox / aria-autocomplete=list / select-ish classes as type "combobox"
  - `applyFills` is now async (executeScript awaits the returned promise): combobox fills type the option text, wait 700ms for the list to filter, then ArrowDown + Enter to select — the standard react-select/select2 keyboard path
  - Prompt: rule 19 hardened ("true"/"false" only for cb:/cbx: idx) + new rule 22 (combobox = answer with the exact short option text, "I agree" for policy dropdowns)
- **v1.16.0 — LaTeX-ONLY (user decision — no fallbacks, no plain mode):**
  - Hardip has NOT saved `baseResumeTex` yet, so fresh-LaTeX generation is the active path; when he pastes his Overleaf source, template-editing takes over automatically
  - Format toggle hidden (ab-row display:none, listeners dormant); `tailorFormat` hard-set to 'latex'; ATS scoring + fix-gaps now run on the LaTeX source (fix-gaps sends format:'latex')
  - ALL fallbacks removed: Smart Apply, email attachments, CL panel buttons error out with a message if COMPILE_LATEX fails ("try again") instead of silently using resumeToPdf/coverToPdf. Those generators remain in the codebase (bg-lib.js/popup.js) but are only reachable from the legacy Cover Letter section
  - Email: tailored resume requires `lastTailoredLatex`; CL always attached as compiled PDF (never .txt)
- **v1.15.0 — LaTeX-compiled is the default EVERYWHERE (when `baseResumeTex` saved):**
  - Popup opens in LaTeX format by default when a template is saved (and no explicit format was chosen yet)
  - Email tailored-resume attachment: compiles `lastTailoredLatex` via COMPILE_LATEX (fallback: plain `resumeToPdf`); CL attaches as a LaTeX-compiled PDF (`clPdfBase64`) via `extraAttachments` instead of .txt when the template is saved
  - Every resume/CL output path is now LaTeX-compiled when the template exists: Smart Apply uploads, manual Compile & Upload/Download, CL panel buttons, email attachments. Built-in generators remain the fallback (no template, or compile-service failure)
- **v1.14.0 — Smart Apply hardened (runs in background) + CL compile everywhere:**
  - **Critical fix:** the v1.13 pipeline ran in the popup, which Chrome closes on any page click — killing tailor/compile/upload mid-flight (user saw missing uploads). SMART_APPLY message now runs the whole pipeline in the service worker (`handleSmartApply` in background.js); progress is written to `smartApplyStatus` in storage and the popup renders it live via storage.onChanged if still open ("you can close this popup")
  - `bg-lib.js` (new, loaded via `importScripts`): copies of coverToPdf/resumeToPdf/clToLatex/injectPdfIntoFileInput/injectCoverPdfIntoFileInput so the worker is self-sufficient — KEEP IN SYNC with popup.js copies
  - Uploads retry up to 3× with 1.5s delays (SPA render timing); history saved by the worker
  - CL injector fallback: if no cover/letter-keyword input exists but the page has multiple file inputs, use a non-resume input that doesn't already hold a file
  - CL panel ⬇️ .pdf and ⬆️ Upload buttons now use `clPdfBase64()` — LaTeX-compiled (matching the resume's typography) whenever `baseResumeTex` is saved, falling back to the built-in generator
- **v1.13.0 — 🚀 Smart Apply (one-click apply flow):**
  - Toggle under the Fill button (`smartApplyToggle`, persisted `smartApplyEnabled`, default ON). Workflow: grab job description once on the posting page (Tailor section), then on the application page one click of ✨ Fill does EVERYTHING
  - When enabled and `savedTailorDesc` has >50 chars: `smartTailorPipeline()` kicks off IN PARALLEL with the form fill — GENERATE_TAILORED_RESUME (latex if `baseResumeTex` saved, else text) + GENERATE_COVER_LETTER (last used style)
  - Resume PDF: LaTeX → COMPILE_LATEX server-side; plain → `resumeToPdf`. Cover letter PDF: LaTeX mode wraps CL text via `clToLatex()` (article/11pt/1in margins + name header — matching typography family) and compiles it, falling back to `coverToPdf`; plain mode uses `coverToPdf`
  - The normal stored-PDF injection is SKIPPED in Smart Apply; after the fill + post-fill report, the pipeline's PDFs are injected: resume via `injectPdfIntoFileInput`, CL via `injectCoverPdfIntoFileInput` (keyword-matched cover-letter inputs only, no generic fallback)
  - Results persist to the tailor panels (lastTailoredLatex/lastTailoredResume/lastTailorCL) and resume history; status line summarizes: filled count · uploads · errors · still-needs-you list
  - If toggle on but nothing grabbed → fill proceeds normally with an info notice
- **v1.12.5:** Grab from Page description cap raised 4000 → 15000 chars (body-text fallback 3000 → 12000) — long postings (e.g. Greenhouse/SPINS) were truncated mid-sentence
- **v1.12.4 (Paycom round 3):** contenteditable/rich-text field support — Paycom's "Job Duties" is a contenteditable div, invisible to input/textarea collection. `collectFormFields` now collects empty `[contenteditable]` elements (idx `ce:<order-index>`, type reported as textarea, labels from aria-label/labelledby/placeholder/parent text); `applyFills` fills via innerText + full typing-event simulation; `reportEmptyRequired` covers aria-required contenteditables; prompt rule 21 notes "ce:" fields are rich-text areas
- Content rules: no fabricated facts, job keywords mirrored, most relevant experience first, quantified achievements, ~1 page
- Editable preview auto-saves per format (`lastTailoredResume` for plain, `lastTailoredLatex` for LaTeX)
- Email integration: checkbox "✨ Use tailored resume instead" in the Email attachments block (with ready/none hint). Send flow reads the PLAIN text from storage (not the preview DOM — it may show LaTeX), converts to PDF, attaches as `resume_tailored.pdf`; warns if no plain version generated yet

---

## background.js Message Types

| Type | Handler | Description |
|------|---------|-------------|
| `FILL_FORM` | handleFillForm | Main form fill — returns JSON fill map. Takes optional `jobDescription` (grabbed posting) for the market-aware salary rule |
| `GENERATE_COVER_LETTER` | handleCoverLetter | Generates cover letter (style A or B) |
| `GENERATE_EMAIL` | handleGenerateEmail | Generates application email |
| `SEND_EMAIL` | handleSendEmail | Sends via Gmail API (resume PDF + cover letter text attachments) |
| `ANALYZE_JOB` | handleAnalyzeJob | Score + ATS keywords + salary estimate |
| `GENERATE_FOLLOWUP` | handleGenerateFollowup | Generates follow-up email for an application |
| `SEND_FOLLOWUP` | handleSendEmail | Reuses same send handler |
| `SYNC_GMAIL` | handleSyncGmail | Searches all Gmail, AI parses into structured app records |
| `DETECT_GMAIL_ACCOUNT` | detectGmailAccount | OAuth → returns email via userinfo API |
| `GENERATE_TAILORED_RESUME` | handleTailorResume | ATS-optimized resume rewrite; `format: 'text'` (plain ATS) or `'latex'` (Overleaf .tex). Returns `{ text, questions }` |
| `ATS_TEXT_CHECK` | handleCompileLatex + parsePdfBase64Offscreen | Compiles (cached) and returns `{ text, pdfBase64 }` — the text an ATS reads |

### handleSendEmail signature
```js
handleSendEmail({ to, subject, body, pdfBase64, pdfName, coverLetterText, fromEmail })
```
Builds a `multipart/mixed` MIME email. Attaches resume PDF if `pdfBase64` is set. Attaches cover letter as `cover_letter.txt` if `coverLetterText` is set. Both are optional and independent.

---

## Storage Keys Used

| Key | Type | Description |
|-----|------|-------------|
| `applications` | Array | All tracked applications |
| `gmailAccounts` | Array | Connected Gmail accounts `{email, isDefault}` |
| `pdfBase64` | string | Resume PDF as base64 |
| `pdfName` | string | Resume filename |
| `aiProvider` | string | `'claude'`, `'gemini'`, or `'groq'` |
| `apiKey` | string | Claude API key |
| `geminiKey` | string | Gemini API key |
| `groqKey` | string | Groq API key |
| `lastCoverLetterStyle` | string | `'A'` or `'B'` — last used style |
| `lastTailoredResume` | string | Most recent tailored resume, plain text (editable, auto-saved) |
| `lastTailoredLatex` | string | Most recent tailored resume, LaTeX source (editable, auto-saved) |
| `lastTailoredFormat` | string | `'text'` or `'latex'` — last selected output format |
| `savedTailorDesc` | string | Job description typed/grabbed in the Tailor Resume section |
| `lastTailorCL` | string | Cover letter generated in the Tailor section |
| `lastTailorScores` | object | `{before, after, missing[], company, jobTitle}` from ATS scoring |
| `lastTailorCheck` | object | Resume check report from `JafCheck.buildReport` (LOCAL tier) |
| `resumeFacts` | string | Candidate-confirmed numbers/details for tailoring (ENCRYPT tier, `resume` blob) |
| `tailoredHistory` | Array | Saved resume versions per application (max 50) |
| `certifications` | Array | Certification PDFs `[{name, base64}]` |
| `certNames` | string | Comma-separated cert names — fed to AI profile |
| `fullName`, `email`, `phone`, `resume`, etc. | string | All profile fields |

---

## AI Providers Supported

- **Claude** (Anthropic) — primary, supports PDF document attachment for resume reading
- **Gemini** (Google) — supports PDF via inline_data
- **Groq** — text-only, no PDF support, used as fast/cheap fallback

---

## Profile Fields (options.html)

Basic: `fullName`, `email`, `phone`, `linkedin`, `streetAddress`, `city`, `state`, `zipCode`, `country`, `location`, `county`, `jobTitle`, `yearsExp`, `salary`, `workAuth`, `portfolio`, `resume`, `instructions`

Legal: `legalFirstName`, `middleName`, `legalLastName`, `suffix`, `dateOfBirth`, `ssn`, `secondaryPhone`, `driversLicenseNumber`, `driversLicenseExpiry`, `referralSource`, `availableStartDate`

Education: `institutionType`, `institutionName`, `institutionCity`, `institutionState`, `degree`, `graduationYear`, `major`, `minor`, `gpa`, `graduated`

Eligibility: `isOver18`, `hasTransportation`, `hasDriversLicense`, `willingOvertime`, `willingWeekends`, `willingRelocate`, `willingTravel`, `canLift`, `willingBackgroundCheck`, `willingDrugTest`, `schedulePreference`, `felonyRecord`, `smsConsent`, `languages`

EEO/WOTC: `gender`, `ethnicity`, `race`, `veteranStatus`, `disabilityStatus`, `snapBenefits`, `tanfBenefits`, `ssiBenefits`, `unemployed27weeks`, `vocationalRehab`

---

## AI-Tailored Resume Generator — BUILT (v1.3.0, reworked v1.4.0 — see Feature 11)

Implementation notes:
- `GENERATE_TAILORED_RESUME` message type → `handleTailorResume(profile, jobDescription, format)` in background.js; uses the full `profileText()` (which embeds the `resume` text field) plus `pdfBase64` so the AI can read the PDF when the text resume is missing
- v1.4.0 moved the UI out of the Email section into its own standalone `#tailorSection` (toggle: `#tailorToggleBtn`) so it works for website applications, and added: LaTeX/Overleaf output format, Upload to Page (injects generated PDF into the site's resume file input), per-format storage
- PDF generation reuses the existing `coverToPdf()` generator in popup.js — no external library needed
- User builds his base resume in Overleaf — that's why the LaTeX output mode exists
- Not yet built (possible future): storing multiple tailored resumes keyed by company/job title; letting the user save their Overleaf .tex source as the base resume template so tailoring edits THEIR LaTeX instead of generating fresh

---

## manifest.json Permissions (v1.58.0)

- Required: activeTab, scripting, storage, unlimitedStorage, identity, tabs, alarms, offscreen, webNavigation,
  sidePanel; hosts = the AI providers, gmail/googleapis, texlive.net, latexonline.cc, *.supabase.co.
- Optional (asked at the moment of use): `https://*/*`, `http://*/*` (per job site: site-access.js in the panel,
  Inspect/Start on the careers-scan page, or "Allow on all sites" in Settings → Site access), `debugger`
  (Settings → Site access → accessibility labels), `clipboardRead` (first Paste).
- content.js runs only on *.linkedin.com and *.indeed.com. No web_accessible_resources.
- A new side-panel button that touches the page must be added to `PAGE_BUTTONS` in site-access.js, and its
  code must use `jafExecuteScript` / `jafTabMessage`.

---

## Version Control (git — restored Nov 2026)

The folder is a normal git repository again. `.git` was restored from `version-history.bundle` (all tags
v1.7.0 → v1.53.0 kept) and v1.54.0 was committed on top. The folder is on the local disk (`~/Downloads`, not
iCloud/Dropbox), so the old sandbox-mount problem that corrupted `.git` does not apply here.

- `core.filemode=false`: the bundle stored every file as 755; the mode bits are ignored.
- Commit per fix; tag each version (`git tag vX.Y.Z`). Commit identity is set in the repo config.
- Remote: `origin` = https://github.com/HardipSinghDhaliwal/job-application-filler (private). The bundle's
  `origin/main` pointed at v1.47.0, so GitHub may be behind. Push with `git push origin main --tags`; Hardip
  supplies auth himself. Never store a token in a file, the repo config or memory.
- `version-history.bundle` is now only a snapshot (ignored by `.gitignore`). To refresh it:
  `git bundle create version-history.bundle --all`.
- `.gitignore`: tmp/, *.bundle, job-filler-backup-*.json, node_modules/, .env*, *.pem, *.key, the UI audit notes.

---

## Session Learnings (July 2026 — read before editing)

- **Folder-sync lag (critical):** after editing files via the file tools, the sandbox mount shows STALE/TRUNCATED copies for several minutes (size-capped at the pre-edit size; tails cut mid-line). NEVER `git add` from the mount right after edits — verify first (`node --check` all JS + manifest JSON parse + html tails = `</html>`). The proven workflow: apply every edit TWICE — once to the real files via Edit/Write, once to `/tmp/jafrepo` via python string-replacement patches with identical old/new strings — then commit/tag/bundle/push from the repo. Re-clone `/tmp/jafrepo` from `version-history.bundle` if the sandbox restarted.
- **GitHub:** private repo `HardipSinghDhaliwal/job-application-filler`. Push needs a PAT that Hardip pastes in chat (never persist it). `api.github.com` is blocked in the sandbox; git-over-HTTPS to `github.com` works. Auth via `GIT_ASKPASS=/tmp/ap.sh` script.
- **texlive.net / latexonline.cc are blocked in the sandbox** — compile features can't be tested here; verify against docs and have Hardip test.
- **No more bg-lib.js duplication (v1.56):** the generators and page injectors live once, in docgen.js and page-inject.js, loaded by both the panel and the worker.
- **Hardip's decisions:** LaTeX-only output (no plain mode, no fallbacks — v1.16.0); professional filenames from fullName; truthful tailoring only (no Jobright-style date fabrication).
- **Hardip's pending to-dos:** paste his Overleaf .tex into ⚙️ Settings → "Resume LaTeX Source" (until then fresh-LaTeX generation runs); set Referral Source in Settings; combobox fix (v1.16.1) awaiting his re-test on the SPINS Greenhouse application; Smart Apply background flow (v1.14.0) tested once — resume uploaded, CL upload was the open question.
- **Debug loop that works:** he reports a broken site + field names → the post-fill "⚠️ Still needs you:" status line identifies what the extension couldn't fill → fix per ATS (site-specific fixes so far: iCIMS iframes, Paycom events/rich-text/consent, Greenhouse comboboxes).

---

## Notes for the Next Agent

- Always edit files directly in the workspace folder — the extension loads from there
- After any edit, remind the user to reload the extension (`chrome://extensions` → toggle off/on)
- The service worker (background.js) is aggressively cached by Chrome. If changes aren't taking effect, tell the user to disable the extension, close Chrome completely, reopen, and re-enable
- Do NOT add `newer_than:Xd` to the Gmail sync query — it was removed intentionally so all history is fetched
- The `handleSendEmail` function handles both `SEND_EMAIL` and `SEND_FOLLOWUP` — both support `coverLetterText` and `pdfBase64` independently
- Stat cards in tracker.html have `onclick="filterByStatus('...')"` — this calls `window.filterByStatus` defined in tracker.js
- The cover letter generation in the email section must use the same full profile key list as `genCoverBtn` — do not use a shortened key list or it will produce worse output
