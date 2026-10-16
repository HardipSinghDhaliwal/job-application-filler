// autopilot.js — Auto-search + auto-apply orchestration engine.
// Loaded into the service worker via importScripts() from background.js, so it
// shares the global scope and can call handleAnalyzeJob / handleTailorResume /
// profileText defined there.

// ── Defaults ──────────────────────────────────────────────────────────────────
const AUTOPILOT_DEFAULTS = {
  enabled: false,
  autoSubmit: false,
  autoSubmitThreshold: 82,
  minScoreToQueue: 60,
  dailyCap: 10,
  ghostJobFilter: true,
  cycleMinutes: 60,
  sources: ['jobright'],            // JobRight-only build
  minScoreToQueue: 0,              // keep everything JobRight recommends
  killSwitch: false
};

const AUTOPILOT_ALARM = 'autopilot-cycle';

// ── Small helpers ───────────────────────────────────────────────────────────
function apGet(keys) { return new Promise(r => chrome.storage.local.get(keys, r)); }
function apSet(obj)  { return new Promise(r => chrome.storage.local.set(obj, r)); }

async function getAutopilotConfig() {
  const { autopilotConfig } = await apGet('autopilotConfig');
  return Object.assign({}, AUTOPILOT_DEFAULTS, autopilotConfig || {});
}
async function setAutopilotConfig(patch) {
  const cur = await getAutopilotConfig();
  const next = Object.assign({}, cur, patch || {});
  await apSet({ autopilotConfig: next });
  await rescheduleAutopilotAlarm(next);
  return next;
}

async function getAutopilotState() {
  const { autopilotState } = await apGet('autopilotState');
  return Object.assign({ lastRun: 0, running: false, submittedToday: 0, dayStamp: todayStamp(), lastError: '' }, autopilotState || {});
}
async function setAutopilotState(patch) {
  const cur = await getAutopilotState();
  const next = Object.assign({}, cur, patch || {});
  await apSet({ autopilotState: next });
  return next;
}

function todayStamp() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

// Roll the daily submit counter over at midnight
async function rollDailyCounter() {
  const st = await getAutopilotState();
  const today = todayStamp();
  if (st.dayStamp !== today) return setAutopilotState({ dayStamp: today, submittedToday: 0 });
  return st;
}

// Stable-ish id for a job
function jobId(job) {
  const raw = `${job.source}|${(job.company || '').toLowerCase()}|${(job.title || '').toLowerCase()}|${job.url || ''}`;
  let h = 0;
  for (let i = 0; i < raw.length; i++) { h = ((h << 5) - h + raw.charCodeAt(i)) | 0; }
  return 'job_' + Math.abs(h).toString(36);
}

async function apLog(msg) {
  const { autopilotLog } = await apGet('autopilotLog');
  const log = Array.isArray(autopilotLog) ? autopilotLog : [];
  log.unshift({ t: Date.now(), msg });
  await apSet({ autopilotLog: log.slice(0, 200) });
}

// ── Queue helpers ─────────────────────────────────────────────────────────────
async function getQueue() {
  const { jobQueue } = await apGet('jobQueue');
  return Array.isArray(jobQueue) ? jobQueue : [];
}
async function setQueue(q) { await apSet({ jobQueue: q }); }

async function upsertQueueJob(job) {
  const q = await getQueue();
  const i = q.findIndex(j => j.id === job.id);
  if (i >= 0) q[i] = Object.assign({}, q[i], job);
  else q.unshift(job);
  await setQueue(q);
}

// Load the candidate profile for AI calls.
//
// This used to be `chrome.storage.local.get(null)` — every key in the store,
// which meant all six provider API keys, the 650 KB usage log and the
// multi-megabyte compiled-PDF cache were bundled into the object handed to a
// model. JafStorage.getProfile() returns the profile and resume fields only.
async function loadFullProfile() {
  return JafStorage.getProfile();
}

