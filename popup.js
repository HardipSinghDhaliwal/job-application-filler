const fillBtn     = document.getElementById('fillBtn');
const statusEl    = document.getElementById('status');
const progressBar = document.getElementById('progressBar');
const progressFill= document.getElementById('progressFill');
const countBadge  = document.getElementById('countBadge');

// ── Persist fields across popup opens ────────────────────────────────────────
chrome.storage.local.get(['savedRecipient', 'savedJobDesc', 'savedCoverDesc'], (d) => {
  if (d.savedRecipient) document.getElementById('recipientEmail').value = d.savedRecipient;
  if (d.savedJobDesc)   document.getElementById('emailJobDesc').value   = d.savedJobDesc;
});

document.getElementById('recipientEmail').addEventListener('input', (e) => {
  chrome.storage.local.set({ savedRecipient: e.target.value });
});
document.getElementById('emailJobDesc').addEventListener('input', (e) => {
  chrome.storage.local.set({ savedJobDesc: e.target.value });
});
// ── AI Provider pill (header) — shows the Quality model; click opens Settings ──
function updateProviderPill(provider) {
  const pill  = document.getElementById('providerPill');
  const icon  = document.getElementById('providerIcon');
  const label = document.getElementById('providerLabel');
  const map = { groq: ['⚡','Groq'], gemini: ['🟦','Gemini'], claude: ['🟣','Claude'],
                cerebras: ['🧠','Cerebras'], openrouter: ['🔀','OpenRouter'], deepseek: ['🌊','DeepSeek'] };
  const [ic, lb] = map[provider] || ['🤖', provider || 'AI'];
  if (icon) icon.textContent  = ic;
  if (label) label.textContent = lb;
  if (pill) pill.title = 'Quality model — change in ⚙️ Settings';
}

chrome.storage.local.get(['qualityProvider', 'aiProvider'], (d) => {
  updateProviderPill(d.qualityProvider || d.aiProvider || 'gemini');
});

document.getElementById('providerPill').addEventListener('click', () => {
  if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
  else window.open(chrome.runtime.getURL('options.html'));
});


// ── LaTeX compile failures: keep the whole diagnosis ────────────────────────
// A toast can only carry a sentence, and the sentence alone is useless for
// debugging: pdflatex prints the line number and the offending command on the
// lines AFTER the headline. So the summary goes in the toast, and the full
// block — error, source excerpt, complete compiler log — goes to the console
// and behind a Copy button that appears next to the status.
function reportCompileFailure(result, where) {
  const summary = (result && result.error) || 'no PDF returned';
  const latex = result && result.latex;

  const full = [
    summary,
    latex?.detail ? '\n--- compiler said ---\n' + latex.detail : '',
    latex?.excerpt ? '\n--- your resume around line ' + (latex.line ?? '?') + ' ---\n' + latex.excerpt : '',
    latex?.warnings?.length ? '\n--- pre-flight warnings ---\n' + latex.warnings.join('\n') : '',
    latex?.log ? '\n--- full compiler log ---\n' + latex.log : ''
  ].filter(Boolean).join('\n');

  console.error('[JAF] ' + (where || 'compile') + ' failed\n' + full);

  const panel = document.getElementById('compileErrPanel');
  if (panel) {
    panel.style.display = 'block';
    document.getElementById('compileErrSummary').textContent = summary;
    const pre = document.getElementById('compileErrDetail');
    pre.textContent = full;
    pre.style.display = 'none';
    document.getElementById('compileErrToggle').textContent = 'Show details';
    panel.dataset.full = full;
  }
  return summary;
}

document.getElementById('compileErrToggle')?.addEventListener('click', () => {
  const pre = document.getElementById('compileErrDetail');
  const open = pre.style.display !== 'none';
  pre.style.display = open ? 'none' : 'block';
  document.getElementById('compileErrToggle').textContent = open ? 'Show details' : 'Hide details';
});

document.getElementById('compileErrCopy')?.addEventListener('click', async (e) => {
  const full = document.getElementById('compileErrPanel')?.dataset.full || '';
  try {
    await navigator.clipboard.writeText(full);
    e.currentTarget.textContent = 'Copied';
    setTimeout(() => { e.currentTarget.textContent = 'Copy full error'; }, 1800);
  } catch (_) {
    e.currentTarget.textContent = 'Copy failed — see console';
  }
});

document.getElementById('compileErrDismiss')?.addEventListener('click', () => {
  const panel = document.getElementById('compileErrPanel');
  if (panel) panel.style.display = 'none';
});


// ── Side panel: refresh what reopening used to refresh ─────────────────────
// A popup was mounted fresh on every open, so every load-time initializer ran
// again and "the active tab" was always the one you had just been looking at.
// The panel mounts once and stays for hours, which breaks both assumptions.
// These are the initializers that would otherwise go stale; each only reads
// storage and writes to the DOM, so re-running is free and idempotent.
function jafRefreshPanelState() {
  chrome.storage.local.get(['pdfName'], (d) => {
    const label = document.getElementById('popupResumeLabel');
    if (label) label.textContent = d.pdfName ? d.pdfName : '(none saved)';
  });

  // Settings can change in the options tab while the panel sits open, so the
  // pill would otherwise show whichever provider was set at mount.
  chrome.storage.local.get(['qualityProvider', 'aiProvider'], (d) => {
    try { updateProviderPill(d.qualityProvider || d.aiProvider || 'gemini'); } catch (_) {}
  });

  try { globalThis.jafRestoreSmartApply?.(); } catch (_) {}
  try { continuePendingJobScanAutofill(); } catch (_) {}
}

// Anything captured FROM a page belongs to that page. Silently carrying it to
// another tab is how a persistent panel starts lying: grab a description on
// tab A, switch to tab B, hit Smart Apply, and it tailors against the wrong
// job. The text is kept — re-grabbing is expensive — but marked as stale.
function jafMarkGrabbedStale(tab) {
  const status = document.getElementById('grabMainStatus');
  if (!status || !status.dataset.grabbedUrl) return;
  if (tab && tab.url === status.dataset.grabbedUrl) {
    status.style.color = 'var(--success)';
    status.textContent = status.dataset.grabbedLabel || '';
  } else {
    status.style.color = 'var(--warning)';
    status.textContent = 'Grabbed text is from a different page — grab again for this one.';
  }
}

if (globalThis.JafPanel) {
  JafPanel.onPageChange((tab) => {
    jafRefreshPanelState();
    jafMarkGrabbedStale(tab);
  });
}

function setStatus(msg, type) {
  statusEl.textContent = msg;
  statusEl.className = type;
}

// Smart Apply runs in the background worker, so it keeps going after the popup
// closes. This restores its live status every time the popup is (re)opened, so
// you can click away and come back and still see "still working" instead of idle.
(function restoreSmartApplyStatus() {
  const renderSA = (s) => {
    if (!s || !s.state) return;
    const age = Date.now() - (s.ts || 0);
    if (s.state === 'generating')      setStatus('🧵 Smart Apply: tailoring your resume + cover letter in the background… you can close this popup.', 'loading');
    else if (s.state === 'compiling')  setStatus('🧵 Smart Apply: compiling PDFs (same engine as Overleaf)…', 'loading');
    else if (s.state === 'uploading')  setStatus('⬆️ Smart Apply: uploading tailored resume + cover letter to the page…', 'loading');
    else if (s.state === 'done' && age < 180000) {
      const notes = [ s.resumeOff ? '📄 resume off' : (s.resumeUploaded ? '📄 resume uploaded' : '📄 resume not uploaded'),
                      s.clOff ? '✍️ cover letter off' : (s.clSkipped ? '✍️ no cover-letter field (skipped)' : (s.clUploaded ? '✍️ cover letter uploaded' : '✍️ cover letter not uploaded')) ];
      const errNote = s.errors && s.errors.length ? ` (${s.errors.join('; ')})` : '';
      setStatus(`🚀 Smart Apply done: ${notes.join(' · ')}${errNote}.`,
        (s.errors && s.errors.length) || !s.resumeUploaded ? 'info' : 'success');
    } else if (s.state === 'error' && age < 180000) {
      setStatus('❌ Smart Apply failed: ' + (s.error || 'unknown error'), 'error');
    }
  };
  try {
    chrome.storage.local.get('smartApplyStatus', (d) => renderSA(d.smartApplyStatus));
    chrome.storage.onChanged.addListener((changes) => { if (changes.smartApplyStatus) renderSA(changes.smartApplyStatus.newValue); });
  } catch (_) {}
  // The panel stays mounted across tab switches and re-runs this itself; a
  // popup got the same effect for free by remounting.
  globalThis.jafRestoreSmartApply = () =>
    chrome.storage.local.get('smartApplyStatus', (d) => renderSA(d.smartApplyStatus));
})();

function setProgress(pct) {
  progressBar.classList.add('active');
  progressFill.style.transform = 'scaleX(' + (pct / 100) + ')';
}

function resetBtn() {
  fillBtn.disabled = false;
  fillBtn.innerHTML = '✨ Fill This Application';
  progressBar.classList.remove('active');
}

// Open settings
document.getElementById('settingsBtn').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

// Open tracker
document.getElementById('trackerBtn').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('tracker.html') });
});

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

function jafCanonicalUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol)) return '';
    url.hash = '';
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    for (const key of [...url.searchParams.keys()]) {
      if (JAF_TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
    return url.href;
  } catch (_) {
    return raw.toLowerCase();
  }
}

function jafGenId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function jafToday() {
  return new Date().toISOString().slice(0, 10);
}

function jafNowIso() {
  return new Date().toISOString();
}

// Route through JafStorage when it is loaded so the write is queued for sync;
// fall back to a raw write so the popup still works if the module is absent.
function jafSave(patch) {
  return globalThis.JafStorage ? JafStorage.set(patch) : chrome.storage.local.set(patch);
}

async function jafWriteJobs(jobs) {
  if (globalThis.JafStorage) return JafStorage.set({ [JAF_STORE_KEY]: jobs });
  return chrome.storage.local.set({ [JAF_STORE_KEY]: jobs });
}

// Company from the URL, used only when the page never names the hiring org.
// Restricted to ATS hosts where the subdomain IS the employer — anywhere else
// the hostname is the job board, not the company, so it stays blank rather
// than filling the field with something wrong.
const JAF_ATS_HOSTS = /\.(myworkdayjobs\.com|greenhouse\.io|lever\.co|icims\.com|jobvite\.com|smartrecruiters\.com|workable\.com|bamboohr\.com|ashbyhq\.com|recruitee\.com)$/i;

function jafCompanyFromUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (!JAF_ATS_HOSTS.test(host)) return '';
    const label = host.split('.')[0];
    if (!label || /^(www|jobs|careers|apply|boards|job)$/.test(label)) return '';
    return label.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  } catch (_) {
    return '';
  }
}

// Last resort when the page yields no structured title: parse the tab title,
// which is conventionally "<Role> at <Company>" or "<Role> | <Company>".
function jafParseTabTitle(tabTitle) {
  const raw = String(tabTitle || '').trim();
  if (!raw) return { title: '', company: '' };
  const at = raw.match(/^(.+?)\s+(?:at|@)\s+(.+?)(?:\s*[|\-–—]\s*.*)?$/i);
  if (at) return { title: at[1].trim(), company: at[2].trim() };
  const parts = raw.split(/\s*[|\-–—]\s*/).filter(Boolean);
  return { title: (parts[0] || raw).trim(), company: '' };
}

// Read the posting out of the active tab. Injects the shared scraper into every
// frame (ATSs such as iCIMS render the posting inside an iframe) and keeps the
// richest frame. Returns null when no frame could be reached at all.
async function jafCaptureJobFromPage(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['job-scraper-content.js']
    });
  } catch (_) {
    return null; // chrome:// page, PDF viewer, web store — nothing injectable
  }

  let frameResults;
  try {
    frameResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const scraper = globalThis.__jafJobScraper;
        if (!scraper || typeof scraper.inspectDetail !== 'function') return null;
        const detail = scraper.inspectDetail();
        if (!detail) return null;
        return {
          title:    detail.title    || '',
          company:  detail.companyConfident || '',
          location: detail.location || '',
          url:      detail.url      || location.href,
          // Length only — the description text itself is never carried back,
          // so a save stays cheap and nothing large lands in storage.
          descriptionLength: (detail.description || '').length,
          hasStructuredData: Boolean(detail.requisitionId || detail.companyConfident),
          expired: Boolean(detail.expired)
        };
      }
    });
  } catch (_) {
    return null;
  }

  const candidates = (frameResults || []).map(r => r?.result).filter(Boolean);
  if (!candidates.length) return null;

  // Prefer a frame that produced a title; break ties on description length,
  // which tracks how much of the posting that frame actually holds.
  candidates.sort((a, b) => {
    const titled = Number(Boolean(b.title)) - Number(Boolean(a.title));
    if (titled) return titled;
    return b.descriptionLength - a.descriptionLength;
  });

  const best = candidates[0];
  // A field missing from the best frame may still exist in another one.
  for (const c of candidates) {
    if (!best.company && c.company)   best.company = c.company;
    if (!best.location && c.location) best.location = c.location;
  }
  return best;
}

function jafReadJobs() {
  return new Promise(resolve => {
    chrome.storage.local.get(JAF_STORE_KEY, (d) => {
      resolve(Array.isArray(d[JAF_STORE_KEY]) ? d[JAF_STORE_KEY] : []);
    });
  });
}

// Insert, or fold into the existing row for the same URL. Never creates a
// second record for one posting.
//
// Returns { outcome: 'created' | 'updated' | 'duplicate', entry }.
//   duplicate — the same posting is already in the list at the same or a later
//               stage, so its status is left alone; only blank fields are
//               backfilled.
async function jafUpsertJob(fields, { promoteTo } = {}) {
  const jobs = await jafReadJobs();
  const urlKey = jafCanonicalUrl(fields.url);
  const existing = urlKey ? jobs.find(j => !j.deletedAt && jafCanonicalUrl(j.url) === urlKey) : null;

  if (existing) {
    // Backfill anything we now know and the stored row lacks.
    if (!existing.title    && fields.title)    existing.title    = fields.title;
    if (!existing.company  && fields.company)  existing.company  = fields.company;
    if (!existing.location && fields.location) existing.location = fields.location;
    existing.urlKey = urlKey;
    existing.updatedAt = jafNowIso();

    let outcome = 'duplicate';
    if (promoteTo && existing.status === 'Saved' && promoteTo !== 'Saved') {
      existing.status = promoteTo;
      existing.appliedAt = existing.appliedAt || jafToday();
      // Only a real status move touches this, never a field backfill.
      existing.statusChangedAt = existing.updatedAt;
      outcome = 'updated';
    }
    await jafWriteJobs(jobs);
    return { outcome, entry: existing };
  }

  const status = promoteTo || 'Saved';
  const entry = {
    id:        jafGenId(),
    title:     fields.title    || '',
    company:   fields.company  || '',
    location:  fields.location || '',
    url:       fields.url      || '',
    urlKey,
    status,
    savedAt:   jafToday(),
    appliedAt: status === 'Saved' ? '' : jafToday(),
    notes:     '',
    source:    fields.source || 'popup',
    statusChangedAt: jafNowIso(),
    updatedAt:       jafNowIso(),
    deletedAt:       null
  };
  jobs.unshift(entry);
  await jafWriteJobs(jobs);
  return { outcome: 'created', entry };
}

// Shared by Save Job and Log Applied: capture, fall back to the tab title,
// then upsert.
async function jafCaptureAndStore(promoteTo) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/i.test(tab.url || '')) {
    return { error: 'This page is not a job posting.' };
  }

  const captured = await jafCaptureJobFromPage(tab.id);
  const fromTitle = jafParseTabTitle(tab.title);

  const title    = (captured?.title || '').trim() || fromTitle.title;
  const company  = (captured?.company || '').trim()
                   || fromTitle.company
                   || jafCompanyFromUrl(captured?.url || tab.url);
  const location = (captured?.location || '').trim();
  const url      = captured?.url || tab.url;

  if (!title) return { error: 'Could not read a job title from this page.' };

  const result = await jafUpsertJob(
    { title, company, location, url, source: promoteTo ? 'easy-apply' : 'save-job' },
    { promoteTo }
  );
  return { ...result, expired: Boolean(captured?.expired) };
}

// ── Save Job button ──────────────────────────────────────────────────────────
document.getElementById('saveJobBtn')?.addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const statusEl = document.getElementById('saveJobStatus');
  const original = button.textContent;
  button.disabled = true;
  button.textContent = 'Saving…';
  statusEl.textContent = '';
  statusEl.style.color = 'var(--ink-secondary)';

  let result;
  try {
    result = await jafCaptureAndStore(null);
  } catch (e) {
    result = { error: e.message || 'Save failed.' };
  }

  button.disabled = false;
  button.textContent = original;

  if (result.error) {
    statusEl.style.color = 'var(--danger)';
    statusEl.textContent = result.error;
    return;
  }

  const { entry, outcome } = result;
  if (outcome === 'duplicate') {
    statusEl.style.color = 'var(--ink-secondary)';
    statusEl.textContent = entry.status === 'Saved'
      ? 'Already saved.'
      : `Already tracked as ${entry.status}.`;
  } else {
    statusEl.style.color = 'var(--success)';
    const where = [entry.company, entry.location].filter(Boolean).join(' · ');
    statusEl.textContent = `Saved: ${entry.title}${where ? ` (${where})` : ''}`;
  }
  if (result.expired) statusEl.textContent += ' — note: this posting looks closed.';

  // A tracker tab that is already open picks this up via storage.onChanged.
  const openBtn = document.getElementById('saveJobOpenBtn');
  if (openBtn) {
    openBtn.style.display = 'inline-block';
    openBtn.dataset.jobId = entry.id;
  }
});

document.getElementById('saveJobOpenBtn')?.addEventListener('click', (event) => {
  const id = event.currentTarget.dataset.jobId || '';
  chrome.tabs.create({
    url: chrome.runtime.getURL(`tracker.html${id ? `?highlight=${encodeURIComponent(id)}` : ''}`)
  });
});

document.getElementById('scanJobsBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentUrl = /^https?:/i.test(tab?.url || '') ? `?url=${encodeURIComponent(tab.url)}` : '';
  chrome.tabs.create({ url: chrome.runtime.getURL(`job-search.html${currentUrl}`) });
});

async function continuePendingJobScanAutofill() {
  try {
    const { jobScanPendingAutofill } = await chrome.storage.session.get('jobScanPendingAutofill');
    if (!jobScanPendingAutofill || jobScanPendingAutofill.expiresAt < Date.now()) {
      if (jobScanPendingAutofill) await chrome.storage.session.remove('jobScanPendingAutofill');
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== jobScanPendingAutofill.tabId) return;
    await chrome.storage.session.remove('jobScanPendingAutofill');
    setTimeout(() => fillBtn.click(), 350);
  } catch (_) {}
}
// Called once at mount, and again by the side panel whenever the target
// page changes: a pending autofill is keyed to a tab id, so arriving at
// that tab is exactly when it should be retried.
continuePendingJobScanAutofill();

// ── Job Fit Analysis ──────────────────────────────────────────────────────────
document.getElementById('analyzeToggleBtn').addEventListener('click', () => {
  const section = document.getElementById('analyzeSection');
  section.classList.toggle('open');
  document.getElementById('analyzeToggleBtn').textContent =
    section.classList.contains('open') ? '✖ Close' : '🎯 Job Fit';
  // Close other sections
  document.getElementById('emailSection').classList.remove('open');
  document.getElementById('tailorSection').classList.remove('open');
  document.getElementById('certsSection').classList.remove('open');
  document.getElementById('emailToggleBtn').textContent  = '📧 Email';
  document.getElementById('tailorToggleBtn').textContent = '✨ Tailor Resume';
  document.getElementById('certsToggleBtn').textContent  = '📜 Certs';
});

document.getElementById('grabJobBtnAnalyze').addEventListener('click', (e) => {
  grabJobFromPage('analyzeJobInput', e.currentTarget);
});

document.getElementById('runAnalyzeBtn').addEventListener('click', async () => {
  const jobDesc = document.getElementById('analyzeJobInput').value.trim();
  if (!jobDesc) { setStatus('Paste a job description first.', 'info'); return; }

  const btn = document.getElementById('runAnalyzeBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Analyzing...';

  const PROFILE_KEYS = [
    'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
    'fullName','email','resume','jobTitle','yearsExp','location','city','state',
    'pdfBase64','baseResumeTex'
  ];
  const data = await chrome.storage.local.get(PROFILE_KEYS);

  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: 'ANALYZE_JOB', profile: data, jobDescription: jobDesc });
  } catch (e) {
    setStatus('❌ Analysis failed: ' + e.message, 'error');
    btn.disabled = false; btn.textContent = '🎯 Analyze Fit'; return;
  }

  btn.disabled = false; btn.textContent = '🎯 Analyze Fit';

  if (result.error) { setStatus('❌ ' + result.error, 'error'); return; }

  const d = result.data;
  document.getElementById('analyzeResult').style.display = 'block';

  // Score circle colour
  const score = d.score || 0;
  // Excellent and Strong matches are green; Good is amber; lower scores are red.
  const tint = score >= 80 ? 'var(--success-tint)' :
               score >= 65 ? 'var(--warning-tint)' : 'var(--danger-tint)';
  const ink  = score >= 80 ? 'var(--success)' :
               score >= 65 ? 'var(--warning)'      : 'var(--danger)';
  const circle = document.querySelector('.score-circle');
  circle.style.background = tint;
  circle.style.color = ink;
  document.getElementById('analyzeScore').textContent = score;
  document.getElementById('analyzeLevel').textContent = d.match_level || '';
  document.getElementById('analyzeSummary').textContent = d.summary || '';

  // Salary
  if (Number.isFinite(Number(d.salary_mid))) {
    const salaryNote = d.salary_note || '';
    const hourly = /^Hourly USD:/i.test(salaryNote);
    const values = [d.salary_low, d.salary_mid, d.salary_high].filter(v => Number.isFinite(Number(v)));
    const fmt = hourly
      ? n => '$' + Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })
      : n => '$' + Math.round(Number(n) / 1000) + 'k';
    document.getElementById('analyzeSalaryRange').textContent =
      values.map(fmt).join(' - ') + (hourly ? '/hr' : '/yr');
    document.getElementById('analyzeSalaryNote').textContent = salaryNote;
    document.getElementById('analyzeSalaryBox').style.display = 'block';
  }

  // Keyword chips
  const mkChip = (text, type) => {
    const s = document.createElement('span');
    s.className = `chip chip-${type}`;
    s.textContent = text;
    return s;
  };

  if (d.matched_keywords?.length) {
    const mc = document.getElementById('analyzeMatchedChips');
    mc.innerHTML = '';
    d.matched_keywords.forEach(kw => mc.appendChild(mkChip(kw, 'green')));
    document.getElementById('analyzeMatchedGroup').style.display = 'block';
  }
  if (d.missing_keywords?.length) {
    const mg = document.getElementById('analyzeMissingChips');
    mg.innerHTML = '';
    d.missing_keywords.forEach(kw => mg.appendChild(mkChip(kw, 'red')));
    document.getElementById('analyzeMissingGroup').style.display = 'block';
  }
});

