# AI Job Application Filler — Project Handoff

## What This Is
A Chrome extension (Manifest V3) that helps Hardip Singh Dhaliwal automate his job applications. It auto-fills forms, generates cover letters, sends application emails via Gmail, tracks all applications, and syncs with Gmail to detect new ones. Built with vanilla JS — no frameworks.

**Extension folder:** this is the user's selected workspace folder (`job-application-filler/`). Edit files directly here. After any change, the user reloads the extension at `chrome://extensions` (toggle off → on, or click the refresh icon).

---

## Version: 1.19.0

## File Map

```
background.js   — Service worker: all AI calls, Gmail send/sync, email generation
content.js      — Content script: Easy Apply detection + form fill automation
manifest.json   — MV3 manifest
options.html    — Settings page UI
options.js      — Settings page logic (save/load profile fields, PDF upload)
popup.html      — Main popup UI (opens when clicking extension icon)
popup.js        — Main popup logic
tracker.html    — Full-page application tracker
tracker.js      — Tracker logic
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
| `GENERATE_TAILORED_RESUME` | handleTailorResume | ATS-optimized resume rewrite; `format: 'text'` (plain ATS) or `'latex'` (Overleaf .tex) |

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

## manifest.json Permissions

```json
"permissions": ["activeTab", "scripting", "storage", "identity", "tabs"],
"host_permissions": [
  "https://api.anthropic.com/*",
  "https://api.groq.com/*",
  "https://generativelanguage.googleapis.com/*",
  "https://gmail.googleapis.com/*",
  "https://www.googleapis.com/*"
]
```

---

## Version Control (git bundle — IMPORTANT)

`version-history.bundle` in this folder is the project's git repository (full history + version tags). A live `.git` directory does NOT work here — the folder's sync layer corrupts git's lock files and blocks deletions. Never `git init` directly in this folder.

**After every significant change (per feature or version bump):**
```bash
rm -rf /tmp/jafrepo && git clone -q <folder>/version-history.bundle /tmp/jafrepo
cd /tmp/jafrepo && git config user.name "Hardip Singh Dhaliwal" && git config user.email "hs359920@gmail.com"
rsync -a --exclude='.git' --exclude='job-filler-backup-*.json' --exclude='*.bundle' <folder>/ .
git add -A && git commit -m "vX.Y.Z — <summary>" && git tag vX.Y.Z
git bundle create /tmp/vh.bundle --all && cp /tmp/vh.bundle <folder>/version-history.bundle
```
(`<folder>` = the mounted job-application-filler path)

**To revert to a version:** clone the bundle to /tmp, `git checkout vX.Y.Z`, then copy the checked-out files back over the folder's files (overwrites are allowed; deletions need user approval). Commit the revert as a new version.

**GitHub remote:** `https://github.com/HardipSinghDhaliwal/job-application-filler` (private). After updating the bundle, also `git push origin main --tags`. Auth: Hardip provides a PAT in chat when needed (never store the token in files or memory). Note: `api.github.com` is blocked in the sandbox — only git-over-HTTPS to `github.com` works.

Tags so far: v1.7.0 (first commit — full extension as of ATS scoring/gap-fix/history release).

---

## Session Learnings (July 2026 — read before editing)

- **Folder-sync lag (critical):** after editing files via the file tools, the sandbox mount shows STALE/TRUNCATED copies for several minutes (size-capped at the pre-edit size; tails cut mid-line). NEVER `git add` from the mount right after edits — verify first (`node --check` all JS + manifest JSON parse + html tails = `</html>`). The proven workflow: apply every edit TWICE — once to the real files via Edit/Write, once to `/tmp/jafrepo` via python string-replacement patches with identical old/new strings — then commit/tag/bundle/push from the repo. Re-clone `/tmp/jafrepo` from `version-history.bundle` if the sandbox restarted.
- **GitHub:** private repo `HardipSinghDhaliwal/job-application-filler`. Push needs a PAT that Hardip pastes in chat (never persist it). `api.github.com` is blocked in the sandbox; git-over-HTTPS to `github.com` works. Auth via `GIT_ASKPASS=/tmp/ap.sh` script.
- **texlive.net / latexonline.cc are blocked in the sandbox** — compile features can't be tested here; verify against docs and have Hardip test.
- **bg-lib.js duplication:** coverToPdf/resumeToPdf/clToLatex/injectPdfIntoFileInput/injectCoverPdfIntoFileInput exist in BOTH popup.js and bg-lib.js — any change must be made in both.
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