// ── Discovery: normalize + strip HTML ───────────────────────────────────────
function stripHtml(html) {
  if (!html) return '';
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeJob(partial) {
  const job = Object.assign({
    source: 'unknown', company: '', title: '', location: '', url: '',
    description: '', postedDate: '', status: 'discovered', score: null,
    matchLevel: '', matchedKeywords: [], missingKeywords: [], ghostFlag: null,
    tailoredResume: '', coverLetter: '', discoveredAt: Date.now(),
    scoredAt: 0, submittedAt: 0, log: []
  }, partial);
  job.id = jobId(job);
  return job;
}

// ── Discovery: ATS boards (public JSON, no auth) ────────────────────────────
async function discoverGreenhouse(slug, queries) {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const json = await res.json();
  const jobs = (json.jobs || []).map(j => normalizeJob({
    source: 'greenhouse',
    company: slug,
    title: j.title || '',
    location: j.location?.name || '',
    url: j.absolute_url || '',
    description: stripHtml(j.content || ''),
    postedDate: j.updated_at || ''
  }));
  return filterByQueries(jobs, queries);
}

async function discoverLever(slug, queries) {
  const url = `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const arr = await res.json();
  const jobs = (Array.isArray(arr) ? arr : []).map(j => normalizeJob({
    source: 'lever',
    company: slug,
    title: j.text || '',
    location: j.categories?.location || '',
    url: j.hostedUrl || j.applyUrl || '',
    description: stripHtml(j.descriptionPlain || j.description || ''),
    postedDate: j.createdAt ? new Date(j.createdAt).toISOString() : ''
  }));
  return filterByQueries(jobs, queries);
}

async function discoverAshby(slug, queries) {
  const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const json = await res.json();
  const jobs = (json.jobs || []).map(j => normalizeJob({
    source: 'ashby',
    company: slug,
    title: j.title || '',
    location: j.location || j.locationName || '',
    url: j.jobUrl || j.applyUrl || '',
    description: stripHtml(j.descriptionPlain || j.description || ''),
    postedDate: j.publishedAt || ''
  }));
  return filterByQueries(jobs, queries);
}

// ── Discovery: aggregator (Adzuna — optional, needs free API key) ───────────
async function discoverAggregator(cfg, queries) {
  if (!cfg.aggregatorAppId || !cfg.aggregatorAppKey) return [];
  const out = [];
  for (const q of queries) {
    const where = (cfg.locations && cfg.locations[0]) || '';
    const url = `https://api.adzuna.com/v1/api/jobs/us/search/1?app_id=${encodeURIComponent(cfg.aggregatorAppId)}`
      + `&app_key=${encodeURIComponent(cfg.aggregatorAppKey)}&results_per_page=20`
      + `&what=${encodeURIComponent(q)}${where ? `&where=${encodeURIComponent(where)}` : ''}&content-type=application/json`;
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const json = await res.json();
      (json.results || []).forEach(j => out.push(normalizeJob({
        source: 'aggregator',
        company: j.company?.display_name || '',
        title: j.title || '',
        location: j.location?.display_name || '',
        url: j.redirect_url || '',
        description: stripHtml(j.description || ''),
        postedDate: j.created || ''
      })));
    } catch (_) { /* skip */ }
  }
  return out;
}

// Keep only jobs whose title matches one of the search queries
function filterByQueries(jobs, queries) {
  if (!queries || !queries.length) return jobs;
  const qs = queries.map(q => q.toLowerCase().trim()).filter(Boolean);
  return jobs.filter(j => {
    const t = (j.title || '').toLowerCase();
    return qs.some(q => q.split(/\s+/).every(word => t.includes(word)));
  });
}