// ── A/B Cover Letter Style ────────────────────────────────────────────────────
let coverLetterStyle = 'A';

// ── Load connected Gmail accounts into From: selector ─────────────────────────
function loadGmailAccounts() {
  chrome.storage.local.get('gmailAccounts', (d) => {
    const accounts = d.gmailAccounts || [];
    const sel = document.getElementById('fromEmailSelect');
    sel.innerHTML = '<option value="">Default (will prompt sign-in)</option>';
    accounts.forEach(acc => {
      const opt = document.createElement('option');
      opt.value = acc.email;
      opt.textContent = acc.email + (acc.isDefault ? ' ★' : '');
      if (acc.isDefault) opt.selected = true;
      sel.appendChild(opt);
    });
  });
}
loadGmailAccounts();

// ── Cover Letter Toggle ───────────────────────────────────────────────────────
// ── Grab job listing from current page ───────────────────────────────────────
async function grabJobFromPage(targetTextareaId, btnEl) {
  const originalText = btnEl.textContent;
  btnEl.textContent = '⏳';
  btnEl.disabled = true;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  let result;
  try {
    // Run in ALL frames — sites like iCIMS embed the job description in an iframe
    const frameResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => {
        // Elements whose text is never human-readable page content. Removed
        // BEFORE any length comparison, so a script payload is never a
        // candidate no matter how long it is.
        const NON_CONTENT = 'script,style,noscript,template,iframe,object,embed,svg,canvas,link,meta';
        // Signatures of script / consent / analytics payloads, for the case
        // where one still reaches text extraction by another route.
        const JUNK_RE = /recaptcha|grecaptcha|\.Main\.init\(|googletagmanager|gtag\(|dataLayer|OptanonWrapper|__NEXT_DATA__|window\.__|_satellite|adobedtm|hotjar/i;

        const isRendered = el => Boolean(el && el.getClientRects && el.getClientRects().length);

        // innerText on a RENDERED element already omits <script> and hidden
        // nodes. On a NON-rendered one it silently degrades to textContent,
        // which includes raw script source — that is how a display:none iframe
        // (an invisible reCAPTCHA badge, an analytics beacon frame) leaks an
        // obfuscated payload in as "the longest text block". Strip explicitly
        // on a clone in that path.
        function readText(el) {
          if (!el) return '';
          let raw;
          if (isRendered(el)) {
            raw = el.innerText || '';
          } else {
            const clone = el.cloneNode(true);
            clone.querySelectorAll(NON_CONTENT).forEach(node => node.remove());
            raw = clone.textContent || '';
          }
          return raw.replace(/\s+/g, ' ').trim();
        }

        // Does this read like prose a person wrote? Thresholds measured against
        // real postings (letter ratio ~0.82, mean token ~5.9 chars, longest
        // token 35) versus base64 payloads (no real words, enormous tokens).
        function looksLikeProse(text) {
          if (!text || text.length < 120) return false;
          if (JUNK_RE.test(text)) return false;
          const tokens = text.split(/\s+/);
          const wordish = tokens.filter(t => /^[A-Za-z][A-Za-z'’.,;:()\-\/&]*$/.test(t)).length;
          if (wordish < 25) return false;
          if ((text.match(/[A-Za-z]/g) || []).length / text.length < 0.55) return false;
          if (text.replace(/\s+/g, '').length / tokens.length > 14) return false;
          if (tokens.reduce((max, t) => Math.max(max, t.length), 0) > 80) return false;
          return true;
        }

        function isVisuallyHidden(el) {
          const cls = typeof el.className === 'string' ? el.className : '';
          if (/screen-?reader|sr-only|visually-?hidden|a11y-?hidden|hidden-?visually/i.test(cls)) return true;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') return true;
          if (/rect\(0px,\s*0px,\s*0px,\s*0px\)/.test(style.clip || '') || style.clipPath === 'inset(50%)') return true;
          const rect = el.getBoundingClientRect();
          return rect.width <= 1 || rect.height <= 1;
        }

        // A subframe with no layout box holds nothing a human can read, so it
        // cannot hold the job description either. Skipping those removes the
        // whole class of hidden-frame payloads at the source.
        if (!document.body) return null;
        const isTopFrame = window === window.top;
        if (!isTopFrame && !isRendered(document.body)) return null;

        // ── Tier 1: selectors that name a real description container ────────
        const primarySelectors = [
          // Generic job boards & ATSs
          '[class*="job-description"]', '[id*="job-description"]',
          '[class*="jobDescription"]',  '[id*="jobDescription"]',
          '[class*="job_description"]', '[id*="job_description"]',
          '.jobDescriptionText',        '#jobDescriptionText',
          '[class*="description-body"]','[class*="descriptionBody"]',
          '.job-details__main',         '.job-details',
          '.job-content',               '#job-details',
          // LinkedIn
          '.jobs-description__content', '.jobs-description-content__text',
          '.jobs-box__html-content',
          // Indeed
          '#jobDescriptionText', '.jobsearch-jobDescriptionText',
          // Greenhouse
          '#content', '.content',
          // Lever
          '.section-wrapper',
          // Workday
          '[data-automation-id="jobPostingDescription"]',
          // iCIMS
          '.iCIMS_JobContent',
          // Glassdoor
          '.jobDescriptionContent', '[class*="JobDescription"]'
        ];

        // ── Tier 2: page-shell catch-alls ───────────────────────────────────
        // On a single-page app <main> is the entire shell — nav, sidebar,
        // search results — so it must never outrank a tier-1 match merely by
        // being longer. Only consulted when tier 1 yields nothing usable.
        const fallbackSelectors = ['article', 'main', '.main', '#main'];

        function bestFrom(selectors) {
          const found = [];
          for (const selector of selectors) {
            let nodes;
            try { nodes = document.querySelectorAll(selector); }
            catch (_) { continue; }
            nodes.forEach(el => {
              if (el.closest(NON_CONTENT)) return;
              const text = readText(el);
              if (text.length >= 120) found.push(text.slice(0, 15000));
            });
          }
          found.sort((a, b) => b.length - a.length);
          // Longest block that ALSO reads like prose: a payload that wins on
          // length falls through to the next-best candidate instead of being
          // returned as the description.
          return found.find(looksLikeProse) || '';
        }

        let description = bestFrom(primarySelectors) || bestFrom(fallbackSelectors);
        if (!description) {
          const bodyText = readText(document.body).slice(0, 15000);
          if (looksLikeProse(bodyText)) description = bodyText;
        }

        // ── Title ───────────────────────────────────────────────────────────
        // Take the first match that is actually visible. A page whose only
        // <h1> is a screen-reader landmark ("Single Position") would otherwise
        // hand that back as the job title.
        const titleSelectors = [
          'h1', '.job-title', '[class*="job-title"]', '[class*="jobTitle"]',
          '[data-automation-id="jobPostingHeader"]',
          '.jobs-unified-top-card__job-title', '.jobsearch-JobInfoHeader-title',
          '.iCIMS_Header h1', '.posting-headline h2'
        ];
        let title = '';
        for (const selector of titleSelectors) {
          for (const el of document.querySelectorAll(selector)) {
            if (isVisuallyHidden(el)) continue;
            const text = readText(el);
            if (text && text.length <= 200) { title = text; break; }
          }
          if (title) break;
        }
        if (!title && isTopFrame) {
          const og = document.querySelector('meta[property="og:title"]');
          const raw = ((og && og.content) || document.title || '').trim();
          // Drop a trailing " | Site Name" / " - Site Name", but only when what
          // is removed is a real name and enough title survives.
          const trimmed = raw.replace(/\s*[|·–—-]\s*([^|·–—-]{1,60})$/, (match, suffix) => {
            const lettery = (suffix.match(/[A-Za-z]/g) || []).length >= 2;
            return lettery && raw.length - match.length >= 10 ? '' : match;
          });
          title = trimmed.trim();
        }

        return { title, description, ok: looksLikeProse(description) };
      }
    });
    // Pick the frame with the richest description (top page may be just a
    // wrapper). A frame whose text passes the prose check always outranks one
    // that does not, so a hidden frame's payload can never win on length.
    let best = { title: '', description: '', ok: false };
    for (const fr of frameResults || []) {
      const d = fr?.result;
      if (!d) continue;
      const longer = (d.description?.length || 0) > (best.description?.length || 0);
      if (d.description && ((d.ok && !best.ok) || (d.ok === best.ok && longer))) {
        best = { title: d.title || best.title, description: d.description, ok: d.ok };
      }
      if (!best.title && d.title) best.title = d.title;
    }
    result = best;
  } catch (e) {
    btnEl.textContent = '❌ Failed';
    btnEl.disabled = false;
    setTimeout(() => { btnEl.textContent = originalText; }, 2000);
    return;
  }

  const combined = [result.title, result.description].filter(Boolean).join('\n\n').trim();
  if (combined.length < 50) {
    btnEl.textContent = '⚠️ Nothing found';
    btnEl.disabled = false;
    setTimeout(() => { btnEl.textContent = originalText; }, 2000);
    return;
  }

  document.getElementById(targetTextareaId).value = combined;
  const saveKey = targetTextareaId === 'emailJobDesc'  ? 'savedJobDesc'
                : targetTextareaId === 'tailorJobDesc' ? 'savedTailorDesc'
                : 'savedCoverDesc';
  chrome.storage.local.set({ [saveKey]: combined });
  btnEl.textContent = '✅ Grabbed!';
  btnEl.disabled = false;
  setTimeout(() => { btnEl.textContent = originalText; }, 2000);
}

document.getElementById('grabJobBtnEmail').addEventListener('click', (e) => {
  grabJobFromPage('emailJobDesc', e.currentTarget);
});

// Main-page grab: pulls the JD and shares it with Smart Apply / Tailor / Email / Job Fit
document.getElementById('grabJobMainBtn').addEventListener('click', async (e) => {
  const statusEl = document.getElementById('grabMainStatus');
  statusEl.textContent = '';
  await grabJobFromPage('tailorJobDesc', e.currentTarget);   // saves savedTailorDesc (used by Smart Apply)
  const txt = (document.getElementById('tailorJobDesc').value || '').trim();
  if (txt.length > 50) {
    chrome.storage.local.set({ savedJobDesc: txt, savedCoverDesc: txt });
    const em = document.getElementById('emailJobDesc');   if (em) em.value = txt;
    const an = document.getElementById('analyzeJobInput'); if (an) an.value = txt;
    statusEl.style.color = 'var(--success)';
    statusEl.textContent = `✅ Grabbed ${txt.length.toLocaleString()} characters — Smart Apply will use this.`;
    // Stamp the source page: the panel outlives the tab this came from.
    const [grabbedTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    statusEl.dataset.grabbedUrl = grabbedTab?.url || '';
    statusEl.dataset.grabbedLabel = statusEl.textContent;
  } else {
    statusEl.style.color = '#b45309';
    statusEl.textContent = '⚠️ Couldn\'t find a job description on this page.';
  }
});

// ── Generate Cover Letter ─────────────────────────────────────────────────────
// ── Email Application ─────────────────────────────────────────────────────────
let generatedEmail = null; // { subject, body }

// ── Popup attachment controls ─────────────────────────────────────────────────

// Show resume filename on load
chrome.storage.local.get(['pdfName'], (d) => {
  const lbl = document.getElementById('popupResumeLabel');
  if (lbl) lbl.textContent = d.pdfName ? d.pdfName : '(none saved)';
});

// Toggle cover letter panel
document.getElementById('popupAttachCL').addEventListener('change', (e) => {
  document.getElementById('popupCLPanel').style.display = e.target.checked ? 'block' : 'none';
});

// Generate cover letter preview — same logic as the Cover Letter button
document.getElementById('popupCLGenBtn').addEventListener('click', async () => {
  const statusEl  = document.getElementById('popupCLStatus');
  const previewEl = document.getElementById('popupCLPreview');
  const genBtn    = document.getElementById('popupCLGenBtn');
  const clStyle   = document.getElementById('popupCLStyle').value;
  const jobDesc   = document.getElementById('emailJobDesc').value.trim();

  // Same full profile keys as the Cover Letter button
  const FULL_PROFILE_KEYS = [
    'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
    'fullName','email','phone','location','jobTitle',
    'resume','instructions','pdfBase64','references','baseResumeTex'
  ];
  const data = await chrome.storage.local.get(FULL_PROFILE_KEYS);
  const provider = data.aiProvider || 'gemini';

  // Same validation as the Cover Letter button
  if (provider === 'gemini' && !data.geminiKey) {
    statusEl.textContent = '❌ No Gemini API key — check Settings';
    statusEl.style.color = '#b91c1c'; return;
  }
  if (provider === 'claude' && !data.apiKey) {
    statusEl.textContent = '❌ No Claude API key — check Settings';
    statusEl.style.color = '#b91c1c'; return;
  }
  if (!data.resume && !data.pdfBase64 && !data.baseResumeTex) {
    statusEl.textContent = '❌ No resume found — upload one in Settings';
    statusEl.style.color = '#b91c1c'; return;
  }

  genBtn.disabled = true;
  statusEl.textContent = '⏳ Generating...';
  statusEl.style.color = 'var(--ink-secondary)';
  previewEl.value = '';
  previewEl.placeholder = 'Generating your cover letter...';

  try {
    const result = await chrome.runtime.sendMessage({
      type:           'GENERATE_COVER_LETTER',
      profile:        data,
      jobDescription: jobDesc,
      style:          clStyle
    });
    if (result.error) throw new Error(result.error);
    previewEl.value = result.text || '';
    previewEl.placeholder = '';
    // Same A/B tracking as the Cover Letter button
    chrome.storage.local.set({ lastCoverLetterStyle: result.style || clStyle });
    statusEl.textContent = '✅ Ready — edit if needed';
    statusEl.style.color = '#16a34a';
  } catch (err) {
    statusEl.textContent = '❌ Failed — check your API key in Settings';
    statusEl.style.color = '#b91c1c';
    previewEl.placeholder = 'Generation failed. Try again.';
  }
  genBtn.disabled = false;
});

// ── Tailor Resume ─────────────────────────────────────────────────────────────
let tailorFormat = 'latex'; // LaTeX-only — plain mode retired per user preference

function tailorStorageKey() {
  return tailorFormat === 'latex' ? 'lastTailoredLatex' : 'lastTailoredResume';
}

function refreshTailorFormatUI() {
  const isLatex = tailorFormat === 'latex';
  document.getElementById('tailorFmtTextBtn').classList.toggle('active', !isLatex);
  document.getElementById('tailorFmtLatexBtn').classList.toggle('active', isLatex);
  document.getElementById('tailorTxtBtn').style.display      = isLatex ? 'none' : '';
  document.getElementById('tailorPdfBtn').style.display      = isLatex ? 'none' : '';
  document.getElementById('tailorUploadBtn').style.display   = isLatex ? 'none' : '';
  document.getElementById('tailorTexBtn').style.display           = isLatex ? '' : 'none';
  document.getElementById('tailorCompileBtn').style.display       = isLatex ? '' : 'none';
  document.getElementById('tailorCompileUploadBtn').style.display = isLatex ? '' : 'none';
  document.getElementById('tailorOverleafBtn').style.display      = isLatex ? '' : 'none';
  document.getElementById('tailorPanelTitle').textContent    = isLatex
    ? 'Tailored Resume — LaTeX source (editable)'
    : 'Tailored Resume (editable)';
  // Score UI only applies to plain-text mode
  renderTailorScores(isLatex ? null : tailorScores);
  document.getElementById('tailorPreview').placeholder = isLatex
    ? 'Your tailored LaTeX resume will appear here — paste it into Overleaf and compile...'
    : 'Your ATS-tailored resume will appear here...';
  // Show stored content for the active format
  chrome.storage.local.get(tailorStorageKey(), (d) => {
    document.getElementById('tailorPreview').value = d[tailorStorageKey()] || '';
  });
}

// ── Certifications ────────────────────────────────────────────────────────────
let popupCerts = [];

function renderPopupCerts() {
  const list = document.getElementById('popupCertList');
  const btn  = document.getElementById('certsUploadBtn');
  const lbl  = document.getElementById('popupCertsLabel');
  if (lbl) lbl.textContent = popupCerts.length ? `(${popupCerts.length} saved)` : '(none saved)';
  if (!popupCerts.length) {
    list.innerHTML = '<p style="font-size:11px;color:var(--ink-secondary);margin: 0;">No certifications saved — add them in ⚙️ Settings.</p>';
    btn.disabled = true;
    return;
  }
  btn.disabled = false;
  list.innerHTML = '';
  popupCerts.forEach((c, i) => {
    const label = document.createElement('label');
    label.style.cssText = 'display:flex;align-items:center;gap: var(--sp-2);font-size:11px;cursor:pointer;background:var(--surface-sunk);border:1px solid var(--hairline);border-radius: var(--r-sm);padding: var(--sp-2) var(--sp-3);';
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = true; cb.dataset.idx = i;
    const span = document.createElement('span');
    span.textContent = '📜 ' + c.name;
    span.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    label.appendChild(cb);
    label.appendChild(span);
    list.appendChild(label);
  });
}

chrome.storage.local.get('certifications', (d) => {
  popupCerts = d.certifications || [];
  renderPopupCerts();
});

document.getElementById('certsToggleBtn').addEventListener('click', () => {
  const section = document.getElementById('certsSection');
  section.classList.toggle('open');
  document.getElementById('certsToggleBtn').textContent =
    section.classList.contains('open') ? '✖ Close' : '📜 Certs';
  // Close other sections
  ['emailSection', 'analyzeSection', 'tailorSection'].forEach(id =>
    document.getElementById(id).classList.remove('open'));
  document.getElementById('emailToggleBtn').textContent   = '📧 Email';
  document.getElementById('analyzeToggleBtn').textContent = '🎯 Job Fit';
  document.getElementById('tailorToggleBtn').textContent  = '✨ Tailor Resume';
});

// Injected into each frame: place cert PDFs into certification/license file inputs
function injectCertFiles(certArr) {
  const toFile = (c) => {
    const byteStr = atob(c.base64);
    const bytes = new Uint8Array(byteStr.length);
    for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
    return new File([new Blob([bytes], { type: 'application/pdf' })], c.name, { type: 'application/pdf' });
  };
  const all = (()=>{const o=[];const v=n=>{try{n.querySelectorAll('input[type="file"]').forEach(e=>o.push(e))}catch(_){}try{n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)v(e.shadowRoot)})}catch(_){}};v(document);return o;})();
  if (!all.length) return 0;
  const certKw   = ['cert', 'license', 'licence', 'credential', 'qualif', 'transcript', 'diploma'];
  const genericKw = ['additional', 'other', 'attach', 'document', 'upload', 'file'];
  const resumeKw = ['resume', 'cv', 'curriculum', 'cover'];
  const hint = el => (el.name + ' ' + el.id + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase();
  let targets = all.filter(el => certKw.some(k => hint(el).includes(k)));
  if (!targets.length) targets = all.filter(el => genericKw.some(k => hint(el).includes(k)) && !resumeKw.some(k => hint(el).includes(k)));
  if (!targets.length) return 0;
  const files = certArr.map(toFile);
  let placed = 0;
  if (targets[0].multiple) {
    try {
      const dt = new DataTransfer();
      files.forEach(f => dt.items.add(f));
      targets[0].files = dt.files;
      targets[0].dispatchEvent(new Event('change', { bubbles: true }));
      targets[0].style.outline = '2px solid #16a34a';
      placed = files.length;
    } catch (_) {}
  } else {
    files.forEach((f, i) => {
      const t = targets[i];
      if (!t) return;
      try {
        const dt = new DataTransfer();
        dt.items.add(f);
        t.files = dt.files;
        t.dispatchEvent(new Event('change', { bubbles: true }));
        t.style.outline = '2px solid #16a34a';
        placed++;
      } catch (_) {}
    });
  }
  return placed;
}

document.getElementById('certsUploadBtn').addEventListener('click', async () => {
  const btn = document.getElementById('certsUploadBtn');
  const checked = Array.from(document.querySelectorAll('#popupCertList input:checked'))
    .map(cb => popupCerts[parseInt(cb.dataset.idx)]).filter(Boolean);
  if (!checked.length) return;

  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Uploading...';

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let placed = 0;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: injectCertFiles,
      args: [checked.map(c => ({ name: c.name, base64: c.base64 }))]
    });
    placed = results.reduce((sum, r) => sum + (r.result || 0), 0);
  } catch (_) {}

  btn.textContent = placed > 0
    ? `✅ ${placed} uploaded!`
    : '⚠️ No certification field found';
  btn.disabled = false;
  setTimeout(() => { btn.textContent = orig; }, 2500);
});

