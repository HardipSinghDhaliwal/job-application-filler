// panel-core.js — status line, provider pill, compile-failure report, side-panel refresh, the job tracker store, Gmail account list
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

// ── AI Provider pill (header) — shows the Quality model; click opens Settings ──
function updateProviderPill(provider) {
  const pill  = document.getElementById('providerPill');
  const icon  = document.getElementById('providerIcon');
  const label = document.getElementById('providerLabel');
  // The dot beside the name is drawn by ui-modern.css (#providerIcon).
  const map = { groq: ['','Groq'], gemini: ['','Gemini'], claude: ['','Claude'],
                cerebras: ['','Cerebras'], openrouter: ['','OpenRouter'], deepseek: ['','DeepSeek'] };
  const [ic, lb] = map[provider] || ['', provider || 'AI'];
  if (icon) icon.textContent  = ic;
  if (label) label.textContent = lb;
  if (pill) pill.title = 'Quality model — change in Settings';
}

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

function setStatus(msg, type) {
  statusEl.textContent = msg;
  statusEl.className = type;
}

function setProgress(pct) {
  progressBar.classList.add('active');
  progressFill.style.transform = 'scaleX(' + (pct / 100) + ')';
}

function resetBtn() {
  fillBtn.disabled = false;
  fillBtn.innerHTML = 'Fill This Application';
  progressBar.classList.remove('active');
}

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
    await jafExecuteScript({
      target: { tabId, allFrames: true },
      files: ['job-scraper-content.js']
    });
  } catch (_) {
    return null; // chrome:// page, PDF viewer, web store — nothing injectable
  }

  let frameResults;
  try {
    frameResults = await jafExecuteScript({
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

// ── Load connected Gmail accounts into From: selector ─────────────────────────
function loadGmailAccounts() {
  chrome.storage.local.get('gmailAccounts', (d) => {
    const accounts = d.gmailAccounts || [];
    const sel = document.getElementById('fromEmailSelect');
    sel.innerHTML = '<option value="">Default (will prompt sign-in)</option>';
    accounts.forEach(acc => {
      const opt = document.createElement('option');
      opt.value = acc.email;
      opt.textContent = acc.email + (acc.isDefault ? ' (default)' : '');
      if (acc.isDefault) opt.selected = true;
      sel.appendChild(opt);
    });
  });
}