// ── Discovery: JobRight only ─────────────────────────────────────────────────
// Reads the recommended job cards from any open jobright.ai tab. JobRight has
// already ranked these to the candidate's profile, so we take them all and let
// the AI score + minScoreToQueue decide.
async function discoverAll(cfg) {
  const tabs = await new Promise(r => chrome.tabs.query({}, r));
  const jrTabs = tabs.filter(t => /jobright\.ai/i.test(t.url || ''));
  if (!jrTabs.length) { await apLog('No JobRight tab open — open your JobRight jobs page and keep it open.'); return []; }

  let out = [];
  for (const t of jrTabs) {
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: apScrapeJobRight });
      const cards = res?.result || [];
      out = out.concat(cards.map(c => normalizeJob({
        source: 'jobright',
        company: c.company, title: c.title, location: c.location, url: c.url,
        description: c.description || c.title, postedDate: ''
      })));
      await apLog(`JobRight: read ${cards.length} card(s) from open tab.`);
    } catch (e) { await apLog(`Scrape JobRight tab failed: ${e.message}`); }
  }
  return out;
}

// Injected: pull recommended job cards from an open JobRight (jobright.ai) tab.
// JobRight is a React app with hashed class names, so we anchor on the per-job
// detail links (/jobs/info/…) and read text out of each card container.
function apScrapeJobRight() {
  const out = [];
  const seen = new Set();
  const anchors = document.querySelectorAll('a[href*="/jobs/info/"]');
  anchors.forEach(a => {
    const href = a.href;
    if (!href || seen.has(href)) return;
    // Walk up to the card container (the ancestor that holds the whole card's text)
    let card = a;
    for (let i = 0; i < 8 && card.parentElement; i++) {
      card = card.parentElement;
      if ((card.innerText || '').length > 80) break;
    }
    const text = (card.innerText || '').replace(/ /g, ' ');
    const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
    let title = (a.innerText || '').trim();
    if (!title) title = (card.querySelector('h2, h3, [class*="title" i]')?.innerText || '').trim();
    if (!title && lines.length) title = lines[0];
    if (!title) return;
    // Company: usually the line right after the title, before "/" or "·"
    let company = '';
    const ti = lines.findIndex(l => l === title);
    if (ti >= 0 && lines[ti + 1]) company = lines[ti + 1].split(/[\/·|]/)[0].trim();
    // Location: first "City, ST" or "Remote" token in the card text
    let location = '';
    const loc = text.match(/([A-Z][A-Za-z.\- ]+,\s?[A-Z]{2})|(\bRemote\b)/);
    if (loc) location = (loc[0] || '').trim();
    seen.add(href);
    out.push({ title, company, location, url: href, description: text.slice(0, 800) });
  });
  return out;
}

// Injected: pull job cards from a LinkedIn/Indeed search results page
function apScrapeJobCards() {
  const out = [];
  // LinkedIn
  document.querySelectorAll('.job-card-container, .jobs-search-results__list-item, li.jobs-search-results__list-item, div.base-card').forEach(card => {
    const title = card.querySelector('.job-card-list__title, .base-search-card__title, a.job-card-container__link, h3')?.innerText?.trim() || '';
    const company = card.querySelector('.job-card-container__primary-description, .base-search-card__subtitle, .job-card-container__company-name, h4')?.innerText?.trim() || '';
    const location = card.querySelector('.job-card-container__metadata-item, .job-search-card__location')?.innerText?.trim() || '';
    const a = card.querySelector('a[href*="/jobs/view/"], a.base-card__full-link, a.job-card-container__link');
    const url = a ? a.href : '';
    if (title && url) out.push({ title, company, location, url });
  });
  // Indeed
  document.querySelectorAll('.job_seen_beacon, div.cardOutline, td.resultContent').forEach(card => {
    const title = card.querySelector('h2.jobTitle span, a.jcs-JobTitle span, h2 a')?.innerText?.trim() || '';
    const company = card.querySelector('[data-testid="company-name"], span.companyName')?.innerText?.trim() || '';
    const location = card.querySelector('[data-testid="text-location"], div.companyLocation')?.innerText?.trim() || '';
    const a = card.querySelector('a.jcs-JobTitle, h2.jobTitle a, a[id^="job_"]');
    const url = a ? a.href : '';
    if (title && url) out.push({ title, company, location, url });
  });
  return out;
}