// ── Resume history: save the exact version used for each application ─────────
// One entry per tailoring run (history.js): Fill, Upload and Email all call
// this, and saving the same run again updates its entry.
async function saveTailoredHistory() {
  const s = await chrome.storage.local.get(['lastTailorScores', 'lastTailoredLatex', 'lastTailoredResume', 'lastTailorCL', 'lastTailorInstructions', 'lastTailorRunId']);
  // The popup is LaTeX-only: the result lives in lastTailoredLatex.
  const resumeText = (s.lastTailoredLatex || s.lastTailoredResume || '').trim();
  const instr = s.lastTailorInstructions || {};
  if (!resumeText) return;
  let runId = s.lastTailorRunId;
  if (!runId) {                         // a result tailored before run ids existed
    runId = JafHistory.newId();
    await chrome.storage.local.set({ lastTailorRunId: runId });
  }
  const info = s.lastTailorScores || {};
  await JafHistory.addHistoryEntry({
    runId,
    company:     info.company  || '',
    jobTitle:    info.jobTitle || '',
    scoreBefore: info.before ?? null,
    scoreAfter:  info.after  ?? null,
    resumeText,
    coverLetter: (s.lastTailorCL || '').trim(),
    instructions: instr.text || '',
    instructionsHash: instr.text ? instr.hash : ''
  });
}

// Professional filename based on the candidate's name (never "tailored")
async function candidateFileName(suffix) {
  const d = await chrome.storage.local.get('fullName');
  const base = (d.fullName || '').trim().replace(/[^A-Za-z0-9 ]/g, '').replace(/\s+/g, '_');
  return (base ? base + '_' : '') + suffix;
}

// ── ATS scoring (before/after) ────────────────────────────────────────────────
let tailorScores = null; // { before, after, missing[], company, jobTitle }

async function analyzeResumeFit(data, jobDesc, resumeText) {
  const profile = { ...data };
  // Score exactly this text (the tailored draft), whatever the resume source switch says.
  if (resumeText) { profile.resume = resumeText; profile.pdfBase64 = null; profile.resumeSource = 'text'; }
  try {
    const r = await chrome.runtime.sendMessage({ type: 'ANALYZE_JOB', profile, jobDescription: jobDesc });
    return (r && !r.error && r.data) ? r.data : null;
  } catch (_) { return null; }
}

function renderTailorScores(s) {
  const row  = document.getElementById('tailorScoreRow');
  const gaps = document.getElementById('tailorGapsBox');
  if (!s || s.after == null) { row.style.display = 'none'; gaps.style.display = 'none'; return; }

  row.style.display = 'flex';
  document.getElementById('scoreBefore').textContent = s.before != null ? s.before : '—';
  const afterEl = document.getElementById('scoreAfter');
  afterEl.textContent = s.after;
  afterEl.style.color = s.after >= 80 ? '#16a34a' : s.after >= 65 ? '#b45309' : '#b91c1c';

  const deltaEl = document.getElementById('scoreDelta');
  if (s.before != null) {
    const d = s.after - s.before;
    deltaEl.textContent = (d >= 0 ? '+' : '') + d + (d < 5 ? ' ⚠️ low gain' : '');
    deltaEl.style.color = d >= 10 ? '#16a34a' : d >= 5 ? '#b45309' : '#b91c1c';
  } else deltaEl.textContent = '';

  const chips = document.getElementById('tailorGapChips');
  chips.innerHTML = '';
  if (s.missing && s.missing.length) {
    s.missing.forEach(kw => {
      const c = document.createElement('span');
      c.className = 'chip chip-red';
      c.textContent = kw;
      chips.appendChild(c);
    });
    gaps.style.display = 'block';
  } else gaps.style.display = 'none';
}

// ── Resume check (report for the candidate only; never inserted in the resume) ─
// Computed in code by resume-check.js. The only network work is the compile
// for the ATS text check, which is cached, so Compile & Upload reuses it.
let tailorCheck = null;

function startAtsTextCheck(source) {
  return chrome.runtime.sendMessage({ type: 'ATS_TEXT_CHECK', source })
    .then(r => {
      if (r && r.pdfBase64) lastCompiled = { key: srcKey(source), b64: r.pdfBase64 };
      return (r && !r.error && typeof r.text === 'string') ? { text: r.text, pages: r.pages ?? null } : { error: (r && r.error) || 'compile failed' };
    })
    .catch(e => ({ error: (e && e.message) || 'compile failed' }));
}

async function runResumeCheck({ source, questions = [], jobTitle = '', data = {}, atsReq = null } = {}) {
  source = String(source || '').trim();
  if (!globalThis.JafCheck || !/\\begin\s*\{\s*document\s*\}/.test(source)) return null;
  const st = await chrome.storage.local.get(['baseResumeTex', 'resume', 'instructions', 'resumeFacts', 'email', 'phone', 'linkedin', 'portfolio']);
  const prof = { ...st, ...Object.fromEntries(Object.entries(data || {}).filter(([, v]) => v)) };
  const ats = await (atsReq || startAtsTextCheck(source));
  // The resume the switch says is in use: its text is the source of truth for
  // the numbers check; roles are compared only against a LaTeX base.
  const ctx = await chrome.runtime.sendMessage({ type: 'RESUME_CONTEXT' }).catch(() => null) || {};
  const baseSrc = ctx.mode === 'tex' ? (prof.baseResumeTex || '') : '';
  const sourcesText = [ctx.text, baseSrc, ctx.mode === 'none' ? prof.resume : '', prof.instructions, st.resumeFacts, prof.email, prof.phone, prof.linkedin, prof.portfolio]
    .filter(Boolean).join('\n');
  let report;
  try {
    report = JafCheck.buildReport(source, {
      jobTitle, questions,
      baseSrc,
      sourcesText,
      profile: prof,
      extractedText: ats.text ?? null,
      atsError: ats.error
    });
  } catch (e) {
    console.warn('[JAF] Resume check failed', e);
    return null;
  }
  report.sourceKey = srcKey(source);
  report.mode = ctx.mode || '';
  report.pages = ats.pages ?? null;
  report.saved = [];
  tailorCheck = report;
  chrome.storage.local.set({ lastTailorCheck: report });
  renderResumeCheck(report);
  return report;
}

function renderResumeCheck(r) {
  const box = document.getElementById('tailorCheckBox');
  const list = document.getElementById('tailorCheckList');
  const qBox = document.getElementById('tailorCheckQuestions');
  if (!box || !list || !qBox) return;
  if (!r) { box.style.display = 'none'; return; }
  box.style.display = 'block';
  list.textContent = '';
  qBox.textContent = '';

  const row = (good, label, detail) => {
    const d = document.createElement('div');
    d.style.cssText = 'display:flex;gap:6px;align-items:baseline;margin-bottom:3px;';
    const mark = document.createElement('span');
    mark.textContent = good === null ? '·' : good ? '✓' : '⚠';
    mark.style.cssText = 'flex:none;width:12px;font-weight:700;color:' + (good === null ? 'var(--ink-secondary)' : good ? '#16a34a' : '#b45309');
    const text = document.createElement('span');
    const b = document.createElement('b');
    b.textContent = label;
    text.appendChild(b);
    if (detail) text.appendChild(document.createTextNode(' ' + detail));
    d.append(mark, text);
    list.appendChild(d);
  };
  const short = (arr, n = 6) => arr.slice(0, n).join(', ') + (arr.length > n ? ` +${arr.length - n} more` : '');

  // 1
  if (r.targetRole.status === 'unknown') row(null, 'Target role named:', 'unknown (job title not detected)');
  else row(r.targetRole.status === 'yes', 'Target role named:', r.targetRole.status === 'yes'
    ? `yes, "${r.targetRole.role}"`
    : `no. Posting: "${r.targetRole.role}". Summary opens: "${r.targetRole.opening.slice(0, 90)}${r.targetRole.opening.length > 90 ? '…' : ''}"`);
  // 2
  row(r.quantified.total > 0 && r.quantified.count * 2 >= r.quantified.total, 'Quantified bullets:', `${r.quantified.count} of ${r.quantified.total}`);
  // 3
  row(r.skills.inRange && !r.skills.duplicates.length, 'Skills shown:',
    `${r.skills.count}${r.skills.inRange ? '' : ' (aim for 8 to 12)'}` + (r.skills.duplicates.length ? `. Duplicates: ${short(r.skills.duplicates)}` : '. No duplicates'));
  // 4
  const verbBits = [];
  if (r.verbs.overused.length) verbBits.push(r.verbs.overused.map(v => `${v.verb} ×${v.count}`).join(', '));
  if (r.verbs.weak.length) verbBits.push('weak openers: ' + short(r.verbs.weak, 4));
  row(!verbBits.length, 'Verbs used more than twice:', verbBits.length ? verbBits.join('. ') : 'none');
  // 5
  row(!r.missingDates.length, 'Roles missing dates:', r.missingDates.length ? short(r.missingDates) + ' (left blank, never filled in)' : 'none');
  // 6
  row(!r.unbackedSkills.length, 'Skills not backed by a bullet:', r.unbackedSkills.length ? short(r.unbackedSkills, 8) : 'none');
  // 7
  if (r.ats.status === 'skipped') row(null, 'ATS text check:', 'not run (' + r.ats.error + ')');
  else {
    const bits = [];
    if (r.ats.junk.length) {
      const codes = [...new Set(r.ats.junk.map(j => j.code))];
      bits.push(`${r.ats.junk.length} junk character${r.ats.junk.length > 1 ? 's' : ''} (${short(codes, 4)}), e.g. "…${r.ats.junk[0].context.trim()}…"`);
    }
    if (r.ats.missingContacts.length) bits.push('missing: ' + r.ats.missingContacts.join(', '));
    if (r.ats.sectionOrder.missing.length) bits.push('sections not found: ' + short(r.ats.sectionOrder.missing));
    if (r.ats.sectionOrder.outOfOrder.length) bits.push('out of order: ' + short(r.ats.sectionOrder.outOfOrder));
    row(!bits.length, 'ATS text check:', bits.length ? bits.join('. ') : 'clean text, contact details found, sections in order');
  }
  if (r.tildes && r.tildes.length) row(false, 'Tilde used for "about":', short(r.tildes) + ' (write "about 100" or "100+")');
  // Extra: numbers that appear in none of your sources
  if (r.newNumbers.length) row(false, 'Numbers not in your sources:', r.newNumbers.slice(0, 4).map(n => `${n.number} ("${n.context.slice(0, 60)}")`).join('; '));
  else row(true, 'Numbers not in your sources:', 'none');
  if (r.mode === 'pdf') row(null, 'Roles vs your base resume:', 'not compared (resume source is the uploaded PDF)');
  if (r.roles && (r.roles.removed.length || r.roles.added.length || r.roles.dateChanged.length)) {
    const bits = [];
    if (r.roles.removed.length) bits.push('removed: ' + short(r.roles.removed));
    if (r.roles.added.length) bits.push('added: ' + short(r.roles.added));
    if (r.roles.dateChanged.length) bits.push('dates changed: ' + r.roles.dateChanged.map(x => `${x.role} (${x.from || 'none'} → ${x.to || 'none'})`).join(', '));
    row(false, 'Roles changed vs your base resume:', bits.join('. '));
  }

  // 8. Questions, each with an answer box that can be saved to Resume Facts
  const head = document.createElement('div');
  head.style.cssText = 'font-weight:600;margin:6px 0 3px;';
  head.textContent = r.questions.length ? 'Questions for you' : 'Questions for you: none';
  qBox.appendChild(head);
  r.questions.forEach((q, i) => {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'margin-bottom:6px;';
    const qt = document.createElement('div');
    qt.textContent = q;
    const line = document.createElement('div');
    line.style.cssText = 'display:flex;gap:4px;margin-top:2px;';
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Your real answer';
    input.style.cssText = 'flex:1;min-width:0;padding:3px 6px;font-size:var(--text-xs);border:1px solid var(--hairline);border-radius:var(--r-sm);background:var(--surface-sunk);color:var(--ink);';
    const save = document.createElement('button');
    save.className = 'btn-sm';
    save.textContent = (r.saved || []).includes(i) ? 'Saved ✓' : 'Save to Resume Facts';
    save.disabled = (r.saved || []).includes(i);
    save.addEventListener('click', async () => {
      const answer = input.value.trim();
      if (!answer) { input.focus(); return; }
      await saveResumeFact(q, answer);
      r.saved = [...new Set([...(r.saved || []), i])];
      chrome.storage.local.set({ lastTailorCheck: r });
      save.textContent = 'Saved ✓';
      save.disabled = true;
      input.disabled = true;
    });
    line.append(input, save);
    wrap.append(qt, line);
    qBox.appendChild(wrap);
  });
  updateCheckStale();
}

// Append "Q: … A: …" to Resume Facts. JafStorage.set queues it for the
// encrypted sync blob; plain chrome.storage would not.
async function saveResumeFact(question, answer) {
  const st = await chrome.storage.local.get('resumeFacts');
  const line = `Q: ${question.replace(/\s+/g, ' ').trim()} A: ${answer.replace(/\s+/g, ' ').trim()}`;
  const next = [String(st.resumeFacts || '').trim(), line].filter(Boolean).join('\n');
  if (globalThis.JafStorage) await JafStorage.set({ resumeFacts: next });
  else await chrome.storage.local.set({ resumeFacts: next });
}

function updateCheckStale() {
  const note = document.getElementById('tailorCheckStale');
  if (!note) return;
  const current = (document.getElementById('tailorPreview')?.value || '').trim();
  note.style.display = (tailorCheck && current && tailorCheck.sourceKey !== srcKey(current)) ? 'block' : 'none';
}

// Restore state across popup opens
chrome.storage.local.get(['lastTailoredResume', 'lastTailoredLatex', 'lastTailoredFormat', 'savedTailorDesc', 'lastTailorCL', 'lastTailorScores', 'baseResumeTex', 'lastTailorCheck', 'lastTailorInstructions'], (d) => {
  // Set here, not only in mount(), so the render below never races mount's read.
  if (globalThis.JafInstrUI && d.lastTailorInstructions) JafInstrUI.state = d.lastTailorInstructions;
  if (d.savedTailorDesc) document.getElementById('tailorJobDesc').value = d.savedTailorDesc;
  tailorFormat = 'latex'; // LaTeX-only
  refreshTailorFormatUI();
  const content = d.lastTailoredLatex;
  if (content) document.getElementById('tailorPanel').style.display = 'block';
  if (d.lastTailorCL) {
    document.getElementById('tailorCLPreview').value = d.lastTailorCL;
    document.getElementById('tailorCLPanel').style.display = 'block';
  }
  if (d.lastTailorScores) {
    tailorScores = d.lastTailorScores;
    renderTailorScores(tailorScores);
  }
  updateTailoredHint(d.lastTailoredLatex || d.lastTailoredResume);
  if (d.lastTailorCheck && content) {
    tailorCheck = d.lastTailorCheck;
    // refreshTailorFormatUI() fills the preview from storage asynchronously;
    // a storage read issued after it resolves after it, so the "edited since
    // this check" note compares against the restored text.
    chrome.storage.local.get(tailorStorageKey(), () => {
      renderResumeCheck(tailorCheck);
      globalThis.JafInstrUI?.render(tailorCheck.pages ?? null);
      globalThis.JafInstrUI?.updateStale();
    });
  }
});

globalThis.JafInstrUI?.mount();
document.getElementById('tailorPreview')?.addEventListener('input', () => globalThis.JafInstrUI?.updateStale());

if (globalThis.JafResumeSource) JafResumeSource.mount(document.getElementById('tailorResumeSource'));

document.getElementById('tailorCheckRerun')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const source = document.getElementById('tailorPreview').value.trim();
  if (!source) return;
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Checking...';
  const prev = tailorCheck;
  const r = await runResumeCheck({ source, questions: prev?.questions || [], jobTitle: prev?.jobTitle || tailorScores?.jobTitle || '' });
  if (r && prev?.saved?.length) { r.saved = prev.saved; chrome.storage.local.set({ lastTailorCheck: r }); renderResumeCheck(r); }
  btn.disabled = false;
  btn.textContent = orig;
});

function updateTailoredHint(text) {
  const hint = document.getElementById('tailoredHint');
  if (hint) hint.textContent = (text || '').trim() ? '(ready ✓)' : '(none yet — use ✨ Tailor Resume)';
}

document.getElementById('tailorJobDesc').addEventListener('input', (e) => {
  chrome.storage.local.set({ savedTailorDesc: e.target.value });
});

// Paste the job description straight from the clipboard (replaces the field).
document.getElementById('pasteJobBtnTailor').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const ta  = document.getElementById('tailorJobDesc');
  const orig = btn.textContent;
  try {
    const text = await navigator.clipboard.readText();
    if (text && text.trim()) {
      ta.value = text.trim();
      ta.dispatchEvent(new Event('input', { bubbles: true })); // saves savedTailorDesc
      btn.textContent = '✅ Pasted';
    } else {
      btn.textContent = '⚠️ Clipboard empty';
    }
  } catch (_) {
    btn.textContent = '⚠️ Allow clipboard';
  }
  setTimeout(() => { btn.textContent = orig; }, 1800);
});
document.getElementById('tailorPreview').addEventListener('input', (e) => {
  chrome.storage.local.set({ [tailorStorageKey()]: e.target.value });
  updateTailoredHint(e.target.value);
  updateCheckStale();
});
document.getElementById('tailorCLPreview').addEventListener('input', (e) => {
  chrome.storage.local.set({ lastTailorCL: e.target.value });
});

document.getElementById('tailorFmtTextBtn').addEventListener('click', () => {
  tailorFormat = 'text';
  chrome.storage.local.set({ lastTailoredFormat: 'text' });
  refreshTailorFormatUI();
});
document.getElementById('tailorFmtLatexBtn').addEventListener('click', () => {
  tailorFormat = 'latex';
  chrome.storage.local.set({ lastTailoredFormat: 'latex' });
  refreshTailorFormatUI();
});

// Section toggle
document.getElementById('tailorToggleBtn').addEventListener('click', () => {
  const section = document.getElementById('tailorSection');
  section.classList.toggle('open');
  document.getElementById('tailorToggleBtn').textContent =
    section.classList.contains('open') ? '✖ Close' : '✨ Tailor Resume';
  // Close other sections
  document.getElementById('emailSection').classList.remove('open');
  document.getElementById('analyzeSection').classList.remove('open');
  document.getElementById('certsSection').classList.remove('open');
  document.getElementById('emailToggleBtn').textContent   = '📧 Email';
  document.getElementById('analyzeToggleBtn').textContent = '🎯 Job Fit';
  document.getElementById('certsToggleBtn').textContent   = '📜 Certs';
});

document.getElementById('grabJobBtnTailor').addEventListener('click', (e) => {
  grabJobFromPage('tailorJobDesc', e.currentTarget);
});

