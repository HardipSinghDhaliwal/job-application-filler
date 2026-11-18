// panel-state.js — top-level element handles and panel state (let/const)
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

const fillBtn     = document.getElementById('fillBtn');

const statusEl    = document.getElementById('status');

const progressBar = document.getElementById('progressBar');

const progressFill= document.getElementById('progressFill');

const countBadge  = document.getElementById('countBadge');

// ═══════════════════════════════════════════════════════════════════════════
// Job Tracker bridge — Save Job / Log Applied
//
// Writes straight into chrome.storage.local['jobs'], the single store the
// tracker page reads. Deliberately lightweight: it reuses the structured
// extractor in job-scraper-content.js (JSON-LD JobPosting first, DOM selectors
// second) and makes no network or AI call, so a save is one DOM pass.
// ═══════════════════════════════════════════════════════════════════════════

const JAF_STORE_KEY = 'jobs';

// Must match canonicalUrl() in tracker.js — together they form the dedupe key.
const JAF_TRACKING_PARAMS = /^(utm_|gclid$|fbclid$|source$|src$|ref$|mcid$|ss$)/i;

// Company from the URL, used only when the page never names the hiring org.
// Restricted to ATS hosts where the subdomain IS the employer — anywhere else
// the hostname is the job board, not the company, so it stays blank rather
// than filling the field with something wrong.
const JAF_ATS_HOSTS = /\.(myworkdayjobs\.com|greenhouse\.io|lever\.co|icims\.com|jobvite\.com|smartrecruiters\.com|workable\.com|bamboohr\.com|ashbyhq\.com|recruitee\.com)$/i;

// ── A/B Cover Letter Style ────────────────────────────────────────────────────
let coverLetterStyle = 'A';

// ── Generate Cover Letter ─────────────────────────────────────────────────────
// ── Email Application ─────────────────────────────────────────────────────────
let generatedEmail = null; // { subject, body }

// ── Tailor Resume ─────────────────────────────────────────────────────────────
let tailorFormat = 'latex'; // LaTeX-only — plain mode retired per user preference

// ── Certifications ────────────────────────────────────────────────────────────
let popupCerts = [];

// ── ATS scoring (before/after) ────────────────────────────────────────────────
let tailorScores = null; // { before, after, missing[], company, jobTitle }

// ── Resume check (report for the candidate only; never inserted in the resume) ─
// Computed in code by resume-check.js. The only network work is the compile
// for the ATS text check, which is cached, so Compile & Upload reuses it.
let tailorCheck = null;

// Compile the LaTeX source, then inject the resulting PDF into the page's resume upload field
// Holds the last successful compile so a failed upload never forces a recompile.
let lastCompiled = { key: '', b64: '' };