// ── Dedupe against queue + existing tracker ─────────────────────────────────
// Reads the tracker through JafStorage, so the store it checks can never drift
// from the store the tracker writes. It previously read `applications`, which
// v1.48 retired — leaving this check permanently empty and Autopilot free to
// re-apply to every job already in the tracker.
//
// URL is the strong signal and matches the tracker's own dedupe key. The
// company|title pair stays as a secondary check, because a posting reachable
// at two URLs is still the same job.
async function dedupeJobs(jobs) {
  const q = await getQueue();
  const tracked = await JafStorage.getValue('jobs', []);
  const apps = Array.isArray(tracked) ? tracked : [];

  const seenIds  = new Set(q.map(j => j.id));
  const seenUrls = new Set(apps.map(a => a.urlKey).filter(Boolean));
  const seenPairs = new Set([
    ...q.map(j => `${(j.company || '').toLowerCase()}|${(j.title || '').toLowerCase()}`),
    ...apps.map(a => `${(a.company || '').toLowerCase()}|${(a.title || '').toLowerCase()}`)
  ]);

  const out = [];
  for (const j of jobs) {
    const pair = `${(j.company || '').toLowerCase()}|${(j.title || '').toLowerCase()}`;
    const urlKey = autopilotUrlKey(j.url);
    if (seenIds.has(j.id) || (urlKey && seenUrls.has(urlKey)) || seenPairs.has(pair)) continue;
    seenIds.add(j.id);
    if (urlKey) seenUrls.add(urlKey);
    seenPairs.add(pair);
    out.push(j);
  }
  return out;
}

// Must produce the same string as canonicalUrl() in tracker.js and
// jafCanonicalUrl() in popup.js, or the dedupe above silently stops matching.
const AUTOPILOT_TRACKING_PARAMS = /^(utm_|gclid$|fbclid$|source$|src$|ref$|mcid$|ss$)/i;
function autopilotUrlKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol)) return '';
    url.hash = '';
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    for (const key of [...url.searchParams.keys()]) {
      if (AUTOPILOT_TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
    return url.href;
  } catch (_) {
    return raw.toLowerCase();
  }
}

// ── Ghost-job / scam heuristic (free pre-check, career-ops "Block G") ────────
function ghostHeuristic(job) {
  const reasons = [];
  const desc = (job.description || '');
  const lower = desc.toLowerCase();
  if (desc.length > 0 && desc.length < 250) reasons.push('Very short/vague description');
  if (/(always hiring|evergreen|ongoing recruitment|multiple openings all year)/i.test(lower)) reasons.push('"Always hiring" language');
  if (/(unlimited earning|earn \$\d{3,}\/day|no experience needed.*\$|wire transfer|telegram|whatsapp only)/i.test(lower)) reasons.push('Scam-pattern phrasing');
  if (/(pay.*registration|training fee|starter kit|processing fee)/i.test(lower)) reasons.push('Asks candidate to pay a fee');
  if (!job.location && !job.company) reasons.push('No company or location');
  return { isGhost: reasons.length >= 2, reasons };
}