document.getElementById('tailorResumeBtn').addEventListener('click', async () => {
  const btn      = document.getElementById('tailorResumeBtn');
  const panel    = document.getElementById('tailorPanel');
  const statusEl = document.getElementById('tailorStatus');
  const preview  = document.getElementById('tailorPreview');
  const jobDesc  = document.getElementById('tailorJobDesc').value.trim();

  if (!jobDesc) {
    setStatus('❌ Paste a job description first (or click 📋 Grab from Page).', 'error');
    return;
  }

  // Same full profile keys as cover letter generation (+ LaTeX template)
  const PROFILE_KEYS = [
    'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
    'fullName','email','phone','location','linkedin','jobTitle',
    'resume','instructions','pdfBase64','references','baseResumeTex'
  ];
  const data = await chrome.storage.local.get(PROFILE_KEYS);
  const provider = data.aiProvider || 'gemini';

  if (provider === 'gemini' && !data.geminiKey) { setStatus('❌ No Gemini API key. Click ⚙️ Settings.', 'error'); return; }
  if (provider === 'claude' && !data.apiKey)    { setStatus('❌ No Claude API key. Click ⚙️ Settings.', 'error'); return; }
  if (provider === 'groq'   && !data.groqKey)   { setStatus('❌ No Groq API key. Click ⚙️ Settings.', 'error'); return; }
  if (!data.resume && !data.pdfBase64 && !data.baseResumeTex) {
    setStatus('❌ No resume found. Click ⚙️ Settings.', 'error'); return;
  }

  const includeResume = document.getElementById('tailorIncludeResume').checked;
  const includeCL     = document.getElementById('tailorIncludeCL').checked;

  if (!includeResume && !includeCL) {
    setStatus('Pick at least one — tailored resume or cover letter.', 'error');
    return;
  }
  const clStyle   = document.getElementById('tailorCLStyle').value;
  const clPanel   = document.getElementById('tailorCLPanel');
  const clStatus  = document.getElementById('tailorCLStatus');
  const clPreview = document.getElementById('tailorCLPreview');

  btn.disabled = true;
  btn.textContent = includeResume && includeCL ? '⏳ Writing resume + cover letter...'
                  : includeResume               ? '⏳ Tailoring resume...'
                                                : '⏳ Writing cover letter...';
  panel.style.display = 'block';
  statusEl.textContent = '⏳ Working...';
  statusEl.style.color = 'var(--ink-secondary)';
  if (includeCL) {
    clPanel.style.display = 'block';
    clStatus.textContent = '⏳ Working...';
    clStatus.style.color = 'var(--ink-secondary)';
  }

  // Box + ticked presets. Sent apart from the job description; the
  // background keeps them in separate, labeled prompt sections.
  const instructions = includeResume && globalThis.JafInstrUI ? JafInstrUI.current() : '';

  // Fire the AI calls in parallel: resume + cover letter + baseline ATS score
  const resumeReq = includeResume
    ? chrome.runtime.sendMessage({
        type: 'GENERATE_TAILORED_RESUME',
        profile: data,
        jobDescription: jobDesc,
        format: tailorFormat,
        instructions
      }).catch(e => ({ error: e.message }))
    : Promise.resolve(null);

  const clReq = includeCL
    ? chrome.runtime.sendMessage({
        type: 'GENERATE_COVER_LETTER',
        profile: data,
        jobDescription: jobDesc,
        style: clStyle
      }).catch(e => ({ error: e.message }))
    : Promise.resolve(null);

  const baseScoreReq = includeResume ? analyzeResumeFit(data, jobDesc, null) : Promise.resolve(null);

  const [result, clResult, baseData] = await Promise.all([resumeReq, clReq, baseScoreReq]);

  if (clResult) {
    if (clResult.error) {
      clStatus.textContent = '❌ ' + clResult.error;
      clStatus.style.color = '#b91c1c';
    } else {
      clPreview.value = clResult.text;
      chrome.storage.local.set({ lastTailorCL: clResult.text, lastCoverLetterStyle: clResult.style || clStyle });
      clStatus.textContent = '✅ Ready — edit if needed';
      clStatus.style.color = '#16a34a';
    }
  }

  if (!includeResume) {
    // Cover-letter-only run: no resume output to render or score.
    panel.style.display = 'none';
    btn.disabled = false;
    btn.textContent = 'Tailor Resume + Cover Letter';
    statusEl.textContent = '';
    return;
  }

  if (result.error) {
    btn.disabled = false;
    btn.textContent = '✨ Tailor Resume + Cover Letter';
    statusEl.textContent = '❌ ' + result.error;
    statusEl.style.color = '#b91c1c';
    return;
  }

  preview.value = result.text;
  // A new run: its history entry is created on first use (Fill/Upload/Email).
  chrome.storage.local.set({ [tailorStorageKey()]: result.text, lastTailorRunId: JafHistory.newId() });
  updateTailoredHint(result.text);
  if (globalThis.JafInstrUI) {
    await JafInstrUI.prepare({ text: result.text, used: instructions, hash: result.instructionsHash, report: result.instructions || null });
  }

  // Compile + extract text for the Resume check while the after-score runs.
  const atsReq = startAtsTextCheck(result.text);

  // Score the tailored resume (before → after)
  btn.textContent = '⏳ Scoring ATS match...';
  statusEl.textContent = '⏳ Scoring ATS match...';
  const afterData = await analyzeResumeFit(data, jobDesc, result.text);
  tailorScores = {
    before:   baseData?.score ?? null,
    after:    afterData?.score ?? null,
    missing:  afterData?.missing_keywords || [],
    company:  afterData?.company  || baseData?.company  || '',
    jobTitle: afterData?.job_title || baseData?.job_title || ''
  };
  chrome.storage.local.set({ lastTailorScores: tailorScores });
  renderTailorScores(tailorScores);

  btn.textContent = '⏳ Checking resume...';
  statusEl.textContent = '⏳ Checking resume...';
  await runResumeCheck({ source: result.text, questions: result.questions || [], jobTitle: tailorScores.jobTitle, data, atsReq });
  globalThis.JafInstrUI?.render(tailorCheck?.pages ?? null);

  btn.disabled = false;
  btn.textContent = '✨ Tailor Resume + Cover Letter';
  statusEl.textContent = '✅ Ready — compile & upload or download below';
  statusEl.style.color = '#16a34a';
});

// ── Fix-the-gaps loop: work still-missing keywords into the draft ────────────
document.getElementById('fixGapsBtn').addEventListener('click', async () => {
  const btn      = document.getElementById('fixGapsBtn');
  const statusEl = document.getElementById('tailorStatus');
  const preview  = document.getElementById('tailorPreview');
  const jobDesc  = document.getElementById('tailorJobDesc').value.trim();
  const missing  = tailorScores?.missing || [];
  const draft    = preview.value.trim();

  if (!missing.length || !draft || !jobDesc) return;

  const PROFILE_KEYS = [
    'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
    'fullName','email','phone','location','linkedin','jobTitle',
    'resume','instructions','pdfBase64','references','baseResumeTex'
  ];
  const data = await chrome.storage.local.get(PROFILE_KEYS);

  btn.disabled = true;
  btn.textContent = '⏳ Reworking resume...';

  let result;
  try {
    result = await chrome.runtime.sendMessage({
      type: 'GENERATE_TAILORED_RESUME',
      profile: data,
      jobDescription: jobDesc,
      format: 'latex',
      fixKeywords: missing,
      currentDraft: draft,
      instructions: globalThis.JafInstrUI?.state?.text || ''
    });
  } catch (e) {
    result = { error: e.message };
  }

  if (result.error) {
    btn.disabled = false;
    btn.textContent = '🔧 Work these into my resume';
    statusEl.textContent = '❌ ' + result.error;
    statusEl.style.color = '#b91c1c';
    return;
  }

  preview.value = result.text;
  chrome.storage.local.set({ [tailorStorageKey()]: result.text });
  updateTailoredHint(result.text);

  // Re-score after the revision
  btn.textContent = '⏳ Re-scoring...';
  const afterData = await analyzeResumeFit(data, jobDesc, result.text);
  tailorScores = {
    ...(tailorScores || {}),
    after:   afterData?.score ?? tailorScores?.after ?? null,
    missing: afterData?.missing_keywords || []
  };
  chrome.storage.local.set({ lastTailorScores: tailorScores });
  renderTailorScores(tailorScores);

  if (globalThis.JafInstrUI) {
    const prev = JafInstrUI.state;
    await JafInstrUI.prepare({ text: result.text, used: prev?.text || '', hash: result.instructionsHash, report: result.instructions || null, keep: prev });
  }

  btn.textContent = '⏳ Checking resume...';
  await runResumeCheck({ source: result.text, questions: result.questions || [], jobTitle: tailorScores.jobTitle || '', data });
  globalThis.JafInstrUI?.render(tailorCheck?.pages ?? null);

  btn.disabled = false;
  btn.textContent = '🔧 Work these into my resume';
  statusEl.textContent = '✅ Reworked — check the score';
  statusEl.style.color = '#16a34a';
});

// Download helper (works in extension popup pages)
function downloadFile(content, filename, mimeType) {
  const bytes = Uint8Array.from(unescape(encodeURIComponent(content)), c => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

document.getElementById('tailorCopyBtn').addEventListener('click', () => {
  const text = document.getElementById('tailorPreview').value;
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById('tailorCopyBtn');
    btn.textContent = '✅ Copied!';
    setTimeout(() => { btn.textContent = '📋 Copy'; }, 2000);
  });
});

document.getElementById('tailorTxtBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorPreview').value.trim();
  if (!text) return;
  downloadFile(text, await candidateFileName('Resume.txt'), 'text/plain');
});

document.getElementById('tailorPdfBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorPreview').value.trim();
  if (!text) return;
  downloadFile(resumeToPdf(text), await candidateFileName('Resume.pdf'), 'application/pdf');
});

document.getElementById('tailorTexBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorPreview').value.trim();
  if (!text) return;
  downloadFile(text, await candidateFileName('Resume.tex'), 'application/x-tex');
});

// ── Cover letter panel actions ───────────────────────────────────────────────
document.getElementById('tailorCLCopyBtn').addEventListener('click', () => {
  const text = document.getElementById('tailorCLPreview').value;
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById('tailorCLCopyBtn');
    btn.textContent = '✅ Copied!';
    setTimeout(() => { btn.textContent = '📋 Copy'; }, 2000);
  });
});

document.getElementById('tailorCLPdfBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorCLPreview').value.trim();
  if (!text) return;
  const btn = document.getElementById('tailorCLPdfBtn');
  btn.disabled = true; btn.textContent = '⏳';
  const b64 = await clPdfBase64(text);
  if (b64) downloadBase64(b64, await candidateFileName('Cover_Letter.pdf'), 'application/pdf');
  btn.disabled = false;
  btn.textContent = b64 ? '🍃 Compile & Download' : '❌ compile failed';
  if (!b64) setTimeout(() => { btn.textContent = '🍃 Compile & Download'; }, 2500);
});

// Cover letter → download the LaTeX .tex source (matches the resume's .tex button)
document.getElementById('tailorCLTexBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorCLPreview').value.trim();
  if (!text) return;
  const prof = await chrome.storage.local.get(['fullName', 'location', 'phone', 'email']);
  downloadFile(clToLatex(text, prof), await candidateFileName('Cover_Letter.tex'), 'application/x-tex');
});

// Cover letter → copy the LaTeX source and open Overleaf (matches the resume's Overleaf button)
document.getElementById('tailorCLOverleafBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorCLPreview').value.trim();
  if (!text) return;
  const prof = await chrome.storage.local.get(['fullName', 'location', 'phone', 'email']);
  navigator.clipboard.writeText(clToLatex(text, prof)).then(() => {
    chrome.tabs.create({ url: 'https://www.overleaf.com/project' });
  });
});

// Inject the cover letter as a PDF into the page's cover letter upload field
// (compiled via LaTeX when the user's template is saved — matches the resume)
document.getElementById('tailorCLUploadBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorCLPreview').value.trim();
  const btn  = document.getElementById('tailorCLUploadBtn');
  if (!text) return;
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Compiling...';
  const b64 = await clPdfBase64(text);
  if (!b64) {
    btn.disabled = false;
    btn.textContent = '❌ Compile failed';
    setTimeout(() => { btn.textContent = orig; }, 2500);
    return;
  }
  btn.textContent = '⏳ Uploading...';
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let ok = false;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: injectCoverPdfIntoFileInput,
      args: [b64, await candidateFileName('Cover_Letter.pdf')]
    });
    ok = results.some(r => r.result === true);
  } catch (_) {}
  btn.disabled = false;
  btn.textContent = ok ? '✅ Uploaded!' : '⚠️ No CL field found';
  setTimeout(() => { btn.textContent = orig; }, 2500);
});

// Binary-safe download from base64 (used for compiled PDFs)
function downloadBase64(b64, filename, mimeType) {
  const byteStr = atob(b64);
  const bytes = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Compile the LaTeX source server-side (TeXLive — same engine as Overleaf) and download the PDF
document.getElementById('tailorCompileBtn').addEventListener('click', async () => {
  const btn    = document.getElementById('tailorCompileBtn');
  const source = document.getElementById('tailorPreview').value.trim();
  if (!source) return;

  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Compiling...';

  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: 'COMPILE_LATEX', source });
  } catch (e) {
    result = { error: e.message };
  }

  btn.disabled = false;
  if (result.error) {
    btn.textContent = '❌ ' + (result.error.length > 40 ? result.error.slice(0, 40) + '…' : result.error);
    document.getElementById('tailorStatus').textContent = '❌ ' + result.error;
    document.getElementById('tailorStatus').style.color = '#b91c1c';
    setTimeout(() => { btn.textContent = orig; }, 4000);
    return;
  }

  downloadBase64(result.pdfBase64, await candidateFileName('Resume.pdf'), 'application/pdf');
  btn.textContent = '✅ PDF downloaded!';
  setTimeout(() => { btn.textContent = orig; }, 2500);
});

// Compile the LaTeX source, then inject the resulting PDF into the page's resume upload field
// Holds the last successful compile so a failed upload never forces a recompile.
let lastCompiled = { key: '', b64: '' };
function srcKey(s) { let h = 0; for (let i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; } return 'h' + (h >>> 0).toString(36) + '_' + s.length; }

document.getElementById('tailorCompileUploadBtn').addEventListener('click', async () => {
  const btn    = document.getElementById('tailorCompileUploadBtn');
  const source = document.getElementById('tailorPreview').value.trim();
  if (!source) return;

  const orig = btn.textContent;
  btn.disabled = true;

  const key = srcKey(source);
  let result;
  if (lastCompiled.key === key && lastCompiled.b64) {
    // Already compiled this exact source — skip the network entirely.
    result = { pdfBase64: lastCompiled.b64 };
    btn.textContent = '⏳ Uploading...';
  } else {
    btn.textContent = '⏳ Compiling...';
    try {
      result = await chrome.runtime.sendMessage({ type: 'COMPILE_LATEX', source });
    } catch (e) {
      result = { error: (e && e.message) || 'the popup closed before the compile finished' };
    }
    if (result && !result.error && result.pdfBase64) lastCompiled = { key, b64: result.pdfBase64 };
  }

  if (!result || result.error || !result.pdfBase64) {
    btn.disabled = false;
    btn.textContent = '❌ Compile failed';
    document.getElementById('tailorStatus').textContent = '❌ ' + reportCompileFailure(result, 'tailored resume compile') + ' — details below; press again to retry.';
    document.getElementById('tailorStatus').style.color = '#b91c1c';
    setTimeout(() => { btn.textContent = orig; }, 3000);
    return;
  }

  btn.textContent = '⏳ Uploading...';
  const pdfName = await candidateFileName('Resume.pdf');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let ok = false;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: injectPdfIntoFileInput,
      args: [result.pdfBase64, pdfName]
    });
    ok = results.some(r => r.result === true);
  } catch (_) {}

  btn.disabled = false;
  btn.textContent = ok ? '✅ Uploaded!' : '⚠️ No upload field found';
  if (!ok) {
    const st = document.getElementById('tailorStatus');
    st.textContent = '✅ PDF compiled and kept. Click the resume upload box on the page, then press this button again — it will upload instantly (no recompile).';
    st.style.color = '#b45309';
  }
  setTimeout(() => { btn.textContent = orig; }, 3000);
  if (ok) saveTailoredHistory();
});

// Copy LaTeX to clipboard and open Overleaf in a new tab
document.getElementById('tailorOverleafBtn').addEventListener('click', () => {
  const text = document.getElementById('tailorPreview').value.trim();
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    chrome.tabs.create({ url: 'https://www.overleaf.com/project' });
  });
});

// Inject the tailored resume as a PDF into the page's resume upload field
document.getElementById('tailorUploadBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorPreview').value.trim();
  const btn  = document.getElementById('tailorUploadBtn');
  if (!text) return;
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳';

  const pdfB64 = btoa(unescape(encodeURIComponent(resumeToPdf(text))));
  const pdfName = await candidateFileName('Resume.pdf');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let ok = false;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: injectPdfIntoFileInput,
      args: [pdfB64, pdfName]
    });
    ok = results.some(r => r.result === true);
  } catch (_) {}

  btn.textContent = ok ? '✅ Uploaded!' : '⚠️ No file input found';
  btn.disabled = false;
  setTimeout(() => { btn.textContent = orig; }, 2500);
  if (ok) saveTailoredHistory();
});

document.getElementById('emailToggleBtn').addEventListener('click', () => {
  const section = document.getElementById('emailSection');
  section.classList.toggle('open');
  // Close other sections
  document.getElementById('tailorSection').classList.remove('open');
  document.getElementById('certsSection').classList.remove('open');
  document.getElementById('tailorToggleBtn').textContent = '✨ Tailor Resume';
  document.getElementById('certsToggleBtn').textContent  = '📜 Certs';
  document.getElementById('emailToggleBtn').textContent =
    section.classList.contains('open') ? '✖ Close' : '📧 Email Application';
});

document.getElementById('genEmailBtn').addEventListener('click', async () => {
  const recipient = document.getElementById('recipientEmail').value.trim();
  if (!recipient) {
    document.getElementById('emailStatus').textContent = '❌ Enter a recipient email first.';
    document.getElementById('emailStatus').style.color = '#b91c1c';
    return;
  }

  const PROFILE_KEYS = [
    'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
    'fullName','email','phone','location','jobTitle',
    'resume','instructions','pdfBase64','references','baseResumeTex'
  ];
  const data = await chrome.storage.local.get(PROFILE_KEYS);
  const provider = data.aiProvider || 'gemini';

  if (provider === 'gemini' && !data.geminiKey) { setStatus('❌ No Gemini key. Click ⚙️ Settings.', 'error'); return; }
  if (provider === 'claude' && !data.apiKey)    { setStatus('❌ No Claude key. Click ⚙️ Settings.', 'error'); return; }

  const genBtn = document.getElementById('genEmailBtn');
  genBtn.disabled = true;
  genBtn.textContent = '⏳ Writing email...';

  const jobDesc = document.getElementById('emailJobDesc').value.trim();

  let result;
  try {
    result = await chrome.runtime.sendMessage({
      type: 'GENERATE_EMAIL',
      profile: data,
      jobDescription: jobDesc,
      recipientEmail: recipient
    });
  } catch (e) {
    document.getElementById('emailStatus').textContent = '❌ ' + e.message;
    document.getElementById('emailStatus').style.color = '#b91c1c';
    genBtn.disabled = false;
    genBtn.textContent = '✉️ Write Email';
    return;
  }

  genBtn.disabled = false;
  genBtn.textContent = '✉️ Write Email';

  if (result.error) {
    document.getElementById('emailStatus').textContent = '❌ ' + result.error;
    document.getElementById('emailStatus').style.color = '#b91c1c';
    return;
  }

  generatedEmail = result;
  document.getElementById('emailSubjectPreview').textContent = '📨 ' + result.subject;
  document.getElementById('emailBodyPreview').textContent = result.body;
  document.getElementById('emailPreviewBox').style.display = 'block';
  document.getElementById('emailStatus').textContent = '';
});

document.getElementById('editEmailBtn').addEventListener('click', () => {
  if (!generatedEmail) return;
  const newBody = prompt('Edit email body:', generatedEmail.body);
  if (newBody !== null) {
    generatedEmail.body = newBody;
    document.getElementById('emailBodyPreview').textContent = newBody;
  }
});

document.getElementById('copyEmailBtn').addEventListener('click', () => {
  if (!generatedEmail) return;
  const text = `Subject: ${generatedEmail.subject}\n\n${generatedEmail.body}`;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById('copyEmailBtn');
    btn.textContent = '✅ Copied!';
    setTimeout(() => { btn.textContent = '📋 Copy'; }, 2000);
  });
});

document.getElementById('sendEmailBtn').addEventListener('click', async () => {
  if (!generatedEmail) return;

  const recipient = document.getElementById('recipientEmail').value.trim();
  const sendBtn   = document.getElementById('sendEmailBtn');
  const statusEl  = document.getElementById('emailStatus');

  sendBtn.disabled = true;
  sendBtn.textContent = '⏳ Sending...';
  statusEl.textContent = '';
  statusEl.style.color = '#555';

  const data = await chrome.storage.local.get(['pdfBase64', 'pdfName', 'fullName']);

  const attachResume = document.getElementById('popupAttachResume').checked;
  const attachCL     = document.getElementById('popupAttachCL').checked;
  const coverLetterText = attachCL
    ? (document.getElementById('popupCLPreview').value.trim() || null)
    : null;

  if (attachCL && !coverLetterText) {
    statusEl.textContent = '⚠️ Click Generate first to create your cover letter.';
    statusEl.style.color = '#92400e';
    sendBtn.disabled = false;
    sendBtn.textContent = '🚀 Send Email';
    return;
  }

  // Tailored resume override — always the LaTeX-compiled version (LaTeX-only).
  const useTailored   = document.getElementById('useTailoredResume').checked;
  const tStore        = await chrome.storage.local.get('lastTailoredLatex');
  const tailoredLatex = (tStore.lastTailoredLatex || '').trim();

  if (useTailored && !tailoredLatex) {
    statusEl.textContent = '⚠️ Generate a tailored resume first — click ✨ Tailor Resume.';
    statusEl.style.color = '#92400e';
    sendBtn.disabled = false;
    sendBtn.textContent = '🚀 Send Email';
    return;
  }

  let sendPdfBase64 = null;
  let sendPdfName   = null;
  if (attachResume && !useTailored) {
    statusEl.textContent = '⏳ Preparing resume PDF...';
    const base = await chrome.runtime.sendMessage({ type: 'BASE_RESUME_PDF' }).catch(e => ({ error: e.message }));
    if (!base || base.error || !base.pdfBase64) {
      statusEl.textContent = '❌ Resume PDF unavailable: ' + ((base && base.error) || 'no response') + ' Untick "Attach resume" or try again.';
      statusEl.style.color = '#b91c1c';
      sendBtn.disabled = false;
      sendBtn.textContent = '🚀 Send Email';
      return;
    }
    sendPdfBase64 = base.pdfBase64;
    sendPdfName   = base.pdfName;
  }
  if (useTailored) {
    statusEl.textContent = '⏳ Compiling resume PDF...';
    const comp = await chrome.runtime.sendMessage({ type: 'COMPILE_LATEX', source: tailoredLatex }).catch(() => null);
    if (comp && !comp.error && comp.pdfBase64) {
      sendPdfBase64 = comp.pdfBase64;
      sendPdfName   = await candidateFileName('Resume.pdf');
    } else {
      statusEl.textContent = '❌ Resume compile failed: ' + reportCompileFailure(comp, 'email resume compile') + ' — see details below.';
      statusEl.style.color = '#b91c1c';
      sendBtn.disabled = false;
      sendBtn.textContent = '🚀 Send Email';
      return;
    }
  }

  // Cover letter: always attached as a LaTeX-compiled PDF (matching the resume)
  let clAttachment  = null;
  let clTextForSend = null;
  if (coverLetterText) {
    statusEl.textContent = '⏳ Compiling cover letter PDF...';
    const b64 = await clPdfBase64(coverLetterText);
    if (!b64) {
      statusEl.textContent = '❌ Cover letter compile failed — try again.';
      statusEl.style.color = '#b91c1c';
      sendBtn.disabled = false;
      sendBtn.textContent = '🚀 Send Email';
      return;
    }
    clAttachment = { name: await candidateFileName('Cover_Letter.pdf'), base64: b64, mime: 'application/pdf' };
  }

  // SOQ (Statement of Qualifications) — attach as a LaTeX-compiled PDF if selected
  let soqAttachment = null;
  if (document.getElementById('popupAttachSOQ').checked) {
    const soqStore = await chrome.storage.local.get('lastSOQ');
    const soqText  = (soqStore.lastSOQ || '').trim();
    if (!soqText) {
      statusEl.textContent = '⚠️ Generate an SOQ first — click 🏛️ SOQ.';
      statusEl.style.color = '#92400e';
      sendBtn.disabled = false; sendBtn.textContent = '🚀 Send Email'; return;
    }
    statusEl.textContent = '⏳ Compiling SOQ PDF...';
    const b64 = await soqPdfBase64(soqText);
    if (!b64) {
      statusEl.textContent = '❌ SOQ compile failed — try again.';
      statusEl.style.color = '#b91c1c';
      sendBtn.disabled = false; sendBtn.textContent = '🚀 Send Email'; return;
    }
    soqAttachment = { name: await candidateFileName('SOQ.pdf'), base64: b64, mime: 'application/pdf' };
  }

  const extra = [];
  if (document.getElementById('popupAttachCerts').checked && popupCerts.length) {
    popupCerts.forEach(c => extra.push({ name: c.name, base64: c.base64, mime: 'application/pdf' }));
  }
  if (clAttachment) extra.push(clAttachment);
  if (soqAttachment) extra.push(soqAttachment);

  let result;
  try {
    result = await chrome.runtime.sendMessage({
      type:            'SEND_EMAIL',
      to:              recipient,
      subject:         generatedEmail.subject,
      body:            generatedEmail.body,
      pdfBase64:       sendPdfBase64,
      pdfName:         sendPdfName,
      coverLetterText: clTextForSend,
      coverLetterName: clTextForSend ? await candidateFileName('Cover_Letter.txt') : null,
      extraAttachments: extra.length ? extra : null,
      senderName:      data.fullName || '',
      fromEmail:       document.getElementById('fromEmailSelect')?.value || null
    });
  } catch (e) {
    statusEl.textContent = '❌ ' + e.message;
    statusEl.style.color = '#b91c1c';
    sendBtn.disabled = false;
    sendBtn.textContent = '🚀 Send Email';
    return;
  }

  sendBtn.disabled = false;
  sendBtn.textContent = '🚀 Send Email';

  if (result.error) {
    statusEl.textContent = '❌ ' + result.error;
    statusEl.style.color = '#b91c1c';
  } else {
    statusEl.textContent = '✅ Email sent successfully!';
    statusEl.style.color = '#16a34a';
    sendBtn.textContent = '✅ Sent!';
    setTimeout(() => { sendBtn.textContent = '🚀 Send Email'; }, 4000);
    if (useTailored && tailoredText) saveTailoredHistory();
  }
});

// Copy cover letter
// ── Easy Apply ────────────────────────────────────────────────────────────────
// Show Easy Apply button when content script detects it on the page
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'EASY_APPLY_DETECTED') {
    const btn = document.getElementById('easyApplyBtn');
    btn.style.display = 'block';
    btn.textContent = msg.platform === 'linkedin'
      ? '⚡ LinkedIn Easy Apply'
      : '⚡ Indeed Easy Apply';
  }
});

// Also check on popup open (in case content script already sent the event)
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  if (!tab) return;
  chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const LINKEDIN = ['button[aria-label*="Easy Apply"]','.jobs-apply-button--top-card','.jobs-s-apply button'];
      const INDEED   = ['#indeedApplyButton','[data-testid="indeedApplyButton"]','.indeed-apply-button'];
      for (const s of LINKEDIN) if (document.querySelector(s)) return 'linkedin';
      for (const s of INDEED)   if (document.querySelector(s)) return 'indeed';
      return null;
    }
  }).then(([res]) => {
    if (res?.result) {
      const btn = document.getElementById('easyApplyBtn');
      btn.style.display = 'block';
      btn.textContent = res.result === 'linkedin' ? '⚡ LinkedIn Easy Apply' : '⚡ Indeed Easy Apply';
    }
  }).catch(() => {});
});

document.getElementById('easyApplyBtn').addEventListener('click', async () => {
  const btn = document.getElementById('easyApplyBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Starting...';
  setStatus('⚡ Auto-filling Easy Apply form...', 'loading');

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // Handle fill-step messages from content script
  const fillStepHandler = async (msg, _sender, sendResponse) => {
    if (msg.type !== 'EASY_APPLY_FILL_STEP') return;
    // Run fill on the current visible frame
    try {
      const [fieldsRes] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: collectFormFields
      });
      if (!fieldsRes.result?.length) { sendResponse({ filled: 0 }); return true; }
      try { await enrichFieldsWithAX(tab.id, fieldsRes.result); } catch (_) {}

      const PROFILE_KEYS = [
        'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
        'fullName','email','phone','linkedin','streetAddress','city','state',
        'zipCode','country','location','jobTitle','yearsExp','salary','workAuth',
        'legalFirstName','middleName','legalLastName','dateOfBirth',
        'isOver18','hasTransportation','willingBackgroundCheck','willingDrugTest',
        'resume','pdfBase64','references','certNames','baseResumeTex'
      ];
      const data = await chrome.storage.local.get(PROFILE_KEYS);
      const { savedTailorDesc: jd } = await chrome.storage.local.get('savedTailorDesc');
      const fills = await chrome.runtime.sendMessage({
        type: 'FILL_FORM', profile: data, fields: fieldsRes.result, jobDescription: jd || ''
      });
      if (fills.data) {
        const fillMap = {};
        fieldsRes.result.forEach(f => {
          const v = fills.data[String(f.idx)];
          if (v && v !== '__SKIP__') fillMap[String(f.idx)] = v;
        });
        await chrome.scripting.executeScript({
          target: { tabId: tab.id }, func: applyFills, args: [fillMap]
        });
      }
      sendResponse({ filled: Object.keys(fills.data || {}).length });
    } catch (e) { sendResponse({ error: e.message }); }
    return true;
  };
  chrome.runtime.onMessage.addListener(fillStepHandler);

  let result;
  try {
    result = await chrome.tabs.sendMessage(tab.id, { type: 'START_EASY_APPLY' });
  } catch (e) {
    setStatus('❌ Easy Apply failed: ' + e.message, 'error');
    btn.disabled = false; btn.textContent = '⚡ Easy Apply';
    chrome.runtime.onMessage.removeListener(fillStepHandler);
    return;
  }

  chrome.runtime.onMessage.removeListener(fillStepHandler);
  btn.disabled = false; btn.textContent = '⚡ Easy Apply';

  if (result?.error) { setStatus('❌ ' + result.error, 'error'); return; }

  if (result?.status === 'ready_to_submit') {
    // Show confirm bar — do NOT auto-submit
    setStatus('✅ All fields filled! Review the application, then confirm.', 'success');
    document.getElementById('easyApplyConfirm').style.display = 'block';
  }
});

document.getElementById('eaCancelBtn').addEventListener('click', () => {
  document.getElementById('easyApplyConfirm').style.display = 'none';
  setStatus('Easy Apply cancelled.', 'info');
});

document.getElementById('eaSubmitBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const confirmBar = document.getElementById('easyApplyConfirm');
  confirmBar.style.display = 'none';

  let result;
  try {
    result = await chrome.tabs.sendMessage(tab.id, { type: 'EASY_APPLY_SUBMIT' });
  } catch (e) {
    setStatus('❌ Submit failed: ' + e.message, 'error'); return;
  }

  if (result?.error) { setStatus('❌ ' + result.error, 'error'); return; }

  setStatus('🎉 Application submitted! Don\'t forget to log it.', 'success');
  // Show log bar
  const logBar = document.getElementById('logBar');
  logBar.style.display = 'flex';
  chrome.tabs.query({ active: true, currentWindow: true }, ([t]) => {
    logBar.dataset.tabTitle = t?.title || '';
    logBar.dataset.tabUrl   = t?.url   || '';
  });
});

// ── Cover letter file format generators ──────────────────────────────────────
function coverToRtf(text) {
  const esc = text
    .replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}')
    .replace(/[^\x00-\x7F]/g, c => `\\u${c.charCodeAt(0)}?`)
    .split('\n').join('\\par\n');
  return `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0\\froman\\fcharset0 Times New Roman;}}{\\colortbl;}\\f0\\fs24\\sa160\\sl288\\slmult1\n${esc}\\par}`;
}

function coverToPdf(text) {
  const W = 612, H = 792, M = 72, fs = 11, lh = fs * 1.45;
  const maxCh = Math.floor((W - 2 * M) / (fs * 0.54));
  const lines = [];
  for (const para of text.split('\n')) {
    if (!para.trim()) { lines.push(''); continue; }
    const words = para.split(' '); let cur = '';
    for (const w of words) {
      if ((cur ? cur + ' ' + w : w).length <= maxCh) { cur = cur ? cur + ' ' + w : w; }
      else { if (cur) lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
  }
  const lpp = Math.floor((H - 2 * M) / lh);
  const pages = [];
  for (let i = 0; i < lines.length; i += lpp) pages.push(lines.slice(i, i + lpp));
  if (!pages.length) pages.push([]);
  let n = 1;
  const catId = n++, pgId = n++, fId = n++;
  const pIds = pages.map(() => n++), sIds = pages.map(() => n++);
  let pdf = '%PDF-1.4\n'; const off = {};
  const obj = (id, b) => { off[id] = pdf.length; pdf += `${id} 0 obj\n${b}\nendobj\n`; };
  obj(catId, `<< /Type /Catalog /Pages ${pgId} 0 R >>`);
  obj(pgId,  `<< /Type /Pages /Kids [${pIds.map(i=>`${i} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  obj(fId,   `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`);
  pages.forEach((pl, pi) => {
    let s = `BT\n/F1 ${fs} Tf\n${lh} TL\n${M} ${H-M-fs} Td\n`;
    for (const ln of pl) { const e = ln.replace(/\\/g,'\\\\').replace(/\(/g,'\\(').replace(/\)/g,'\\)'); s += `(${e}) Tj T*\n`; }
    s += 'ET\n';
    obj(sIds[pi], `<< /Length ${s.length} >>\nstream\n${s}endstream`);
    obj(pIds[pi], `<< /Type /Page /Parent ${pgId} 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${sIds[pi]} 0 R /Resources << /Font << /F1 ${fId} 0 R >> >> >>`);
  });
  const xref = pdf.length, tot = n - 1;
  pdf += `xref\n0 ${tot+1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= tot; i++) pdf += (off[i]||0).toString().padStart(10,'0') + ' 00000 n \n';
  pdf += `trailer\n<< /Size ${tot+1} /Root ${catId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

// ── Formatted resume PDF generator ────────────────────────────────────────────
// Produces a professionally formatted PDF from the plain-text tailored resume:
// centered bold name, contact line, ruled section headers, hanging-indent bullets.
// Uses only PDF base-14 fonts (Helvetica / Helvetica-Bold) — no libraries needed.
function resumeToPdf(text) {
  const W = 612, H = 792, ML = 54, MR = 54, MT = 56, MB = 56;
  const contentW = W - ML - MR;

  const clean = text
    .replace(/\r/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[•●·]/g, '-')
    .replace(/ /g, ' ')
    .replace(/[^\x0A\x20-\x7E]/g, '');

  const chW  = (fs, bold) => fs * (bold ? 0.545 : 0.5);
  const est  = (s, fs, bold) => s.length * chW(fs, bold);
  const wrap = (s, fs, bold, width) => {
    const maxCh = Math.max(8, Math.floor(width / chW(fs, bold)));
    const out = [];
    let cur = '';
    for (const w of s.split(/\s+/)) {
      if (!w) continue;
      if ((cur ? cur + ' ' + w : w).length <= maxCh) cur = cur ? cur + ' ' + w : w;
      else { if (cur) out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return out.length ? out : [''];
  };

  // ── Parse plain text into typed rows ──
  const isSection = t => t.length >= 3 && t.length <= 30 && /^[A-Z][A-Z &\/]+$/.test(t);
  const hasDate   = t => /(19|20)\d{2}|present|current/i.test(t);

  const rows = []; // { text, fs, bold, x, center, bullet, rule, gapBefore, gapAfter }
  let nameDone = false, contactDone = false, lastType = 'start';

  for (const raw of clean.split('\n')) {
    const t = raw.trim();
    if (!t) { lastType = 'gap'; continue; }

    if (!nameDone) {
      for (const ln of wrap(t, 19, true, contentW))
        rows.push({ text: ln, fs: 19, bold: true, center: true, gapAfter: 3 });
      nameDone = true; lastType = 'name'; continue;
    }
    if (!contactDone && (t.includes('|') || t.includes('@'))) {
      for (const ln of wrap(t, 9, false, contentW))
        rows.push({ text: ln, fs: 9, bold: false, center: true, gapAfter: 2 });
      rows.push({ rule: true, gapBefore: 4, gapAfter: 8 });
      contactDone = true; lastType = 'contact'; continue;
    }
    contactDone = true;

    if (isSection(t)) {
      rows.push({ text: t, fs: 11.5, bold: true, gapBefore: 9, gapAfter: 1.5 });
      rows.push({ rule: true, gapAfter: 5 });
      lastType = 'section'; continue;
    }
    if (/^[-*]\s+/.test(t)) {
      const body = t.replace(/^[-*]\s+/, '');
      wrap(body, 10, false, contentW - 13).forEach((ln, i) =>
        rows.push({ text: ln, fs: 10, bold: false, x: 13, bullet: i === 0, gapAfter: 2 }));
      lastType = 'bullet'; continue;
    }
    // Role/degree line right after a section header or blank line → bold subheading
    if ((lastType === 'section' || lastType === 'gap') && (hasDate(t) || t.includes('|'))) {
      wrap(t, 10, true, contentW).forEach(ln =>
        rows.push({ text: ln, fs: 10, bold: true, gapBefore: 4, gapAfter: 2 }));
      lastType = 'subhead'; continue;
    }
    wrap(t, 10, false, contentW).forEach(ln =>
      rows.push({ text: ln, fs: 10, bold: false, gapAfter: 2 }));
    lastType = 'body';
  }

  // ── Paginate and emit content streams ──
  const esc = s => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const pageStreams = [];
  let ops = '', y = H - MT;
  const newPage = () => { pageStreams.push(ops); ops = ''; y = H - MT; };

  for (const r of rows) {
    if (r.gapBefore) y -= r.gapBefore;
    if (r.rule) {
      if (y < MB + 4) newPage();
      ops += `0.65 0.65 0.65 RG 0.7 w ${ML} ${y.toFixed(1)} m ${W - MR} ${y.toFixed(1)} l S\n`;
      y -= (r.gapAfter || 0);
      continue;
    }
    const rowH = r.fs * 1.18;
    if (y - rowH < MB) newPage();
    y -= rowH;
    const font = r.bold ? 'F2' : 'F1';
    let x = ML + (r.x || 0);
    if (r.center) x = Math.max(ML, ML + (contentW - est(r.text, r.fs, r.bold)) / 2);
    if (r.bullet) ops += `BT /F1 ${r.fs} Tf ${ML + 3} ${y.toFixed(1)} Td (\\225) Tj ET\n`;
    if (r.text) ops += `BT /${font} ${r.fs} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td (${esc(r.text)}) Tj ET\n`;
    y -= (r.gapAfter || 0);
  }
  pageStreams.push(ops);

  // ── Assemble the PDF ──
  let n = 1;
  const catId = n++, pgId = n++, f1Id = n++, f2Id = n++;
  const pIds = pageStreams.map(() => n++), sIds = pageStreams.map(() => n++);
  let pdf = '%PDF-1.4\n'; const off = {};
  const obj = (id, b) => { off[id] = pdf.length; pdf += `${id} 0 obj\n${b}\nendobj\n`; };
  obj(catId, `<< /Type /Catalog /Pages ${pgId} 0 R >>`);
  obj(pgId,  `<< /Type /Pages /Kids [${pIds.map(i => `${i} 0 R`).join(' ')}] /Count ${pageStreams.length} >>`);
  obj(f1Id,  `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`);
  obj(f2Id,  `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`);
  pageStreams.forEach((s, i) => {
    obj(sIds[i], `<< /Length ${s.length} >>\nstream\n${s}endstream`);
    obj(pIds[i], `<< /Type /Page /Parent ${pgId} 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${sIds[i]} 0 R /Resources << /Font << /F1 ${f1Id} 0 R /F2 ${f2Id} 0 R >> >> >>`);
  });
  const xref = pdf.length, tot = n - 1;
  pdf += `xref\n0 ${tot + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= tot; i++) pdf += (off[i] || 0).toString().padStart(10, '0') + ' 00000 n \n';
  pdf += `trailer\n<< /Size ${tot + 1} /Root ${catId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

// ── Shared file-inject helper ─────────────────────────────────────────────────
async function injectCoverFile(content, filename, mimeType, btnEl) {
  const orig = btnEl.textContent; btnEl.disabled = true;
  const b64 = btoa(unescape(encodeURIComponent(content)));
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: (b64, filename, mimeType) => {
      const byteStr = atob(b64), bytes = new Uint8Array(byteStr.length);
      for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
      const file = new File([new Blob([bytes], { type: mimeType })], filename, { type: mimeType });
      const kw = ['cover','letter','motivation','statement','message'];
      const all = (()=>{const o=[];const v=n=>{try{n.querySelectorAll('input[type="file"]').forEach(e=>o.push(e))}catch(_){}try{n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)v(e.shadowRoot)})}catch(_){}};v(document);return o;})();
      const target = all.find(el => { const h=(el.name+el.id+(el.getAttribute('aria-label')||'')).toLowerCase(); return kw.some(k=>h.includes(k)); }) ||
        all.find(el => { const h=(el.name+el.id+(el.getAttribute('aria-label')||'')).toLowerCase(); return !['resume','cv','curriculum'].some(k=>h.includes(k)); }) ||
        all[1] || all[0];
      if (!target) return false;
      try { const dt=new DataTransfer(); dt.items.add(file); target.files=dt.files; target.dispatchEvent(new Event('change',{bubbles:true})); target.style.outline='2px solid #16a34a'; return true; }
      catch (_) { return false; }
    }, args: [b64, filename, mimeType]
  }).catch(() => [{ result: false }]);
  const ok = results.some(r => r.result === true);
  btnEl.textContent = ok ? '✅ Done!' : '⚠️ No file input';
  btnEl.disabled = false;
  setTimeout(() => { btnEl.textContent = orig; }, 2500);
}

// Fill cover letter into any cover letter field on the page
// Clear all filled fields (all frames)
document.getElementById('clearBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: () => {
      document.querySelectorAll('[data-ai-filled]').forEach(el => {
        el.value = '';
        el.style.backgroundColor = '';
        delete el.dataset.aiFilled;
      });
    }
  });
  setStatus('Fields cleared.', 'info');
});

// ── Smart Apply ───────────────────────────────────────────────────────────────
// Persist toggle
chrome.storage.local.get('smartApplyEnabled', (d) => {
  if (d.smartApplyEnabled === false) document.getElementById('smartApplyToggle').checked = false;
});
document.getElementById('smartApplyToggle').addEventListener('change', (e) => {
  jafSave({ smartApplyEnabled: e.target.checked });
});
chrome.storage.local.get(['smartResumeEnabled', 'smartCLEnabled'], (d) => {
  if (d.smartResumeEnabled === false) document.getElementById('smartResumeChk').checked = false;
  if (d.smartCLEnabled === false) document.getElementById('smartCLChk').checked = false;
});
document.getElementById('smartResumeChk').addEventListener('change', (e) => jafSave({ smartResumeEnabled: e.target.checked }));
document.getElementById('smartCLChk').addEventListener('change', (e) => jafSave({ smartCLEnabled: e.target.checked }));