// ── One full pipeline cycle ─────────────────────────────────────────────────
async function runAutopilotCycle(opts = {}) {
  const cfg = await getAutopilotConfig();
  if (!opts.force && !cfg.enabled) return { skipped: 'disabled' };
  if (cfg.killSwitch) { await apLog('Kill switch on — cycle aborted.'); return { skipped: 'killSwitch' }; }

  const st = await getAutopilotState();
  // A forced run always proceeds; a stale flag (>5 min, e.g. the worker was killed
  // mid-cycle) is ignored so the pipeline can't get permanently stuck.
  const stale = st.running && st.runStartedAt && (Date.now() - st.runStartedAt > 5 * 60 * 1000);
  if (st.running && !opts.force && !stale) return { skipped: 'already-running' };
  await setAutopilotState({ running: true, runStartedAt: Date.now(), lastError: '' });
  await rollDailyCounter();

  const summary = { discovered: 0, queued: 0, scored: 0, dropped: 0, ghost: 0, tailored: 0, autoSubmitted: 0 };

  try {
    const profile = await loadFullProfile();

    // 1–2. Discover + dedupe
    const raw = await discoverAll(cfg);
    summary.discovered = raw.length;
    const fresh = await dedupeJobs(raw);

    for (const job of fresh) {
      // 3. Score (reuse existing ANALYZE_JOB handler)
      try {
        const { data } = await handleAnalyzeJob(profile, `${job.title} at ${job.company}\n\n${job.description}`);
        job.score = data.score;
        job.matchLevel = data.match_level;
        job.matchedKeywords = data.matched_keywords || [];
        job.missingKeywords = data.missing_keywords || [];
        if (data.company && !job.company) job.company = data.company;
        if (data.job_title && !job.title) job.title = data.job_title;
        job.status = 'scored';
        job.scoredAt = Date.now();
        summary.scored++;
      } catch (e) {
        job.log.push({ t: Date.now(), step: 'score', error: e.message });
      }

      // Drop weak matches
      if (typeof job.score === 'number' && job.score < cfg.minScoreToQueue) {
        summary.dropped++;
        continue;
      }

      // 4. Ghost check
      job.ghostFlag = ghostHeuristic(job);
      if (job.ghostFlag.isGhost) {
        summary.ghost++;
        if (cfg.ghostJobFilter) { job.status = 'skipped'; job.log.push({ t: Date.now(), step: 'ghost', reasons: job.ghostFlag.reasons }); await upsertQueueJob(job); continue; }
      }

      // 5. Tailor resume for anything strong enough to auto-submit
      if (typeof job.score === 'number' && job.score >= cfg.autoSubmitThreshold) {
        try {
          const { text } = await handleTailorResume(profile, job.description, 'text');
          job.tailoredResume = text;
          summary.tailored++;
        } catch (e) { job.log.push({ t: Date.now(), step: 'tailor', error: e.message }); }
      }

      // 6. Enqueue as ready for review / submit
      job.status = 'ready';
      await upsertQueueJob(job);
      summary.queued++;

      // 7. Auto-submit strong matches (guardrails enforced inside submitJobGuarded)
      if (cfg.autoSubmit && typeof job.score === 'number' && job.score >= cfg.autoSubmitThreshold
          && !(job.ghostFlag?.isGhost && cfg.ghostJobFilter)) {
        try {
          const r = await submitJobGuarded(job);
          if (r && (r.status === 'submitted' || r.status === 'submitted_unverified')) summary.autoSubmitted++;
        } catch (e) { await apLog(`Auto-submit error: ${e.message}`); }
      }
    }

    await setAutopilotState({ lastRun: Date.now() });
    await apLog(`Cycle done: ${summary.queued} queued of ${summary.discovered} found (${summary.ghost} ghost-flagged, ${summary.tailored} tailored).`);
  } catch (e) {
    await setAutopilotState({ lastError: e.message });
    await apLog(`Cycle error: ${e.message}`);
  } finally {
    await setAutopilotState({ running: false });
  }

  return summary;
}

// ── Alarm scheduling ────────────────────────────────────────────────────────
async function rescheduleAutopilotAlarm(cfg) {
  cfg = cfg || await getAutopilotConfig();
  chrome.alarms.clear(AUTOPILOT_ALARM);
  if (cfg.enabled) {
    chrome.alarms.create(AUTOPILOT_ALARM, { periodInMinutes: Math.max(15, cfg.cycleMinutes || 60) });
  }
}

if (chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === AUTOPILOT_ALARM) runAutopilotCycle();
  });
}

// A fresh service-worker load means no cycle is actually executing (JS state doesn't
// survive worker termination) — clear any stale "running" flag left by a killed worker.
setAutopilotState({ running: false });

// Re-arm the alarm whenever the service worker (re)starts or the extension installs.
chrome.runtime.onStartup?.addListener(() => { setAutopilotState({ running: false }); rescheduleAutopilotAlarm(); });
chrome.runtime.onInstalled?.addListener(() => { setAutopilotState({ running: false }); rescheduleAutopilotAlarm(); });