// Wrap a plain-text cover letter in a clean LaTeX letter so it compiles in the
// same typography family as the LaTeX resume
function clToLatex(text, profile) {
  // Shared with the resume path via latex-guard.js, which additionally maps
  // Unicode the model emits constantly. Smart quotes and em dashes compile
  // fine, but characters like the greater-or-equal sign abort the compile with
  // "Unicode character not set up for use with LaTeX", so they are mapped to
  // real commands here rather than handed to pdflatex.
  const esc = s => (globalThis.JafLatex
    ? JafLatex.escapeText(s)
    : String(s == null ? '' : s)
        .replace(/\\/g, '\\textbackslash{}')
        .replace(/([&%$#_{}])/g, '\\$1')
        .replace(/~/g, '\\textasciitilde{}')
        .replace(/\^/g, '\\textasciicircum{}'));
  const contact = [profile.location, profile.phone, profile.email].filter(Boolean).join(' | ');
  const header = profile.fullName
    ? `{\\Large \\textbf{${esc(profile.fullName)}}}\\\\[2pt]\n${esc(contact)}\\\\[16pt]\n\n`
    : '';
  const body = text.split(/\n{2,}/).map(p => esc(p.trim()).replace(/\n/g, '\\\\ ')).join('\n\n');
  return `\\documentclass[11pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage[T1]{fontenc}
\\usepackage{parskip}
\\pagestyle{empty}
\\begin{document}
${header}${body}
\\end{document}`;
}

// Injected: place a compiled cover-letter PDF into a cover-letter file input
function injectCoverPdfIntoFileInput(b64, filename) {
  const byteStr = atob(b64);
  const bytes = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
  const file = new File([new Blob([bytes], { type: 'application/pdf' })], filename, { type: 'application/pdf' });
  const kw = ['cover', 'letter', 'motivation', 'statement'];
  const resumeKw = ['resume', 'cv', 'curriculum'];
  const all = (()=>{const o=[];const v=n=>{try{n.querySelectorAll('input[type="file"]').forEach(e=>o.push(e))}catch(_){}try{n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)v(e.shadowRoot)})}catch(_){}};v(document);return o;})();
  const hint = el => (el.name + ' ' + el.id + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase();
  let target = all.find(el => kw.some(k => hint(el).includes(k)));
  if (!target && all.length > 1) {
    // Fallback: a non-resume file input that doesn't already hold a file
    target = all.find(el => !resumeKw.some(k => hint(el).includes(k)) && !(el.files && el.files.length));
  }
  if (!target) return false;
  try {
    const dt = new DataTransfer();
    dt.items.add(file);
    target.files = dt.files;
    target.dispatchEvent(new Event('change', { bubbles: true }));
    target.style.outline = '2px solid #16a34a';
    return true;
  } catch (_) { return false; }
}

// Build the cover-letter PDF — always LaTeX-compiled (matching the resume).
// Returns null if the compile fails; callers must surface the error.
async function clPdfBase64(text) {
  const prof = await chrome.storage.local.get(['fullName', 'location', 'phone', 'email']);
  const comp = await chrome.runtime.sendMessage({ type: 'COMPILE_LATEX', source: clToLatex(text, prof) }).catch(() => null);
  return (comp && !comp.error && comp.pdfBase64) ? comp.pdfBase64 : null;
}

// ── SOQ (Statement of Qualifications) — government-job narrative response ────
document.getElementById('soqToggleBtn').addEventListener('click', () => {
  const section = document.getElementById('soqSection');
  section.classList.toggle('open');
  document.getElementById('soqToggleBtn').textContent =
    section.classList.contains('open') ? '✖ Close' : '🏛️ SOQ';
  ['emailSection', 'analyzeSection', 'tailorSection', 'certsSection'].forEach(id =>
    document.getElementById(id).classList.remove('open'));
  document.getElementById('emailToggleBtn').textContent   = '📧 Email';
  document.getElementById('analyzeToggleBtn').textContent = '🎯 Job Fit';
  document.getElementById('tailorToggleBtn').textContent  = '✨ Tailor Resume';
  document.getElementById('certsToggleBtn').textContent   = '📜 Certs';
});

// Close the SOQ section when any other toggle is clicked (added as a second
// listener so the existing handlers stay untouched).
['emailToggleBtn','analyzeToggleBtn','tailorToggleBtn','certsToggleBtn'].forEach(id => {
  const b = document.getElementById(id);
  if (b) b.addEventListener('click', () => {
    const s = document.getElementById('soqSection');
    if (s && s.classList.contains('open')) { s.classList.remove('open'); document.getElementById('soqToggleBtn').textContent = '🏛️ SOQ'; }
  });
});

function updateSoqWordCount() {
  const text = document.getElementById('soqPreview').value.trim();
  const n = text ? text.split(/\s+/).length : 0;
  const el = document.getElementById('soqWordCount');
  el.textContent = `≈${n} words (target ≤550)`;
  el.style.color = n > 550 ? '#b91c1c' : 'var(--ink-secondary)';
}

function updateSoqEmailHint(text) {
  const hint = document.getElementById('popupSoqLabel');
  if (hint) hint.textContent = (text || '').trim() ? '(ready ✓)' : '(none yet)';
}

document.getElementById('soqPromptInput').addEventListener('input', (e) => {
  jafSave({ savedSoqPrompt: e.target.value });
});

document.getElementById('soqPreview').addEventListener('input', (e) => {
  chrome.storage.local.set({ lastSOQ: e.target.value });
  updateSoqWordCount();
  updateSoqEmailHint(e.target.value);
});

chrome.storage.local.get(['savedSoqPrompt', 'lastSOQ'], (d) => {
  if (d.savedSoqPrompt) document.getElementById('soqPromptInput').value = d.savedSoqPrompt;
  if (d.lastSOQ) {
    document.getElementById('soqPreview').value = d.lastSOQ;
    document.getElementById('soqPanel').style.display = 'block';
  }
  updateSoqWordCount();
  updateSoqEmailHint(d.lastSOQ);
});

document.getElementById('genSoqBtn').addEventListener('click', async () => {
  const promptEl  = document.getElementById('soqPromptInput');
  const soqPrompt = promptEl.value.trim();
  const statusEl  = document.getElementById('soqStatus');
  const panel     = document.getElementById('soqPanel');
  const preview   = document.getElementById('soqPreview');
  const btn       = document.getElementById('genSoqBtn');

  if (!soqPrompt) {
    statusEl.textContent = '❌ Paste the SOQ prompt(s)/criteria from the posting first.';
    statusEl.style.color = '#b91c1c';
    return;
  }

  const PROFILE_KEYS = [
    'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
    'fullName','email','phone','location','jobTitle',
    'resume','instructions','pdfBase64','references','baseResumeTex'
  ];
  const data = await chrome.storage.local.get(PROFILE_KEYS);
  const provider = data.aiProvider || 'gemini';

  if (provider === 'gemini' && !data.geminiKey) { statusEl.textContent = '❌ No Gemini API key. Click ⚙️ Settings.'; statusEl.style.color = '#b91c1c'; return; }
  if (provider === 'claude' && !data.apiKey)    { statusEl.textContent = '❌ No Claude API key. Click ⚙️ Settings.'; statusEl.style.color = '#b91c1c'; return; }
  if (provider === 'groq'   && !data.groqKey)   { statusEl.textContent = '❌ No Groq API key. Click ⚙️ Settings.'; statusEl.style.color = '#b91c1c'; return; }
  if (!data.resume && !data.pdfBase64 && !data.baseResumeTex) { statusEl.textContent = '❌ No resume found. Click ⚙️ Settings.'; statusEl.style.color = '#b91c1c'; return; }

  const { savedTailorDesc } = await chrome.storage.local.get('savedTailorDesc');
  const jobDescription = savedTailorDesc || '';

  btn.disabled = true;
  btn.textContent = '⏳ Writing SOQ...';
  statusEl.textContent = '⏳ Working...';
  statusEl.style.color = 'var(--ink-secondary)';

  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: 'GENERATE_SOQ', profile: data, jobDescription, soqPrompt });
  } catch (e) {
    result = { error: e.message };
  }

  btn.disabled = false;
  btn.textContent = '✨ Generate SOQ';

  if (result.error) {
    statusEl.textContent = '❌ ' + result.error;
    statusEl.style.color = '#b91c1c';
    return;
  }

  preview.value = result.text || '';
  panel.style.display = 'block';
  chrome.storage.local.set({ lastSOQ: result.text || '' });
  updateSoqWordCount();
  updateSoqEmailHint(result.text);
  statusEl.textContent = '✅ Ready — edit if needed';
  statusEl.style.color = '#16a34a';
});

document.getElementById('soqCopyBtn').addEventListener('click', () => {
  const text = document.getElementById('soqPreview').value;
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById('soqCopyBtn');
    btn.textContent = '✅ Copied!';
    setTimeout(() => { btn.textContent = '📋 Copy'; }, 2000);
  });
});

document.getElementById('soqPdfBtn').addEventListener('click', async () => {
  const text = document.getElementById('soqPreview').value.trim();
  const btn  = document.getElementById('soqPdfBtn');
  if (!text) return;
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Compiling...';
  const b64 = await soqPdfBase64(text);
  if (!b64) { btn.disabled = false; btn.textContent = '❌ compile failed — try again'; setTimeout(() => { btn.textContent = orig; }, 2500); return; }
  downloadBase64(b64, await candidateFileName('SOQ.pdf'), 'application/pdf');
  btn.disabled = false;
  btn.textContent = '✅ Downloaded!';
  setTimeout(() => { btn.textContent = orig; }, 2000);
});

document.getElementById('soqUploadBtn').addEventListener('click', async () => {
  const text = document.getElementById('soqPreview').value.trim();
  const btn  = document.getElementById('soqUploadBtn');
  if (!text) return;
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Compiling...';
  const b64 = await soqPdfBase64(text);
  if (!b64) { btn.disabled = false; btn.textContent = '❌ compile failed — try again'; setTimeout(() => { btn.textContent = orig; }, 2500); return; }
  btn.textContent = '⏳ Uploading...';
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let ok = false;
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: injectSoqPdfIntoFileInput, args: [b64, await candidateFileName('SOQ.pdf')] });
    ok = results.some(r => r.result === true);
  } catch (_) {}
  btn.disabled = false;
  btn.textContent = ok ? '✅ Uploaded!' : '⚠️ No SOQ field found';
  setTimeout(() => { btn.textContent = orig; }, 2500);
});

async function soqPdfBase64(text) {
  const prof = await chrome.storage.local.get(['fullName', 'lastTailorScores']);
  const jobTitle = (prof.lastTailorScores && prof.lastTailorScores.jobTitle) || '';
  const comp = await chrome.runtime.sendMessage({ type: 'COMPILE_LATEX', source: soqToLatex(text, prof.fullName, jobTitle) }).catch(() => null);
  return (comp && !comp.error && comp.pdfBase64) ? comp.pdfBase64 : null;
}

// SOQ LaTeX + injector (popup copies — keep in sync with bg-lib.js)
function soqToLatex(text, fullName, jobTitle) {
  // Shared with the resume path via latex-guard.js, which additionally maps
  // Unicode the model emits constantly. Smart quotes and em dashes compile
  // fine, but characters like the greater-or-equal sign abort the compile with
  // "Unicode character not set up for use with LaTeX", so they are mapped to
  // real commands here rather than handed to pdflatex.
  const esc = s => (globalThis.JafLatex
    ? JafLatex.escapeText(s)
    : String(s == null ? '' : s)
        .replace(/\\/g, '\\textbackslash{}')
        .replace(/([&%$#_{}])/g, '\\$1')
        .replace(/~/g, '\\textasciitilde{}')
        .replace(/\^/g, '\\textasciicircum{}'));
  const nameLine  = fullName ? `{\\Large \\textbf{${esc(fullName)}}}\\\\[2pt]\n` : '';
  const titleLine = `{\\large Statement of Qualifications}` + (jobTitle ? `\\\\[2pt]\n${esc(jobTitle)}` : '');
  const header = `\\begin{center}\n${nameLine}${titleLine}\\\\[16pt]\n\\end{center}\n\n`;
  const body = text.split(/\n{2,}/).map(pp => esc(pp.trim()).replace(/\n/g, '\\\\ ')).join('\n\n');
  return `\\documentclass[12pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage[T1]{fontenc}
\\usepackage{parskip}
\\pagestyle{empty}
\\pagenumbering{gobble}
\\begin{document}
${header}${body}
\\end{document}`;
}

function injectSoqPdfIntoFileInput(b64, filename) {
  const byteStr = atob(b64);
  const bytes = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
  const file = new File([new Blob([bytes], { type: 'application/pdf' })], filename, { type: 'application/pdf' });
  const kwRe = /soq|statement.{0,20}qualif|qualif|supplemental|additional.{0,15}(doc|attach)/i;
  const resumeKw = ['resume', 'cv', 'curriculum', 'cover', 'letter', 'motivation'];
  const all = (()=>{const o=[];const v=n=>{try{n.querySelectorAll('input[type="file"]').forEach(e=>o.push(e))}catch(_){}try{n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)v(e.shadowRoot)})}catch(_){}};v(document);return o;})();
  const labelText = el => {
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return l.innerText || ''; }
    const cl = el.closest('label');
    return cl ? (cl.innerText || '') : '';
  };
  const hint = el => (el.name + ' ' + el.id + ' ' + (el.getAttribute('aria-label') || '') + ' ' + labelText(el)).toLowerCase();
  let target = all.find(el => kwRe.test(hint(el)));
  if (!target && all.length > 1) {
    target = all.find(el => !resumeKw.some(k => hint(el).includes(k)) && !(el.files && el.files.length));
  }
  if (!target) return false;
  try {
    const dt = new DataTransfer();
    dt.items.add(file);
    target.files = dt.files;
    target.dispatchEvent(new Event('change', { bubbles: true }));
    target.style.outline = '2px solid #16a34a';
    return true;
  } catch (_) { return false; }
}

// ── Main fill action ──────────────────────────────────────────────────────────
fillBtn.addEventListener('click', async () => {
  const PROFILE_KEYS = [
    'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
    // Basic
    'fullName','email','phone','linkedin',
    'streetAddress','city','state','zipCode','country','location','county',
    'jobTitle','yearsExp','salary','workAuth','portfolio','resume','instructions',
    'certNames','baseResumeTex',
    // Legal name & ID
    'legalFirstName','middleName','legalLastName','suffix',
    'dateOfBirth','ssn',
    'secondaryPhone','secondaryPhoneType',
    'driversLicenseNumber','driversLicenseExpiry',
    'referralSource','referralName','availableStartDate',
    // Education
    'institutionType','institutionName','institutionCity','institutionState',
    'degree','graduationYear','major','minor','gpa','graduated',
    // Eligibility
    'isOver18','hasTransportation','hasDriversLicense',
    'willingOvertime','willingWeekends','willingRelocate','willingTravel',
    'canLift','willingBackgroundCheck','willingDrugTest',
    'schedulePreference','felonyRecord','felonyDetails','smsConsent','languages',
    // Voluntary
    'gender','ethnicity','race','veteranStatus','disabilityStatus',
    'snapBenefits','tanfBenefits','ssiBenefits','unemployed27weeks','vocationalRehab',
    // PDF
    'pdfBase64','pdfName','references'
  ];

  const data = await chrome.storage.local.get(PROFILE_KEYS);
  const provider = data.aiProvider || 'gemini';

  if (provider === 'groq'   && !data.groqKey)   { setStatus('❌ No Groq API key set. Click ⚙️ Settings.', 'error'); return; }
  if (provider === 'gemini' && !data.geminiKey) { setStatus('❌ No Gemini API key set. Click ⚙️ Settings.', 'error'); return; }
  if (provider === 'claude' && !data.apiKey)    { setStatus('❌ No Claude API key set. Click ⚙️ Settings.', 'error'); return; }
  if (!data.resume && !data.pdfBase64 && !data.baseResumeTex) {
    setStatus('❌ No resume found. Click ⚙️ Settings.', 'error'); return;
  }

  // ── Smart Apply: tailor resume + CL in parallel with the form fill ─────────
  const { savedTailorDesc } = await chrome.storage.local.get('savedTailorDesc');
  const smartToggleOn = document.getElementById('smartApplyToggle').checked;
  const smartApply = smartToggleOn && (savedTailorDesc || '').trim().length > 50;

  fillBtn.disabled = true;
  fillBtn.innerHTML = '<div class="spinner"></div> Scanning page...';
  setStatus(smartToggleOn && !smartApply
    ? 'ℹ️ Smart Apply skipped — no job description grabbed (✨ Tailor Resume → 📋 Grab from Page). Filling form only...'
    : '🔍 Reading form fields...', smartToggleOn && !smartApply ? 'info' : 'loading');
  setProgress(15);
  countBadge.textContent = '';

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // Smart Apply runs ENTIRELY in the background worker so it survives the
  // popup closing — kick it off now, in parallel with the form fill
  if (smartApply) {
    chrome.storage.local.remove('smartApplyStatus');
    chrome.runtime.sendMessage({
      type: 'SMART_APPLY',
      tabId: tab.id,
      jobDescription: savedTailorDesc.trim(),
      includeResume: document.getElementById('smartResumeChk').checked,
      includeCoverLetter: document.getElementById('smartCLChk').checked,
      profile: data
    }).catch(() => {});
  }

  // ── Collect fields from ALL frames (handles iframes like iCIMS, Workday) ──
  // Enumerate EVERY frame (iCIMS/Workday embed the form in nested, sometimes
  // late-loading iframes) and inject per-frame — reaches srcdoc/about:blank
  // frames that allFrames can miss. Falls back to allFrames if webNavigation
  // isn't available.
  const collectEveryFrame = async () => {
    const ff = [];
    let frames = null;
    try { frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id }); } catch (_) {}
    if (frames && frames.length) {
      await Promise.all(frames.map(async (fr) => {
        try {
          const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [fr.frameId] }, func: collectFormFields });
          if (res && res.result && res.result.length) for (const field of res.result) ff.push({ ...field, frameId: fr.frameId });
        } catch (_) {}
      }));
      return { fields: ff, frames: frames.length };
    }
    try {
      const res = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: collectFormFields });
      let fc = 0;
      for (const fr of res) { fc++; if (fr.result && fr.result.length) for (const field of fr.result) ff.push({ ...field, frameId: fr.frameId }); }
      return { fields: ff, frames: fc };
    } catch (e) { return { fields: [], frames: 0 }; }
  };

  // Retry for a couple of seconds while the form finishes rendering.
  let formFields = [], framesScanned = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await collectEveryFrame();
    formFields = r.fields; framesScanned = r.frames;
    if (formFields.length) break;
    if (attempt < 3) {
      setStatus(`🔍 Waiting for the form to load… (${framesScanned} frame${framesScanned !== 1 ? 's' : ''} scanned)`, 'loading');
      await new Promise((res) => setTimeout(res, 800));
    }
  }

  if (formFields.length === 0) {
    setStatus(`⚠️ No fillable fields found after scanning ${framesScanned} frame${framesScanned !== 1 ? 's' : ''}. Make sure you're on the actual application form (not the listing) and the fields are visible, then try again.`, 'info');
    resetBtn(); return;
  }

  // ── Accessibility-tree enrichment (best-effort: adds axLabel/axRole) ──
  let axInfo = { enriched: 0 };
  try { axInfo = await enrichFieldsWithAX(tab.id, formFields); } catch (_) {}

  // ── Step 1: Auto-fill eligibility questions (no AI needed) ───────────────
  // Split fields into eligibility (deterministic yes/no) and AI fields
  const ELIGIBILITY_KEYWORDS = [
    '18', 'age', 'legal age', 'of age',
    'transport', 'commut', 'reliable transportation',
    'background check', 'background screen', 'drug screen', 'drug test',
    'work authoriz', 'right to work', 'authorized to work', 'legally authorized',
    'u.s. citizen', 'work in the us', 'work in the united states',
    'citizen', 'permanent resident',
    'willing to relocat', 'willing to travel',
    'lift', 'physical', 'stand for',
    'equal opportunity', 'handbook', 'policy', 'policies',
    'overtime', 'weekends', 'flexible hours', 'shift',
    'social security', 'valid driver', 'driver\'s license'
  ];

  // Consent/acknowledgment checkboxes — check them client-side, no AI needed
  const CONSENT_KEYWORDS = [
    'acknowledge', 'agree', 'certify', 'consent', 'disclosure',
    'terms', 'authorize', 'i have read', 'confirm'
  ];

  const eligibilityFields = []; // handled client-side
  const aiFields = [];           // sent to AI

  for (const field of formFields) {
    const labelLow = (field.label || '').toLowerCase();
    const isEligibility = field.type === 'radio' &&
      field.options?.some(o => /^yes$/i.test(o.trim())) &&
      ELIGIBILITY_KEYWORDS.some(kw => labelLow.includes(kw));
    const isConsentCheckbox = field.type === 'checkbox' &&
      CONSENT_KEYWORDS.some(kw => labelLow.includes(kw));
    if (isEligibility || isConsentCheckbox) {
      eligibilityFields.push(field);
    } else {
      aiFields.push(field);
    }
  }

  // Apply eligibility answers directly (pick the "Yes" option / check the box)
  let autoFilled = 0;
  if (eligibilityFields.length > 0) {
    // Group by frameId
    const eligFrameMap = {};
    for (const field of eligibilityFields) {
      if (!eligFrameMap[field.frameId]) eligFrameMap[field.frameId] = {};
      const value = field.type === 'checkbox'
        ? 'true'
        : (field.options.find(o => /^yes$/i.test(o.trim())) || 'Yes');
      eligFrameMap[field.frameId][String(field.idx)] = value;
    }
    for (const [frameId, fillMap] of Object.entries(eligFrameMap)) {
      try {
        const [res] = await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [parseInt(frameId)] },
          func: applyFills,
          args: [fillMap]
        });
        autoFilled += res.result || 0;
      } catch (_) {}
    }
  }

  // ── Step 2: Send remaining fields to AI ──────────────────────────────────
  fillBtn.innerHTML = '<div class="spinner"></div> Asking AI...';
  setStatus(`🤖 Found ${formFields.length} fields (${autoFilled} auto-answered${axInfo.enriched ? ', ' + axInfo.enriched + ' AX-labeled' : ''}) — asking AI...`, 'loading');
  setProgress(50);

  // SSN never goes to an AI provider: fill it here from the saved SSN, or
  // leave it for you (listed under "Still needs you"). profile-builder.js.
  const ssnFields = aiFields.filter(f => isSsnField(f));
  const ssnFills = ssnLocalFills(ssnFields, data.ssn);
  const ssnLeft = ssnFields.filter(f => !(String(f.idx) in ssnFills)).map(f => f.label || 'Social Security number');

  // Strip frameId before sending to AI (not needed in prompt)
  const fieldsForAI = aiFields.filter(f => !ssnFields.includes(f)).map(({ frameId, ...f }) => f);

  let fills = { data: {} };
  if (fieldsForAI.length > 0) {
    try {
      fills = await chrome.runtime.sendMessage({
        type: 'FILL_FORM',
        profile: data,
        fields: fieldsForAI,
        jobDescription: savedTailorDesc || ''
      });
    } catch (e) {
      setStatus('❌ Error calling AI: ' + e.message, 'error');
      resetBtn(); return;
    }

    if (fills.error) {
      setStatus('❌ ' + fills.error, 'error');
      resetBtn(); return;
    }
  }

  fills.data = Object.assign({}, fills.data, ssnFills);

  setProgress(85);
  fillBtn.innerHTML = '<div class="spinner"></div> Filling fields...';
  setStatus('⚡ Filling fields...', 'loading');

  // ── Apply AI fills frame by frame ─────────────────────────────────────────
  // Group fill indices by frameId
  const frameMap = {}; // frameId -> { localIdx -> value }
  aiFields.forEach((field) => {
    const val = fills.data[String(field.idx)];
    if (!val || val === '__SKIP__') return;
    if (!frameMap[field.frameId]) frameMap[field.frameId] = {};
    frameMap[field.frameId][String(field.idx)] = val;
  });

  let totalFilled = autoFilled;
  for (const [frameId, fillMap] of Object.entries(frameMap)) {
    try {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [parseInt(frameId)] },
        func: applyFills,
        args: [fillMap]
      });
      totalFilled += res.result || 0;
    } catch (_) { /* frame may have navigated away */ }
  }

  // ── Inject stored PDF into file upload inputs ─────────────────────────────
  // (skipped in Smart Apply — the tailored compiled resume is uploaded instead)
  // The base PDF is compiled from the saved .tex (cached); an uploaded PDF is
  // only the fallback.
  let pdfFilled = false;
  if ((data.baseResumeTex || data.pdfBase64) && !smartApply && document.getElementById('smartResumeChk').checked) {
    try {
      const base = await chrome.runtime.sendMessage({ type: 'BASE_RESUME_PDF' });
      if (base && base.pdfBase64) {
        const pdfResults = await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          func: injectPdfIntoFileInput,
          args: [base.pdfBase64, base.pdfName]
        });
        pdfFilled = pdfResults.some(r => r.result === true);
      } else if (base && base.error) {
        console.warn('[JAF] Base resume PDF unavailable: ' + base.error);
      }
    } catch (_) {}
  }

  // ── Post-fill check: which required fields are still empty? ───────────────
  let unfilled = [];
  try {
    const reportResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: reportEmptyRequired
    });
    unfilled = [...new Set(reportResults.flatMap(r => r.result || []))];
  } catch (_) {}
  unfilled = [...new Set([...ssnLeft, ...unfilled])];

  setProgress(100);
  const pdfNote = pdfFilled ? ' + resume PDF uploaded' : '';
  const warnNote = (fills && fills.warning) ? ` ⚠️ ${fills.warning}` : '';
  countBadge.textContent = `${totalFilled} field${totalFilled !== 1 ? 's' : ''} filled${pdfNote}`;
  if (unfilled.length) {
    const shown = unfilled.slice(0, 6).join(' · ');
    const more = unfilled.length > 6 ? ` (+${unfilled.length - 6} more)` : '';
    setStatus(`✅ ${totalFilled} filled${pdfNote}. ⚠️ Still needs you: ${shown}${more}${warnNote}`, 'info');
  } else {
    setStatus(`✅ Done! ${totalFilled} field${totalFilled !== 1 ? 's' : ''} filled${pdfNote}. Review before submitting.${warnNote}`, warnNote ? 'info' : 'success');
  }

  // ── Smart Apply: background worker handles tailor/compile/upload; show progress ──
  if (smartApply) {
    setStatus('🧵 Smart Apply: tailoring documents in background — uploads land on the page automatically. You can close this popup.', 'loading');
    const renderSA = (s) => {
      if (!s) return;
      if (s.state === 'done') {
        const notes = [
          s.resumeOff ? '📄 resume off' : (s.resumeUploaded ? '📄 resume uploaded' : '📄 resume NOT uploaded'),
          s.clOff ? '✍️ cover letter off' : (s.clSkipped ? '✍️ no cover-letter field (skipped)' : (s.clUploaded ? '✍️ cover letter uploaded' : '✍️ cover letter NOT uploaded'))
        ];
        const errNote = s.errors && s.errors.length ? ` (${s.errors.join('; ')})` : '';
        const warn = unfilled.length ? ` ⚠️ Still needs you: ${unfilled.slice(0, 4).join(' · ')}` : '';
        setStatus(`🚀 Smart Apply done: ${totalFilled} filled · ${notes.join(' · ')}${errNote}.${warn}`,
          (s.errors && s.errors.length) || !s.resumeUploaded ? 'info' : 'success');
      } else if (s.state === 'error') {
        setStatus('❌ Smart Apply failed: ' + s.error, 'error');
      } else if (s.state === 'compiling') {
        setStatus('🧵 Compiling PDFs (same engine as Overleaf)...', 'loading');
      } else if (s.state === 'uploading') {
        setStatus('⬆️ Uploading tailored resume + cover letter to the page...', 'loading');
      }
    };
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.smartApplyStatus) renderSA(changes.smartApplyStatus.newValue);
    });
    chrome.storage.local.get('smartApplyStatus', (d) => renderSA(d.smartApplyStatus));
  }

  resetBtn();
  setTimeout(() => progressBar.classList.remove('active'), 1500);

  // Show quick-log bar so user can log this application to the tracker
  if (totalFilled > 0) {
    const logBar = document.getElementById('logBar');
    logBar.style.display = 'flex';
    // Grab page title/url for pre-filling
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      logBar.dataset.tabTitle = tab?.title || '';
      logBar.dataset.tabUrl   = tab?.url   || '';
    });
  }
});

// ── Quick-log to tracker ──────────────────────────────────────────────────────
// Same capture path as Save Job, but the entry lands as Applied. If the job was
// saved earlier, this promotes that row rather than adding a second one.
document.getElementById('logNowBtn').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const logBar = document.getElementById('logBar');
  button.disabled = true;
  button.textContent = 'Logging…';

  let result;
  try {
    result = await jafCaptureAndStore('Applied');
  } catch (e) {
    result = { error: e.message || 'Log failed.' };
  }

  button.disabled = false;
  button.textContent = 'Log It';

  if (result.error) {
    setStatus('⚠️ ' + result.error + ' Add it manually in the tracker.', 'info');
    chrome.tabs.create({ url: chrome.runtime.getURL('tracker.html') });
    logBar.style.display = 'none';
    return;
  }

  chrome.tabs.create({
    url: chrome.runtime.getURL(`tracker.html?highlight=${encodeURIComponent(result.entry.id)}`)
  });
  logBar.style.display = 'none';
});

// ── Injected into each frame: collect fields ──────────────────────────────────
// ── Accessibility-tree enrichment (Chrome DevTools Protocol) ─────────────────
// Attaches the accessible NAME/role/required that a screen reader computes for
// each control — the cleanest, most authoritative description of what a field
// asks. Best-effort: silently skips if DevTools is open or debugger is denied.
async function enrichFieldsWithAX(tabId, fields) {
  let attached = false, enriched = 0;
  try {
    const gate = await chrome.storage.local.get('axTreeEnabled');
    if (gate.axTreeEnabled === false) { return { enriched: 0, skipped: true }; }
    await chrome.debugger.attach({ tabId }, '1.3');
    attached = true;
    try { await chrome.debugger.sendCommand({ tabId }, 'DOM.enable'); } catch (_) {}
    try { await chrome.debugger.sendCommand({ tabId }, 'Accessibility.enable'); } catch (_) {}
    const dom = await chrome.debugger.sendCommand({ tabId }, 'DOM.getDocument', { depth: -1, pierce: true });
    const ax  = await chrome.debugger.sendCommand({ tabId }, 'Accessibility.getFullAXTree');
    // Walk the DOM to map backendNodeId -> our data-jaf-uid marker.
    const uidByBackend = {};
    (function walk(n) {
      if (!n) return;
      const a = n.attributes;
      if (a) for (let i = 0; i < a.length; i += 2) if (a[i] === 'data-jaf-uid') uidByBackend[n.backendNodeId] = a[i + 1];
      if (n.children) n.children.forEach(walk);
      if (n.contentDocument) walk(n.contentDocument);
      if (n.shadowRoots) n.shadowRoots.forEach(walk);
    })(dom.root);
    const byUid = {};
    for (const f of fields) if (f.uid) byUid[f.uid] = f;
    for (const node of (ax.nodes || [])) {
      const bid = node.backendDOMNodeId;
      if (bid == null) continue;
      const uid = uidByBackend[bid];
      if (!uid) continue;
      const f = byUid[uid];
      if (!f) continue;
      const name = node.name && node.name.value;
      const desc = node.description && node.description.value;
      const role = node.role && node.role.value;
      if (name && String(name).trim()) { f.axLabel = String(name).trim(); enriched++; }
      if (desc && String(desc).trim()) f.axDescription = String(desc).trim();
      if (role) f.axRole = role;
      for (const pr of (node.properties || [])) {
        if (pr.name === 'required' && pr.value && pr.value.value) f.axRequired = true;
        if (pr.name === 'invalid'  && pr.value && pr.value.value && pr.value.value !== 'false') f.axInvalid = true;
      }
    }
  } catch (e) {
    console.warn('[AX] enrichment skipped:', e && e.message);
  } finally {
    if (attached) { try { await chrome.debugger.detach({ tabId }); } catch (_) {} }
    for (const f of fields) delete f.uid; // never ship the marker to the AI
  }
  return { enriched };
}

function collectFormFields() {
  const fields = [];
  const seen   = new Set();

  // ── Helper: get best label for an element ──
  function getLabel(el, idx) {
    let label = '';
    // Search within the element's OWN root (shadow root or document) for label[for]
    const root = (el.getRootNode && el.getRootNode()) || document;
    if (el.id) {
      const lbl = (root.querySelector ? root.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null)
               || document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) label = lbl.innerText.trim();
    }
    if (!label) label = el.getAttribute('aria-label') || '';
    if (!label && el.getAttribute('aria-labelledby')) {
      const lid = el.getAttribute('aria-labelledby');
      const lbl = (root.getElementById && root.getElementById(lid)) || document.getElementById(lid);
      if (lbl) label = lbl.innerText?.trim() || '';
    }
    if (!label) label = el.getAttribute('placeholder') || '';
    if (!label) label = el.name || '';
    // Custom / shadow-DOM fields (SmartRecruiters, Paylocity, etc.) put the question
    // in a sibling or ancestor — often OUTSIDE the field's own shadow root. Walk up,
    // CROSSING shadow boundaries via the host, checking preceding siblings first.
    if (!label) {
      const own = (el.value || el.textContent || '').replace(/\s+/g, ' ').trim();
      const clean = t => { let s = (t || '').replace(/\s+/g, ' ').trim(); if (own) s = s.replace(own, '').trim(); return s; };
      let node = el;
      for (let hop = 0; hop < 8 && node && !label; hop++) {
        let parent = node.parentElement;
        if (!parent) { const r = node.getRootNode && node.getRootNode(); parent = (r && r.host) ? r.host : null; }
        node = parent;
        if (!node) break;
        const cands = [];
        let sib = node.previousElementSibling;
        for (let i = 0; i < 3 && sib; i++) { cands.push(sib); sib = sib.previousElementSibling; }
        cands.push(node);
        for (const c of cands) {
          const text = clean(c.innerText || c.textContent);
          if (text && text.length >= 2 && text.length <= 200) { label = text; break; }
        }
      }
    }
    return label || `field_${idx}`;
  }

  // ── Helper: get option label for a radio/checkbox ──
  function getOptionLabel(el) {
    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) return lbl.innerText.trim();
    }
    const parentLabel = el.closest('label');
    if (parentLabel) {
      const clone = parentLabel.cloneNode(true);
      clone.querySelectorAll('input').forEach(n => n.remove());
      const t = clone.innerText.trim();
      if (t) return t;
    }
    return el.value || el.id || '';
  }

  // Traverse shadow DOM too — component-based ATS (SmartRecruiters, etc.) render
  // their native inputs inside custom-element shadow roots that querySelectorAll
  // can't see. Returns identical results to querySelectorAll on normal pages.
  function deepQueryAll(sel, root) {
    const r = root || document; const out = []; const seen = new Set();
    const visit = (node) => {
      let m; try { m = node.querySelectorAll(sel); } catch (_) { m = []; }
      for (const el of m) if (!seen.has(el)) { seen.add(el); out.push(el); }
      let all; try { all = node.querySelectorAll('*'); } catch (_) { all = []; }
      for (const el of all) if (el.shadowRoot) visit(el.shadowRoot);
    };
    visit(r); return out;
  }

  // ── Helper: sanitized raw HTML around a field, attached as field.htmlContext
  // so the AI can read the exact question wording/format/units instead of just
  // the (sometimes garbled) extracted label. ──
  const HTML_CTX_KEEP_ATTRS = ['id','name','type','placeholder','required','aria-label','aria-labelledby','aria-required','aria-describedby','role','for','value','maxlength','min','max','pattern'];
  function sanitizeHtmlContext(container, cap) {
    try {
      const clone = container.cloneNode(true);
      clone.querySelectorAll('script,style,svg,noscript,img,link,iframe').forEach(n => n.remove());
      [clone, ...clone.querySelectorAll('*')].forEach(n => {
        for (const a of Array.from(n.attributes)) { if (!HTML_CTX_KEEP_ATTRS.includes(a.name.toLowerCase())) n.removeAttribute(a.name); }
      });
      let html = clone.outerHTML.replace(/\s+/g, ' ').trim();
      if (html.length > cap) html = html.slice(0, cap) + '…';
      return html;
    } catch (_) { return ''; }
  }
  // Smallest ancestor (max 4 hops) that holds <=3 form controls and has at
  // least as much text as the label — a "compact container" around the field.
  function pickHtmlContainer(el, labelLen) {
    let node = el.parentElement;
    for (let hop = 0; hop < 4 && node; hop++) {
      let ctrlCount = 0;
      try { ctrlCount = node.querySelectorAll('input,select,textarea,[contenteditable],[role="checkbox"]').length; } catch (_) { ctrlCount = 99; }
      const textLen = (node.innerText || '').length;
      if (ctrlCount <= 3 && textLen >= labelLen) return node;
      node = node.parentElement;
    }
    return el.closest('div,fieldset,li,section,tr,dd') || el.parentElement;
  }
  function attachHtmlContext(field, el, labelText, cap) {
    try {
      const container = pickHtmlContainer(el, labelText.length);
      const html = sanitizeHtmlContext(container, cap || 700);
      if (html && html.length >= labelText.length + 20) field.htmlContext = html;
      // Tag the element with a globally-unique id so the accessibility-tree
      // pass (enrichFieldsWithAX) can join the AX node back to THIS field,
      // even across iframes where the numeric idx would collide.
      try { const uid = 'jaf-' + Math.random().toString(36).slice(2, 10); el.setAttribute('data-jaf-uid', uid); field.uid = uid; } catch (_) {}
    } catch (_) {}
  }

  // ── Text / select inputs ──
  const inputs = deepQueryAll(
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"])' +
    ':not([type="file"]):not([type="image"]):not([type="reset"])' +
    ':not([type="checkbox"]):not([type="radio"]), textarea, select'
  );

  inputs.forEach((el, idx) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    // Skip fields that already have a value — never overwrite entered data
    if (el.tagName === 'SELECT') {
      const curText = (el.options[el.selectedIndex]?.text || '').trim();
      if (el.selectedIndex > 0 && (el.value || '').trim() &&
          !/^(select|choose|please|pick|none|--)/i.test(curText)) return;
    } else if ((el.value || '').trim()) {
      return;
    }
    const label = getLabel(el, idx);
    const key = label + '|' + el.tagName + '|' + (el.name || el.id || idx);
    if (seen.has(key)) return;
    seen.add(key);
    // Searchable dropdowns (react-select/select2 — Greenhouse etc.) are text
    // inputs in the DOM; tag them so the AI answers with option text, not free text
    const isCombo = el.tagName === 'INPUT' && (
      el.getAttribute('role') === 'combobox' ||
      el.getAttribute('aria-autocomplete') === 'list' ||
      /combobox|select__input|select2/i.test(el.className || ''));
    const field = { idx, label: label.slice(0, 120), type: isCombo ? 'combobox' : (el.type || el.tagName.toLowerCase()), name: el.name || el.id || '', required: el.required, currentValue: el.value || '' };
    if (el.tagName === 'SELECT') field.options = Array.from(el.options).map(o => o.text).slice(0, 20);
    // Length limits: the maxlength attribute + any "max N words/characters" text near the field
    const mlAttr = parseInt(el.getAttribute('maxlength'));
    if (!isNaN(mlAttr) && mlAttr > 0) field.maxChars = mlAttr;
    let limCtx = label + ' ';
    let ln = el.closest('div, fieldset, li, section') || el.parentElement;
    for (let i = 0; i < 3 && ln; i++) { limCtx += ' ' + (ln.innerText || ''); ln = ln.parentElement; }
    limCtx = limCtx.replace(/\s+/g, ' ');
    const wMatch = limCtx.match(/(?:max(?:imum)?\s*(?:of\s*)?|up to|no more than|within)\s*(\d{2,4})\s*words?/i)
                || limCtx.match(/(\d{2,4})\s*words?\s*(?:max|maximum|or less|or fewer|limit)/i);
    if (wMatch) field.wordLimit = parseInt(wMatch[1]);
    const cMatch = limCtx.match(/(?:max(?:imum)?\s*(?:of\s*)?|up to|no more than|within)\s*(\d{2,5})\s*(?:characters?|chars?)/i)
                || limCtx.match(/(\d{2,5})\s*(?:characters?|chars?)\s*(?:max|maximum|or less|limit)/i);
    if (cMatch) field.charLimit = parseInt(cMatch[1]);
    // Placeholder is a strong format hint (phone masks, date formats, etc.)
    const ph = (el.getAttribute('placeholder') || '').trim();
    if (ph && ph !== field.label) field.placeholder = ph.slice(0, 60);
    attachHtmlContext(field, el, label);
    fields.push(field);
  });

  // ── Radio button groups ──
  const radioGroupMap = {};
  deepQueryAll('input[type="radio"]').forEach(el => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    const name = el.name || el.id || 'radio_anon';
    if (!radioGroupMap[name]) radioGroupMap[name] = { firstEl: el, els: [], options: [], checked: null, required: el.required };
    const optLabel = getOptionLabel(el);
    radioGroupMap[name].options.push(optLabel);
    radioGroupMap[name].els.push(el);
    if (el.checked) radioGroupMap[name].checked = optLabel;
  });

  Object.entries(radioGroupMap).forEach(([name, group]) => {
    if (group.checked) return; // already answered — skip
    const key = 'radio|' + name;
    if (seen.has(key)) return;
    seen.add(key);

    // Find question text
    let question = '';
    const el = group.firstEl;
    const fieldset = el.closest('fieldset');
    if (fieldset) { const legend = fieldset.querySelector('legend'); if (legend) question = legend.innerText.trim(); }
    if (!question && el.getAttribute('aria-labelledby')) {
      const lbl = document.getElementById(el.getAttribute('aria-labelledby'));
      if (lbl) question = lbl.innerText.trim();
    }
    if (!question) {
      const optTexts = group.options.map(o => o.toLowerCase());
      let node = el.parentElement;
      for (let i = 0; i < 7 && node; i++) {
        let text = node.innerText?.replace(/\s+/g, ' ').trim();
        if (text && text.length > 5 && text.length < 300) {
          optTexts.forEach(o => { text = text.replace(new RegExp('\\b' + o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi'), ''); });
          text = text.replace(/\s+/g, ' ').trim();
          if (text.length > 8) { question = text.slice(0, 150); break; }
        }
        node = node.parentElement;
      }
    }
    if (!question) question = name;

    const radioField = {
      idx: 'r:' + name,
      label: question,
      type: 'radio',
      name,
      required: group.required,
      options: group.options,
      currentValue: group.checked || ''
    };
    // Group htmlContext: sanitized common ancestor of every radio in the group.
    try {
      let anc = group.els[0];
      for (let i = 1; i < group.els.length; i++) { while (anc && !anc.contains(group.els[i])) anc = anc.parentElement; }
      if (anc) {
        const html = sanitizeHtmlContext(anc, 900);
        if (html && html.length >= question.length + 20) radioField.htmlContext = html;
      }
    } catch (_) {}
    fields.push(radioField);
  });

  // ── Standalone checkboxes ──
  deepQueryAll('input[type="checkbox"]').forEach((el, idx) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    if (el.checked) return; // already checked — leave it alone
    const label = getOptionLabel(el) || getLabel(el, idx);
    const key = 'checkbox|' + label + '|' + (el.name || el.id || idx);
    if (seen.has(key)) return;
    seen.add(key);
    const cbField = {
      idx: 'cb:' + (el.name || el.id || idx),
      label: label.slice(0, 120),
      type: 'checkbox',
      name: el.name || el.id || '',
      required: el.required,
      currentValue: el.checked ? 'checked' : 'unchecked'
    };
    attachHtmlContext(cbField, el, label);
    fields.push(cbField);
  });

  // ── Custom checkboxes (role="checkbox" divs/spans — Paycom & other SPAs) ──
  deepQueryAll('[role="checkbox"]:not(input)').forEach((el, i) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    if (el.getAttribute('aria-checked') === 'true') return; // already checked
    let label = (el.getAttribute('aria-label') || '').trim();
    if (!label && el.getAttribute('aria-labelledby')) {
      label = document.getElementById(el.getAttribute('aria-labelledby'))?.innerText?.trim() || '';
    }
    if (!label) label = (el.closest('label')?.innerText || el.parentElement?.innerText || '').replace(/\s+/g, ' ').trim();
    if (!label) return;
    const key = 'cbx|' + label;
    if (seen.has(key)) return;
    seen.add(key);
    const cbxField = {
      idx: 'cbx:' + i,
      label: label.slice(0, 120),
      type: 'checkbox',
      name: '',
      required: el.getAttribute('aria-required') === 'true',
      currentValue: 'unchecked'
    };
    attachHtmlContext(cbxField, el, label);
    fields.push(cbxField);
  });

  // ── Rich-text / contenteditable fields (Paycom "Job Duties" etc.) ──
  deepQueryAll('[contenteditable="true"], [contenteditable=""]').forEach((el, i) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    if ((el.innerText || '').trim()) return; // already has content
    let label = (el.getAttribute('aria-label') || '').trim();
    if (!label && el.getAttribute('aria-labelledby')) {
      label = document.getElementById(el.getAttribute('aria-labelledby'))?.innerText?.trim() || '';
    }
    if (!label) label = el.getAttribute('placeholder') || el.dataset?.placeholder || '';
    if (!label) {
      let node = el.parentElement;
      for (let k = 0; k < 4 && node; k++) {
        const t = node.innerText?.replace(/\s+/g, ' ').trim();
        if (t && t.length < 80) { label = t; break; }
        node = node.parentElement;
      }
    }
    if (!label) return;
    const key = 'ce|' + label + '|' + i;
    if (seen.has(key)) return;
    seen.add(key);
    const ceField = {
      idx: 'ce:' + i,
      label: label.slice(0, 120),
      type: 'textarea',
      name: '',
      required: el.getAttribute('aria-required') === 'true',
      currentValue: ''
    };
    attachHtmlContext(ceField, el, label);
    fields.push(ceField);
  });

  // ── Workday-style button dropdowns ("Select One" → opens a listbox) ──
  // These are <button>/<div> controls with aria-haspopup="listbox", NOT <select>,
  // so nothing above catches them. Index as "wd:<position>" (applyFills re-queries
  // the same selector in the same order).
  deepQueryAll('[aria-haspopup="listbox"]').forEach((el, i) => {
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return;
    const cur = (el.innerText || el.textContent || '').trim();
    // Skip if it already holds a real selection (don't overwrite the user).
    if (cur && !/^\s*select(\s+one)?\s*\.{0,3}\s*$/i.test(cur)) return;
    const ff = el.closest('[data-automation-id^="formField"]') || el.closest('div,fieldset,li,section');
    let label = '';
    if (ff) { const lb = ff.querySelector('label,legend,h1,h2,h3,h4'); if (lb) label = (lb.innerText || '').trim(); }
    if (!label) label = el.getAttribute('aria-label') || cur || '';
    const required = /\*|\brequired\b/i.test((ff && ff.innerText) || '') || el.getAttribute('aria-required') === 'true';
    const field = { idx: 'wd:' + i, type: 'wdselect', label: label, required: required };
    attachHtmlContext(field, el, label);
    fields.push(field);
  });

  // ── Repeated sections (multiple employer/education/reference blocks) ──
  // Help the AI fill DIFFERENT history entries per section instead of duplicating
  // one: (a) number repeated empty labels; (b) surface already-filled siblings as
  // read-only context (idx "ctx:" is never applied) so a used value isn't reused.
  const _normLbl = s => (s || '').toLowerCase().replace(/\(?\s*\d+\s*\)?/g, ' ').replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const _tot = {}, _seen = {};
  fields.forEach(f => { const k = (f.type || '') + '|' + _normLbl(f.label); _tot[k] = (_tot[k] || 0) + 1; });
  fields.forEach(f => { const k = (f.type || '') + '|' + _normLbl(f.label); if (_tot[k] > 1) { _seen[k] = (_seen[k] || 0) + 1; f.occurrence = _seen[k]; f.occurrenceTotal = _tot[k]; } });
  try {
    const _emptyLabels = new Set(fields.map(f => _normLbl(f.label)));
    let _cn = 0;
    for (const el of deepQueryAll('input:not([type="hidden"]):not([type="file"]):not([type="submit"]):not([type="button"]), textarea, select')) {
      if (_cn >= 30) break;
      const st = window.getComputedStyle(el); if (st.display === 'none' || st.visibility === 'hidden') continue;
      let val = '';
      if (el.tagName === 'SELECT') { const t = (el.options[el.selectedIndex] && el.options[el.selectedIndex].text || '').trim(); if (el.selectedIndex > 0 && !/^(select|choose|please|pick|none|--)/i.test(t)) val = t; }
      else val = (el.value || '').trim();
      if (!val) continue;
      const lbl = getLabel(el, 0);
      if (_emptyLabels.has(_normLbl(lbl))) {
        fields.push({ idx: 'ctx:' + (_cn++), label: lbl.slice(0, 120), type: 'filled-context', filled: true, value: val.slice(0, 80) });
      }
    }
  } catch (_) {}

  return fields;
}

// ── Injected into each frame: report required fields still empty ─────────────
function reportEmptyRequired() {
  const out = [];
  const seen = new Set();
  const labelFor = (el) => {
    let t = '';
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l) t = l.innerText.trim();
    }
    if (!t) t = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || '';
    return t.replace(/\s+/g, ' ').slice(0, 60);
  };
  document.querySelectorAll('input[required], textarea[required], select[required]').forEach(el => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    let empty;
    if (el.type === 'checkbox') empty = !el.checked;
    else if (el.type === 'radio') empty = !document.querySelector(`input[type="radio"][name="${CSS.escape(el.name)}"]:checked`);
    else empty = !(el.value || '').trim();
    if (!empty) return;
    const label = labelFor(el) || (el.type || 'field');
    if (seen.has(label)) return;
    seen.add(label);
    out.push(label);
  });
  deepQueryAll('[role="checkbox"][aria-required="true"]:not(input)').forEach(el => {
    if (el.getAttribute('aria-checked') === 'true') return;
    const label = (el.getAttribute('aria-label') || el.parentElement?.innerText || 'checkbox').replace(/\s+/g, ' ').slice(0, 60);
    if (!seen.has(label)) { seen.add(label); out.push(label); }
  });
  deepQueryAll('[contenteditable="true"][aria-required="true"], [contenteditable=""][aria-required="true"]').forEach(el => {
    if ((el.innerText || '').trim()) return;
    const label = (el.getAttribute('aria-label') || el.parentElement?.innerText || 'text area').replace(/\s+/g, ' ').slice(0, 60);
    if (!seen.has(label)) { seen.add(label); out.push(label); }
  });
  return out;
}

// ── Injected into each frame: apply fills ────────────────────────────────────
async function applyFills(fillMap) {
  let count = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ── Shared robust option matcher (select, combobox, radio, Workday) ──
  // Punctuation-insensitive; whole-word so "male" never matches "female";
  // negation-aware so a "not ..." answer never lands on an affirmative option;
  // token-overlap fallback for long EEO phrasings.
  function pickBest(answer, items, getText) {
    const canon = s => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const STOP = new Set(['a','an','the','i','am','is','are','to','of','and','as','in','on','for','my','me','one','or','more','do','does','have','has','had','been','was','were']);
    const negOf = s => /\b(?:not|no|never|decline|none|refuse)\b/.test(s) || /do not|does not|don t|doesn t|prefer not|wish not/.test(s);
    const lcc = canon(answer);
    if (!lcc) return null;
    const lcTokens = new Set(lcc.split(' ').filter(t => t && !STOP.has(t)));
    const aNeg = negOf(lcc);
    const score = txt => {
      const n = canon(txt); if (!n) return -1;
      if (n === lcc) return 1000;
      try { if (new RegExp('\\b' + escRe(lcc) + '\\b').test(n)) return 800 - Math.abs(n.length - lcc.length); } catch (_) {}
      if (aNeg !== negOf(n)) return -1;
      if (n.startsWith(lcc) || lcc.startsWith(n)) return 600 - Math.abs(n.length - lcc.length);
      if (n.includes(lcc)) return 500 - n.length;
      if (lcc.includes(n) && n.length > 1) return 450 + n.length;
      const nTokens = n.split(' ').filter(t => t && !STOP.has(t));
      const shared = nTokens.filter(t => lcTokens.has(t)).length;
      if (shared > 0) return 100 + (shared / Math.max(lcTokens.size, nTokens.length, 1)) * 100 + shared * 5;
      return -1;
    };
    let best = null, bestScore = 0;
    for (const it of items) { const s = score(getText(it)); if (s > bestScore) { bestScore = s; best = it; } }
    return best;
  }

  // Helper: get option label text for a radio/checkbox
  function getOptLabel(el) {
    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) return lbl.innerText.trim();
    }
    const pl = el.closest('label');
    if (pl) { const c = pl.cloneNode(true); c.querySelectorAll('input').forEach(n => n.remove()); return c.innerText.trim(); }
    return el.value || '';
  }

  // Shadow-DOM-piercing query (matches collectFormFields so field indexes align).
  function deepQueryAll(sel, root) {
    const r = root || document; const out = []; const seen = new Set();
    const visit = (node) => {
      let m; try { m = node.querySelectorAll(sel); } catch (_) { m = []; }
      for (const el of m) if (!seen.has(el)) { seen.add(el); out.push(el); }
      let all; try { all = node.querySelectorAll('*'); } catch (_) { all = []; }
      for (const el of all) if (el.shadowRoot) visit(el.shadowRoot);
    };
    visit(r); return out;
  }

  // ── Text / textarea / select / combobox fills ──
  const inputs = deepQueryAll(
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"])' +
    ':not([type="file"]):not([type="image"]):not([type="reset"])' +
    ':not([type="checkbox"]):not([type="radio"]), textarea, select'
  );
  for (let idx = 0; idx < inputs.length; idx++) {
    const el = inputs[idx];
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const value = fillMap[String(idx)];
    if (!value || value === '__SKIP__') continue;
    // Never overwrite a field the user (or the site) already filled
    if (el.tagName !== 'SELECT' && (el.value || '').trim() && !el.dataset.aiFilled) continue;

    const isCombo = el.tagName === 'INPUT' && (
      el.getAttribute('role') === 'combobox' ||
      el.getAttribute('aria-autocomplete') === 'list' ||
      /combobox|select__input|select2/i.test(el.className || ''));

    if (isCombo) {
      // react-select commits ONLY when an option is clicked (mouse events), and its
      // menu opens from the CONTROL element (not the inner input). So: open on the
      // control, wait for options to actually render, then click the match. For a
      // small list (Yes/No) we click directly without typing — react-select's input
      // is React-controlled, so typing to filter is unreliable.
      const val = String(value).trim();
      const lc = val.toLowerCase();
      const control = el.closest('[class*="control"]') || el.closest('[class*="select__"]') || el.parentElement || el;
      const mev = type => new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, view: window });
      const collect = () => {
        const o = [];
        const grab = n => {
          try { n.querySelectorAll('[role="option"], [id*="-option-"], [class*="__option"]').forEach(e => o.push(e)); } catch (_) {}
          try { n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) grab(e.shadowRoot); }); } catch (_) {}
        };
        grab(document);
        return o.filter(e => e.offsetParent !== null && (e.textContent || '').trim());
      };

      try { el.focus(); } catch (_) {}
      el.dispatchEvent(new Event('focus', { bubbles: true }));
      try { control.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); } catch (_) {}
      control.dispatchEvent(mev('mousedown'));
      control.dispatchEvent(mev('mouseup'));
      el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', keyCode: 40, which: 40 }));

      // Wait (poll) for the menu's options to render
      let vis = [];
      for (let t = 0; t < 10 && !vis.length; t++) { await sleep(180); vis = collect(); }

      // Large list without our answer visible → type to filter, then re-collect
      if (vis.length > 6 && !vis.some(o => o.textContent.trim().toLowerCase() === lc)) {
        const cSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (cSetter) cSetter.call(el, val); else el.value = val;
        try { el.dispatchEvent(new InputEvent('input', { bubbles: true, data: val, inputType: 'insertText' })); }
        catch (_) { el.dispatchEvent(new Event('input', { bubbles: true })); }
        for (let t = 0; t < 8; t++) { await sleep(180); const v = collect(); if (v.length) { vis = v; break; } }
      }

      const match = pickBest(val, vis, o => o.textContent) || (vis.length === 1 ? vis[0] : null);
      if (match) {
        try { match.scrollIntoView({ block: 'center' }); } catch (_) {}
        try { match.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); } catch (_) {}
        match.dispatchEvent(mev('mousedown'));
        match.dispatchEvent(mev('mouseup'));
        match.dispatchEvent(mev('click'));
      } else {
        el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', keyCode: 40, which: 40 }));
        await sleep(120);
        el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', keyCode: 13, which: 13 }));
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.style.backgroundColor = '#f0fdf4';
      el.dataset.aiFilled = '1';
      count++;
      continue;
    }

    // Native <select>: pick the <option> whose TEXT (then value) best matches the
    // answer — many selects have option text != value, which a plain el.value =
    // answer would silently miss.
    if (el.tagName === 'SELECT') {
      const opts = Array.from(el.options).filter(o => o.value !== '' && !o.disabled);
      const best = pickBest(value, opts, o => o.text) || pickBest(value, opts, o => o.value);
      if (best) {
        const sset = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        try { el.focus(); } catch (_) {}
        if (sset) sset.call(el, best.value); else el.value = best.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.style.backgroundColor = '#f0fdf4';
        el.dataset.aiFilled = '1';
        count++;
        continue;
      }
    }

    // intl-tel-input phone widgets re-format on input; setting "+1" + the 10 digits
    // locks them to US so the number formats correctly instead of being mangled
    // (e.g. "05 595740950"). Non-phone fields are unaffected.
    let outValue = value;
    if (el.type === 'tel' && (/iti__tel-input|intl-tel/i.test(el.className || '') || el.hasAttribute('data-intl-tel-input-id'))) {
      const digits = String(value).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
      if (digits.length >= 7) outValue = '+1' + digits;
    }
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    // Full event simulation — SPA frameworks (Paycom, Workday, etc.) only
    // register the value if it arrives like real typing
    try { el.focus(); } catch (_) {}
    el.dispatchEvent(new Event('focus', { bubbles: true }));
    if (setter) setter.call(el, outValue); else el.value = outValue;
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: outValue, inputType: 'insertText' }));
    } catch (_) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur',   { bubbles: true }));
    try { el.blur(); } catch (_) {}
    el.style.backgroundColor = '#f0fdf4';
    el.dataset.aiFilled = '1';
    count++;
  }

  // ── Radio button fills (key format: "r:groupName") — shared matcher ──
  Object.entries(fillMap).forEach(([key, value]) => {
    if (!key.startsWith('r:') || !value || value === '__SKIP__') return;
    const groupName = key.slice(2);
    const radios = deepQueryAll(`input[type="radio"][name="${CSS.escape(groupName)}"]`)
      .filter(r => { const st = window.getComputedStyle(r); return st.display !== 'none' && st.visibility !== 'hidden'; });
    if (!radios.length) return;
    // Whole-word + negation-aware: won't pick "Female" for "Male" or flip a "No"
    // answer to "Yes"; exact option text (incl. year ranges) still wins.
    const best = pickBest(value, radios, r => getOptLabel(r) || r.value) || pickBest(value, radios, r => r.value);
    if (best) {
      best.checked = true;
      best.click();
      best.dispatchEvent(new Event('change', { bubbles: true }));
      best.dispatchEvent(new Event('input',  { bubbles: true }));
      best.style.outline = '2px solid #16a34a';
      best.dataset.aiFilled = '1';
      count++;
    }
  });

  // ── Contenteditable fills (key format: "ce:index") ──
  Object.entries(fillMap).forEach(([key, value]) => {
    if (!key.startsWith('ce:') || !value || value === '__SKIP__') return;
    const i = parseInt(key.slice(3));
    const els = deepQueryAll('[contenteditable="true"], [contenteditable=""]');
    const el = els[i];
    if (!el || (el.innerText || '').trim()) return;
    try { el.focus(); } catch (_) {}
    el.dispatchEvent(new Event('focus', { bubbles: true }));
    el.innerText = value;
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
    } catch (_) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    try { el.blur(); } catch (_) {}
    el.style.outline = '2px solid #16a34a';
    el.dataset.aiFilled = '1';
    count++;
  });

  // ── Custom checkbox fills (key format: "cbx:index" for role="checkbox") ──
  Object.entries(fillMap).forEach(([key, value]) => {
    if (!key.startsWith('cbx:') || !/^(true|yes|checked|1)$/i.test(String(value).trim())) return;
    const i = parseInt(key.slice(4));
    const els = deepQueryAll('[role="checkbox"]:not(input)');
    const el = els[i];
    if (el && el.getAttribute('aria-checked') !== 'true') {
      el.click();
      el.style.outline = '2px solid #16a34a';
      count++;
    }
  });

  // ── Checkbox fills (key format: "cb:nameOrId") ──
  Object.entries(fillMap).forEach(([key, value]) => {
    if (!key.startsWith('cb:') || !value || value === '__SKIP__') return;
    const cbId = key.slice(3);
    const cb = deepQueryAll(`input[type="checkbox"][name="${CSS.escape(cbId)}"], input[type="checkbox"][id="${CSS.escape(cbId)}"]`)[0];
    if (!cb) return;
    const shouldCheck = /^(true|yes|checked|1)$/i.test(value.trim());
    if (cb.checked !== shouldCheck) {
      cb.checked = shouldCheck;
      cb.click();
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      cb.style.outline = '2px solid #16a34a';
      cb.dataset.aiFilled = '1';
      count++;
    }
  });

  // ── Workday-style button dropdowns (idx "wd:") — click to open, click option ──
  {
    const wdSelects = deepQueryAll('[aria-haspopup="listbox"]');
    for (let i = 0; i < wdSelects.length; i++) {
      const value = fillMap['wd:' + i];
      if (!value || value === '__SKIP__') continue;
      const el = wdSelects[i];
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      const val = String(value).trim(); const lc = val.toLowerCase();
      const norm = s => (s || '').trim().toLowerCase();
      const mev = t => new MouseEvent(t, { bubbles: true, cancelable: true, button: 0, view: window });
      const collect = () => {
        const o = [];
        const grab = n => {
          try { n.querySelectorAll('[role="option"], li[role="option"], [data-automation-id*="promptOption"], [data-automation-id="menuItem"], [class*="__option"]').forEach(e => o.push(e)); } catch (_) {}
          try { n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) grab(e.shadowRoot); }); } catch (_) {}
        };
        grab(document);
        return o.filter(e => e.offsetParent !== null && (e.textContent || '').trim());
      };
      try { el.scrollIntoView({ block: 'center' }); } catch (_) {}
      try { el.focus(); } catch (_) {}
      try { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); } catch (_) {}
      el.dispatchEvent(mev('mousedown')); el.dispatchEvent(mev('mouseup')); el.dispatchEvent(mev('click'));
      try { el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', keyCode: 40, which: 40 })); } catch (_) {}
      let vis = [];
      for (let t = 0; t < 12 && !vis.length; t++) { await sleep(180); vis = collect(); }
      const match = pickBest(val, vis, o => o.textContent);
      if (match) {
        try { match.scrollIntoView({ block: 'center' }); } catch (_) {}
        try { match.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); } catch (_) {}
        match.dispatchEvent(mev('mousedown')); match.dispatchEvent(mev('mouseup')); match.dispatchEvent(mev('click'));
        try { el.style.outline = '2px solid #16a34a'; } catch (_) {}
        count++;
      } else {
        try { el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', keyCode: 27, which: 27 })); } catch (_) {}
      }
      await sleep(150);
    }
  }

  return count;
}

// ── Injected into each frame: set PDF on file inputs ──────────────────────────
function injectPdfIntoFileInput(pdfBase64, pdfName) {
  const byteString = atob(pdfBase64);
  const bytes = new Uint8Array(byteString.length);
  for (let i = 0; i < byteString.length; i++) bytes[i] = byteString.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const file = new File([blob], pdfName || 'resume.pdf', { type: 'application/pdf' });

  const deep = sel => { const o = []; const v = n => { try { n.querySelectorAll(sel).forEach(e => o.push(e)); } catch (_) {} try { n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) v(e.shadowRoot); }); } catch (_) {} }; v(document); return o; };
  const resumeKeywords = ['resume', 'cv', 'curriculum', 'document', 'upload', 'attach', 'file'];
  const allFileInputs = deep('input[type="file"]');
  const target =
    allFileInputs.find(el => { const hint = (el.name + el.id + (el.getAttribute('aria-label') || '') + (el.getAttribute('accept') || '')).toLowerCase(); return resumeKeywords.some(k => hint.includes(k)); }) ||
    allFileInputs.find(el => (el.getAttribute('accept') || '').includes('pdf')) ||
    allFileInputs[0];

  let ok = false;
  if (target) {
    try {
      const dt = new DataTransfer(); dt.items.add(file);
      target.files = dt.files;
      try { target.dispatchEvent(new Event('focus', { bubbles: true })); } catch (_) {}
      target.dispatchEvent(new Event('input',  { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      try { target.style.outline = '2px solid #16a34a'; } catch (_) {}
      ok = true;
    } catch (_) {}
  }

  // Fallback for widget-based uploaders (PCRecruiter AttachmentJabber, plupload,
  // Dropzone.js, jQuery File Upload): simulate a drag-drop of the file onto the
  // upload container. Many read the drop's dataTransfer instead of a file input.
  if (!ok) {
    const zone = deep('[class*="upload"],[class*="attach"],[class*="drop"],[class*="jabber"],[id*="upload"],[id*="attach"],[id*="resume"]')
      .filter(z => z && z.offsetParent !== null && !/^(html|body)$/i.test(z.tagName))[0];
    if (zone) {
      try {
        const dt = new DataTransfer(); dt.items.add(file);
        ['dragenter', 'dragover', 'drop'].forEach(t => {
          let ev;
          try { ev = new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt }); }
          catch (_) { ev = new Event(t, { bubbles: true, cancelable: true }); try { Object.defineProperty(ev, 'dataTransfer', { value: dt }); } catch (__) {} }
          zone.dispatchEvent(ev);
        });
        try { zone.style.outline = '2px solid #f59e0b'; } catch (_) {}
        ok = true;
      } catch (_) {}
    }
  }
  return ok;
}


// Fill the tailored cover letter into any cover-letter field on the page.
// Ported from the removed standalone Cover Letter section — it was the one
// action the tailor CL panel did not already have.
document.getElementById('tailorCLFillBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorCLPreview').value;
  if (!text) return;
  const btn = document.getElementById('tailorCLFillBtn');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: (t) => {
      const sels = ['textarea[name*="cover" i]', 'textarea[id*="cover" i]',
                    'textarea[placeholder*="cover" i]', 'textarea[aria-label*="cover" i]'];
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (el) {
          el.focus(); el.value = t;
          el.dispatchEvent(new Event('input',  { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
      }
      return false;
    },
    args: [text]
  });
  const orig = btn.textContent;
  btn.textContent = '✅ Filled';
  setTimeout(() => { btn.textContent = orig; }, 2000);
});
