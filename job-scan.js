// Careers-site scan engine. Loaded into the background service worker.

const JOB_SCAN_STORAGE_KEY = 'jobScanState';
const JOB_SCAN_ALARM = 'job-scan-resume';
const JOB_SCAN_HARD_CAP = 250;
const JOB_SCAN_RUNNING = new Set();
let JOB_SCAN_PERSIST_QUEUE = Promise.resolve();
const JOB_SCAN_TRANSIENT_RE = /HTTP (?:408|429|5\d\d)|429|rate limit|too many requests|temporar|timeout|network|failed to fetch/i;
const JOB_SCAN_PROFILE_KEYS = [
  'apiKey', 'geminiKey', 'groqKey', 'cerebrasKey', 'openrouterKey', 'deepseekKey',
  'cerebrasModel', 'openrouterModel', 'deepseekModel',
  'aiProvider', 'qualityProvider',
  'resume', 'pdfBase64', 'jobTitle', 'yearsExp', 'location', 'city', 'state',
  'degree', 'major', 'institutionName', 'certNames'
];

function jobScanLocalGet(key) {
  return new Promise(resolve => chrome.storage.local.get(key, value => resolve(value || {})));
}

function jobScanLocalSet(value) {
  return new Promise((resolve, reject) => chrome.storage.local.set(value, () => {
    if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
    else resolve();
  }));
}

function jobScanSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function jobScanError(message, code = '') {
  const error = new Error(message);
  error.code = code;
  return error;
}

function jobScanNormalizeUrl(value) {
  let url;
  try { url = new URL(String(value || '').trim()); }
  catch (_) { throw jobScanError('Enter a valid careers-site URL.', 'invalid_url'); }
  if (!/^https?:$/.test(url.protocol)) throw jobScanError('Only HTTP and HTTPS careers-site URLs are supported.', 'invalid_url');
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|gclid$|fbclid$)/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

function jobScanUrlFilters(value) {
  const url = new URL(value);
  return [...url.searchParams.entries()]
    .filter(([key, item]) => !/^(utm_|gclid$|fbclid$)/i.test(key) && item)
    .map(([key, item]) => `${key}=${item}`)
    .slice(0, 20);
}

function jobScanConfig(input = {}) {
  const retries = Number(input.retries);
  return {
    maxPostings: Math.floor(Math.max(1, Math.min(JOB_SCAN_HARD_CAP, Number(input.maxPostings) || 100))),
    delayMs: Math.floor(Math.max(1000, Math.min(10000, Number(input.delayMs) || 1000))),
    retries: Math.floor(Math.max(0, Math.min(2, Number.isFinite(retries) ? retries : 2))),
    minDescriptionChars: Math.floor(Math.max(300, Math.min(2000, Number(input.minDescriptionChars) || 300))),
    maxDescriptionChars: Math.floor(Math.max(1000, Math.min(20000, Number(input.maxDescriptionChars) || 20000))),
    scoringConcurrency: 1,
    allowListingOnly: Boolean(input.allowListingOnly)
  };
}

function jobScanApiSpec(urlValue) {
  const url = new URL(urlValue);
  const parts = url.pathname.split('/').filter(Boolean);
  if (/^(?:boards|job-boards)\.greenhouse\.io$/i.test(url.hostname) && parts[0]) {
    return { adapter: 'greenhouse', slug: parts[0] };
  }
  if (/^jobs\.lever\.co$/i.test(url.hostname) && parts[0]) {
    return { adapter: 'lever', slug: parts[0] };
  }
  if (/^jobs\.ashbyhq\.com$/i.test(url.hostname) && parts[0]) {
    return { adapter: 'ashby', slug: parts[0] };
  }
  return null;
}

const JOB_SCAN_EIGHTFOLD_PAGE_SIZE = 10;
const JOB_SCAN_EIGHTFOLD_MAX_PAGES = 400;

// Eightfold "PCS" careers sites are white-labelled onto each employer's own
// hostname (jobs.northropgrumman.com, and so on), so unlike Greenhouse, Lever
// and Ashby they cannot be recognised from the URL. Probe the HTML shell for
// the two tenant markers instead: the /gen/js/ef-*.js bundles, and the
// static.vscdn.net i18n override whose filename carries the tenant domain that
// every /api/pcsx/ call requires.
async function jobScanEightfoldSpec(urlValue) {
  const url = new URL(urlValue);
  if (!/\/careers?(?:\/|$)/i.test(url.pathname)) return null;
  let html = '';
  try {
    const response = await fetch(url.href, { credentials: 'omit', redirect: 'follow' });
    if (!response.ok) return null;
    html = (await response.text()).slice(0, 500000);
  } catch (_) {
    return null;
  }
  if (!/\/gen\/js\/ef-[0-9a-f]+\./i.test(html) && !/static\.vscdn\.net/i.test(html)) return null;
  const domain =
    html.match(/i18n_override_([A-Za-z0-9.-]+?)_[a-z]{2}(?:[_-][A-Za-z]+)?_[0-9a-f]+\.js/i)?.[1] ||
    html.match(/["']domain["']\s*:\s*["']([A-Za-z0-9.-]+\.[A-Za-z]{2,})["']/i)?.[1] ||
    '';
  if (!domain) return null;
  return { adapter: 'eightfold', origin: url.origin, domain, sourceUrl: url.href };
}

function jobScanEightfoldSearchUrl(spec, start) {
  const source = new URL(spec.sourceUrl);
  const api = new URL('/api/pcsx/search', spec.origin);
  api.searchParams.set('domain', spec.domain);
  for (const [key, value] of source.searchParams) {
    if (!value) continue;
    if (/^(query|location|sort_by|seniority|hl)$/i.test(key) || /^filter_/i.test(key)) {
      api.searchParams.set(key, value);
    }
  }
  api.searchParams.set('start', String(start));
  return api.href;
}

function jobScanEightfoldJob(position, spec) {
  const positionId = String(position?.id || '').trim();
  const path = position?.positionUrl || (positionId ? `/careers/job/${positionId}` : '');
  let url = '';
  try { url = path ? new URL(path, spec.origin).href : ''; } catch (_) { url = ''; }
  const locations = Array.isArray(position?.standardizedLocations) && position.standardizedLocations.length
    ? position.standardizedLocations
    : (Array.isArray(position?.locations) ? position.locations : []);
  return {
    title: String(position?.name || '').trim(),
    company: '',
    location: locations.filter(Boolean).join(' / '),
    url,
    applyUrl: '',
    requisitionId: String(position?.displayJobId || position?.atsJobId || positionId || ''),
    postedDate: Number.isFinite(position?.postedTs) ? new Date(position.postedTs * 1000).toISOString() : '',
    description: '',
    descriptionSource: '',
    // Descriptions are a separate PCS endpoint. Defer them to the hydration
    // stage so preflight stays a single request and the work stays resumable.
    detailApiUrl: positionId
      ? `${spec.origin}/api/pcsx/position_details?position_id=${encodeURIComponent(positionId)}` +
        `&domain=${encodeURIComponent(spec.domain)}&hl=en`
      : ''
  };
}

// Walks /api/pcsx/search. The endpoint ignores any page-size parameter, so the
// stride is taken from the first page's own length rather than assumed, and the
// walk stops on the reported total, a short page, an empty page, or a page that
// adds nothing new (which is what an ignored `start` would look like).
async function jobScanEightfoldJobs(spec, config, limit) {
  const cap = Math.max(1, Math.min(Number(limit) || config.maxPostings, JOB_SCAN_HARD_CAP + 1));
  const jobs = [];
  const seen = new Set();
  let reportedTotal = null;
  let pageSize = JOB_SCAN_EIGHTFOLD_PAGE_SIZE;
  let pages = 0;
  for (let page = 0; page < JOB_SCAN_EIGHTFOLD_MAX_PAGES; page++) {
    const start = page * pageSize;
    if (reportedTotal !== null && start >= reportedTotal) break;
    if (page) await jobScanSleep(config.delayMs);
    const json = await jobScanFetchJson(jobScanEightfoldSearchUrl(spec, start), config.retries, config.delayMs);
    const data = json?.data || {};
    if (Number.isFinite(data.count)) reportedTotal = data.count;
    const positions = Array.isArray(data.positions) ? data.positions : [];
    pages++;
    if (!positions.length) break;
    if (page === 0) pageSize = positions.length;
    let added = 0;
    for (const position of positions) {
      const job = jobScanEightfoldJob(position, spec);
      const key = job.url || `req:${job.requisitionId}`;
      if (!job.url || !job.title || seen.has(key)) continue;
      seen.add(key);
      jobs.push(job);
      added++;
    }
    if (!added) break;
    if (jobs.length >= cap) break;
    if (positions.length < pageSize) break;
  }
  return { jobs, reportedTotal, pages };
}

function jobScanStripHtml(value) {
  return String(value || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function jobScanCanonicalUrl(value, base) {
  if (!String(value || '').trim()) return '';
  try {
    const url = new URL(value, base);
    if (!/^https?:$/.test(url.protocol)) return '';
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|gclid$|fbclid$|source$|src$|ref$)/i.test(key)) url.searchParams.delete(key);
    }
    url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
    return url.href;
  } catch (_) { return ''; }
}

function jobScanHashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function jobScanNormalizeJob(partial, source) {
  const url = jobScanCanonicalUrl(partial.url || '', source);
  const requisitionId = String(partial.requisitionId || '').trim();
  return {
    id: partial.id || `scan_job_${jobScanHashString(`${requisitionId}|${url}|${partial.title || ''}`)}`,
    title: String(partial.title || '').replace(/\s+/g, ' ').trim(),
    company: String(partial.company || '').replace(/\s+/g, ' ').trim(),
    location: String(partial.location || '').replace(/\s+/g, ' ').trim(),
    url,
    applyUrl: jobScanCanonicalUrl(partial.applyUrl || '', source),
    detailApiUrl: String(partial.detailApiUrl || '').trim(),
    requisitionId,
    postedDate: String(partial.postedDate || '').trim(),
    description: String(partial.description || '').trim().slice(0, 20000),
    descriptionSource: partial.descriptionSource || '',
    status: partial.status || 'discovered',
    score: partial.score ?? null,
    matchLevel: partial.matchLevel || '',
    matchedKeywords: partial.matchedKeywords || [],
    missingKeywords: partial.missingKeywords || [],
    salaryLow: partial.salaryLow ?? null,
    salaryMid: partial.salaryMid ?? null,
    salaryHigh: partial.salaryHigh ?? null,
    salaryNote: partial.salaryNote || '',
    summary: partial.summary || '',
    duplicateUrls: partial.duplicateUrls || [],
    duplicateGroupId: partial.duplicateGroupId || '',
    error: partial.error || '',
    discoveredAt: partial.discoveredAt || Date.now(),
    hydratedAt: partial.hydratedAt || 0,
    scoredAt: partial.scoredAt || 0
  };
}

function jobScanExactKeys(job) {
  const keys = [];
  if (job.url) keys.push(`url:${jobScanCanonicalUrl(job.url)}`);
  if (job.requisitionId) keys.push(`req:${job.requisitionId.toLowerCase()}`);
  return keys;
}

function jobScanMergeJobs(state, incoming) {
  const keyToIndex = new Map();
  state.jobs.forEach((job, index) => jobScanExactKeys(job).forEach(key => keyToIndex.set(key, index)));
  let added = 0;
  for (const partial of incoming) {
    const job = jobScanNormalizeJob(partial, state.normalizedUrl);
    if (!job.url || !job.title) continue;
    const existingIndex = jobScanExactKeys(job).map(key => keyToIndex.get(key)).find(index => index !== undefined);
    if (existingIndex !== undefined) {
      const existing = state.jobs[existingIndex];
      if (job.url && job.url !== existing.url && !existing.duplicateUrls.includes(job.url)) existing.duplicateUrls.push(job.url);
      if (job.description.length > existing.description.length) {
        existing.description = job.description;
        existing.descriptionSource = job.descriptionSource;
      }
      if (!existing.company && job.company) existing.company = job.company;
      if (!existing.location && job.location) existing.location = job.location;
      if (!existing.postedDate && job.postedDate) existing.postedDate = job.postedDate;
      if (!existing.applyUrl && job.applyUrl) existing.applyUrl = job.applyUrl;
      if (!existing.requisitionId && job.requisitionId) existing.requisitionId = job.requisitionId;
      jobScanExactKeys(existing).forEach(key => keyToIndex.set(key, existingIndex));
      continue;
    }
    if (state.jobs.length >= state.config.maxPostings) break;
    state.jobs.push(job);
    const index = state.jobs.length - 1;
    jobScanExactKeys(job).forEach(key => keyToIndex.set(key, index));
    added++;
  }
  return added;
}

function jobScanRecount(state) {
  state.progress = {
    // Usage totals are cumulative counters, not derived from state.jobs, so
    // they must survive a recount rather than being rebuilt from scratch.
    tokensUsed: state.progress?.tokensUsed || 0,
    scoringCalls: state.progress?.scoringCalls || 0,
    costUsd: state.progress?.costUsd || 0,
    costKnown: state.progress?.costKnown !== false,
    pagesDiscovered: state.progress?.pagesDiscovered || 0,
    jobsDiscovered: state.jobs.length,
    jobsHydrated: state.jobs.filter(job => ['ready_to_score', 'scoring', 'scored', 'score_failed'].includes(job.status)).length,
    jobsScored: state.jobs.filter(job => job.status === 'scored').length,
    failures: state.jobs.filter(job => /failed|insufficient|expired|unsupported|not_confirmed/.test(job.status)).length
  };
}

async function getJobScanState() {
  const stored = await jobScanLocalGet(JOB_SCAN_STORAGE_KEY);
  return stored[JOB_SCAN_STORAGE_KEY] || null;
}

function jobScanPersist(state) {
  const write = async () => {
    const current = await getJobScanState();
    if (current?.id !== state.id && Number(current?.createdAt) > Number(state.createdAt)) return state;
    if (current?.id === state.id && ['paused', 'cancelled'].includes(current.status) && state.status === 'running') {
      state.status = current.status;
    }
    state.updatedAt = Date.now();
    jobScanRecount(state);
    await jobScanLocalSet({ [JOB_SCAN_STORAGE_KEY]: state });
    return state;
  };
  JOB_SCAN_PERSIST_QUEUE = JOB_SCAN_PERSIST_QUEUE.then(write, write);
  return JOB_SCAN_PERSIST_QUEUE;
}

async function jobScanControlAllowsRun(state) {
  const current = await getJobScanState();
  if (!current || current.id !== state.id) return false;
  if (current.status !== 'running') {
    state.status = current.status;
    return false;
  }
  return true;
}

function jobScanWaitForTab(tabId, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      if (error) reject(error); else resolve();
    };
    const listener = (updatedId, changeInfo) => {
      if (updatedId === tabId && changeInfo.status === 'complete') finish();
    };
    const timer = setTimeout(() => finish(jobScanError('The page did not finish loading in time.', 'timeout')), timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId, tab => {
      if (chrome.runtime.lastError) finish(new Error(chrome.runtime.lastError.message));
      else if (tab?.status === 'complete') finish();
    });
  });
}

function jobScanCreateTab(url) {
  return new Promise((resolve, reject) => chrome.tabs.create({ url, active: false }, tab => {
    if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
    else resolve(tab);
  }));
}

function jobScanUpdateTab(tabId, url) {
  return new Promise((resolve, reject) => chrome.tabs.update(tabId, { url, active: false }, tab => {
    if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
    else resolve(tab);
  }));
}

function jobScanCloseTab(tabId) {
  if (!tabId) return Promise.resolve();
  return new Promise(resolve => chrome.tabs.remove(tabId, () => {
    void chrome.runtime.lastError;
    resolve();
  }));
}

function jobScanFrames(tabId) {
  return new Promise(resolve => {
    if (!chrome.webNavigation?.getAllFrames) return resolve([{ frameId: 0 }]);
    chrome.webNavigation.getAllFrames({ tabId }, frames => {
      void chrome.runtime.lastError;
      resolve(frames?.length ? frames : [{ frameId: 0 }]);
    });
  });
}

async function jobScanInvokeFrame(tabId, frameId, method, argument) {
  await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    files: ['job-scraper-content.js']
  });
  const [result] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: async (methodName, methodArgument) => {
      const scraper = globalThis.__jafJobScraper;
      if (!scraper || typeof scraper[methodName] !== 'function') throw new Error('Job scraper was not initialized.');
      return scraper[methodName](methodArgument);
    },
    args: [method, argument || {}]
  });
  return result?.result;
}

async function jobScanInvokeAllFrames(tabId, method, argument) {
  const frames = await jobScanFrames(tabId);
  const results = [];
  for (const frame of frames) {
    try {
      const value = await jobScanInvokeFrame(tabId, frame.frameId, method, argument);
      if (value) results.push({ frameId: frame.frameId, value });
    } catch (_) {}
  }
  if (!results.length) throw jobScanError('The extension could not inspect this page.', 'page_inaccessible');
  return results;
}

async function jobScanInspectListing(tabId) {
  const frames = await jobScanInvokeAllFrames(tabId, 'inspectListing');
  const jobs = [];
  let best = frames[0].value;
  let pagination = frames[0];
  for (const frame of frames) {
    jobs.push(...(frame.value.jobs || []));
    if ((frame.value.jobs?.length || 0) > (best.jobs?.length || 0)) {
      best = frame.value;
    }
    if (frame.value.nextUrl || frame.value.nextControl || frame.value.firstPageUrl || frame.value.firstPageControl) pagination = frame;
  }
  return {
    ...best,
    jobs,
    reportedTotal: Math.max(...frames.map(frame => Number(frame.value.reportedTotal) || 0)) || null,
    filters: [...new Set(frames.flatMap(frame => frame.value.filters || []))],
    nextUrl: pagination.value.nextUrl || best.nextUrl || '',
    nextControl: pagination.value.nextControl || best.nextControl || false,
    firstPageUrl: pagination.value.firstPageUrl || best.firstPageUrl || '',
    firstPageControl: pagination.value.firstPageControl || best.firstPageControl || false,
    controlFrameId: pagination.frameId
  };
}

async function jobScanInspectDetail(tabId) {
  const frames = await jobScanInvokeAllFrames(tabId, 'inspectDetail');
  const best = frames
    .map(frame => frame.value)
    .sort((a, b) => (b.description?.length || 0) - (a.description?.length || 0))[0];
  const blocked = frames.map(frame => frame.value.blocked).find(Boolean) || null;
  return {
    ...best,
    blocked: best.blocked || (!best.description ? blocked : null),
    expired: frames.some(frame => frame.value.expired)
  };
}

const JOB_SCAN_LISTING_READY_TIMEOUT_MS = 20000;
const JOB_SCAN_LISTING_POLL_MS = 750;

// Career sites increasingly render their result list client-side, after a data
// XHR that fires well past the load event, and serve the row template in the
// initial markup. A fixed wait races that: inspect too early and the page
// yields nothing — or a half-rendered handful — and the scan reports it as the
// complete result. Poll until the extracted count stops changing instead of
// guessing a delay, and stop as soon as it matches the total the site reports.
async function jobScanInspectListingWhenReady(tabId) {
  const deadline = Date.now() + JOB_SCAN_LISTING_READY_TIMEOUT_MS;
  let inspection = await jobScanInspectListing(tabId);
  let previousCount = -1;
  while (Date.now() < deadline) {
    const count = (inspection.jobs || []).length;
    const total = inspection.reportedTotal;
    const settled = count > 0 && (count === previousCount || (total !== null && count >= total));
    if (settled || inspection.blocked) break;
    previousCount = count;
    await jobScanSleep(JOB_SCAN_LISTING_POLL_MS);
    inspection = await jobScanInspectListing(tabId);
  }
  return inspection;
}

async function jobScanOpenAndInspect(url, mode, existingTabId = null) {
  let tabId = existingTabId;
  if (tabId) await jobScanUpdateTab(tabId, url);
  else tabId = (await jobScanCreateTab(url)).id;
  await jobScanWaitForTab(tabId);
  if (mode === 'listing') {
    await jobScanSleep(600);
    return { tabId, inspection: await jobScanInspectListingWhenReady(tabId) };
  }
  await jobScanSleep(1500);
  return { tabId, inspection: await jobScanInspectDetail(tabId) };
}

async function jobScanFetchJson(url, retries, delayMs) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await jobScanSleep(delayMs * (2 ** attempt));
    try {
      const response = await fetch(url, { credentials: 'omit', redirect: 'follow' });
      if (response.status === 429) throw jobScanError('The careers API returned HTTP 429.', 'rate_limited');
      if (response.status === 401 || response.status === 403) throw jobScanError('The careers API requires authorization.', 'login_required');
      if (!response.ok) throw new Error(`Careers API returned HTTP ${response.status}.`);
      return response.json();
    } catch (error) {
      lastError = error;
      if (attempt >= retries || !JOB_SCAN_TRANSIENT_RE.test(error.message)) throw error;
    }
  }
  throw lastError;
}

async function jobScanApiJobs(spec, config) {
  if (spec.adapter === 'eightfold') {
    return (await jobScanEightfoldJobs(spec, config)).jobs;
  }
  if (spec.adapter === 'greenhouse') {
    const json = await jobScanFetchJson(
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(spec.slug)}/jobs?content=true`,
      config.retries, config.delayMs
    );
    return (json.jobs || []).map(job => ({
      title: job.title,
      company: spec.slug,
      location: job.location?.name,
      url: job.absolute_url,
      applyUrl: job.absolute_url,
      requisitionId: String(job.id || ''),
      postedDate: job.updated_at,
      description: jobScanStripHtml(job.content).slice(0, config.maxDescriptionChars),
      descriptionSource: 'api'
    }));
  }
  if (spec.adapter === 'lever') {
    const jobs = await jobScanFetchJson(
      `https://api.lever.co/v0/postings/${encodeURIComponent(spec.slug)}?mode=json`,
      config.retries, config.delayMs
    );
    return (Array.isArray(jobs) ? jobs : []).map(job => {
      const sections = [
        job.descriptionPlain || job.description,
        ...(job.lists || []).map(list => `${list.text || ''}\n${list.content || ''}`),
        job.additionalPlain || job.additional
      ];
      return {
        title: job.text,
        company: spec.slug,
        location: job.categories?.location,
        url: job.hostedUrl || job.applyUrl,
        applyUrl: job.applyUrl || job.hostedUrl,
        requisitionId: String(job.id || ''),
        postedDate: job.createdAt ? new Date(job.createdAt).toISOString() : '',
        description: jobScanStripHtml(sections.filter(Boolean).join('\n\n')).slice(0, config.maxDescriptionChars),
        descriptionSource: 'api'
      };
    });
  }
  if (spec.adapter === 'ashby') {
    const json = await jobScanFetchJson(
      `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(spec.slug)}`,
      config.retries, config.delayMs
    );
    return (json.jobs || []).map(job => ({
      title: job.title,
      company: spec.slug,
      location: job.location || job.locationName,
      url: job.jobUrl || job.applyUrl,
      applyUrl: job.applyUrl || job.jobUrl,
      requisitionId: String(job.id || job.jobPostingId || ''),
      postedDate: job.publishedAt,
      description: jobScanStripHtml(job.descriptionPlain || job.description).slice(0, config.maxDescriptionChars),
      descriptionSource: 'api'
    }));
  }
  return [];
}

// Greenhouse/Lever/Ashby are identifiable from the hostname alone; Eightfold
// needs one HTML probe. Anything unrecognised falls back to the DOM scanner.
async function jobScanResolveApiSpec(urlValue) {
  const direct = jobScanApiSpec(urlValue);
  if (direct) return direct;
  try { return await jobScanEightfoldSpec(urlValue); }
  catch (_) { return null; }
}

// Preflight must stay cheap. The board-dump adapters already return everything
// in one request, but a paginated adapter reports its total from page one
// instead of walking the whole listing just to count it.
async function jobScanApiPreflight(spec, config) {
  if (spec.adapter === 'eightfold') {
    const json = await jobScanFetchJson(jobScanEightfoldSearchUrl(spec, 0), config.retries, config.delayMs);
    const data = json?.data || {};
    const positions = Array.isArray(data.positions) ? data.positions : [];
    return {
      estimatedTotal: Number.isFinite(data.count) ? data.count : positions.length,
      jobs: positions.map(position => jobScanEightfoldJob(position, spec))
    };
  }
  const jobs = await jobScanApiJobs(spec, config);
  return { estimatedTotal: jobs.length, jobs };
}

async function handleJobScanPreflight(input = {}) {
  const normalizedInput = jobScanNormalizeUrl(input.url);
  const config = jobScanConfig(input.config);
  const apiSpec = await jobScanResolveApiSpec(normalizedInput);
  const providerData = await jobScanLocalGet([
    'qualityProvider', 'aiProvider', 'cerebrasModel', 'openrouterModel', 'deepseekModel'
  ]);
  const provider = providerData.qualityProvider || providerData.aiProvider || 'gemini';
  let normalizedUrl = normalizedInput;
  let platform = apiSpec?.adapter || 'generic';
  let estimatedTotal = null;
  let filters = [];
  let jobs = [];
  let blocked = null;
  let listingSuspect = null;
  let scannerTabId = null;

  try {
    if (apiSpec) {
      const apiPreflight = await jobScanApiPreflight(apiSpec, config);
      jobs = apiPreflight.jobs;
      estimatedTotal = apiPreflight.estimatedTotal;
      filters = jobScanUrlFilters(normalizedInput);
    } else {
      const opened = await jobScanOpenAndInspect(normalizedInput, 'listing');
      scannerTabId = opened.tabId;
      let inspection = opened.inspection;
      if (inspection.firstPageUrl && inspection.firstPageUrl !== inspection.url) {
        const restarted = await jobScanOpenAndInspect(inspection.firstPageUrl, 'listing', scannerTabId);
        inspection = restarted.inspection;
      } else if (inspection.firstPageControl) {
        const clicked = await jobScanInvokeFrame(scannerTabId, inspection.controlFrameId || 0, 'clickFirst', { timeoutMs: 3000 });
        if (clicked?.changed) inspection = await jobScanInspectListingWhenReady(scannerTabId);
      }
      normalizedUrl = inspection.url || normalizedInput;
      platform = inspection.platform || 'generic';
      estimatedTotal = inspection.reportedTotal;
      filters = inspection.filters || [];
      jobs = inspection.jobs || [];
      blocked = inspection.blocked || null;
      listingSuspect = inspection.listingSuspect || null;
    }
  } finally {
    if (scannerTabId) await jobScanCloseTab(scannerTabId);
  }

  const origins = [...new Set(jobs.map(job => {
    try { return new URL(job.url).origin; } catch (_) { return ''; }
  }).filter(Boolean))];
  const inputOrigin = new URL(normalizedUrl).origin;
  if (!origins.includes(inputOrigin)) origins.unshift(inputOrigin);
  const tooMany = estimatedTotal !== null && estimatedTotal > config.maxPostings;
  const exceedsHardCap = estimatedTotal !== null && estimatedTotal > JOB_SCAN_HARD_CAP;

  // Estimate the scoring spend before a single call is made. The per-call
  // average comes from real logged scoring calls once any exist, so the number
  // sharpens with use; a cold log falls back to a flat default and says so.
  const plannedCalls = estimatedTotal === null
    ? config.maxPostings
    : Math.min(estimatedTotal, config.maxPostings, JOB_SCAN_HARD_CAP);
  const scoringModel = {
    claude: 'claude-haiku-4-5', gemini: 'gemini-2.5-flash-lite', groq: 'llama-3.3-70b-versatile',
    cerebras: providerData.cerebrasModel || 'gpt-oss-120b',
    openrouter: providerData.openrouterModel || '',
    deepseek: providerData.deepseekModel || 'deepseek-chat'
  }[provider] || '';
  let usageEstimate = null;
  let budgetCheck = null;
  try {
    const records = await UsageTracking.readLog();
    usageEstimate = UsageTracking.estimateScan(records, plannedCalls, provider, scoringModel);
    const budget = await UsageTracking.getBudget();
    const since = UsageTracking.periodRanges().today;
    const todayRecords = records.filter(record => Number(record.ts) >= since);
    budgetCheck = UsageTracking.evaluateBudget(budget, {
      projected: budget.usageBudgetMetric === 'cost' ? (usageEstimate.costUsd || 0) : usageEstimate.totalTokens,
      scanTokens: 0,
      scanCostUsd: 0,
      todayTokens: todayRecords.reduce((sum, record) => sum + (Number(record.totalTokens) || 0), 0),
      todayCostUsd: todayRecords.reduce((sum, record) => sum + (Number(record.costUsd) || 0), 0)
    });
  } catch (_) {
    usageEstimate = null;
  }

  return {
    inputUrl: normalizedInput,
    normalizedUrl,
    domain: new URL(normalizedUrl).hostname,
    platform,
    apiAdapter: apiSpec?.adapter || '',
    filters,
    estimatedTotal,
    sampleCount: jobs.length,
    requestedCap: config.maxPostings,
    hardCap: JOB_SCAN_HARD_CAP,
    expectedScoringCalls: estimatedTotal === null ? `up to ${config.maxPostings}` : Math.min(estimatedTotal, JOB_SCAN_HARD_CAP),
    provider,
    allowedOrigins: origins,
    requiresLargeConfirmation: tooMany && !exceedsHardCap,
    exceedsHardCap,
    blocked,
    listingSuspect,
    scoringModel,
    usageEstimate,
    budget: budgetCheck
  };
}

async function handleJobScanStart(input = {}) {
  const existing = await getJobScanState();
  if (existing && ['running', 'paused', 'blocked', 'over_budget'].includes(existing.status)) {
    throw jobScanError('A saved scan is still active. Resume or cancel it before starting a new scan.', 'scan_active');
  }
  const config = jobScanConfig(input.config);
  const preflight = await handleJobScanPreflight({ url: input.url, config });
  if (preflight.blocked) throw jobScanError(preflight.blocked.message, preflight.blocked.reason);
  if (preflight.exceedsHardCap) {
    throw jobScanError(`The site reports ${preflight.estimatedTotal} jobs, above the hard cap of ${JOB_SCAN_HARD_CAP}. Narrow the careers-site filters and inspect the URL again.`, 'needs_filter');
  }
  if (preflight.budget?.willExceed && preflight.budget.action === 'block' && !input.confirmBudget) {
    throw jobScanError(`${preflight.budget.message} Raise or disable the budget in Settings, or narrow the site filters.`, 'over_budget');
  }
  if (preflight.requiresLargeConfirmation && !input.confirmLarge) {
    throw jobScanError(`The site reports ${preflight.estimatedTotal} jobs, above the configured cap. Confirm the larger run or narrow the site filters.`, 'needs_confirmation');
  }
  if (preflight.requiresLargeConfirmation && input.confirmLarge) config.maxPostings = preflight.estimatedTotal;

  const state = {
    id: crypto.randomUUID(),
    inputUrl: preflight.inputUrl,
    normalizedUrl: preflight.normalizedUrl,
    domain: preflight.domain,
    platform: preflight.platform,
    apiAdapter: preflight.apiAdapter,
    filters: preflight.filters,
    estimatedTotal: preflight.estimatedTotal,
    listingSuspect: preflight.listingSuspect || null,
    expectedScoringCalls: preflight.expectedScoringCalls,
    provider: preflight.provider,
    allowedOrigins: preflight.allowedOrigins,
    config,
    status: 'running',
    stage: 'discovering',
    blockedUrl: '',
    blockedReason: '',
    error: '',
    jobs: [],
    progress: {
      pagesDiscovered: 0, jobsDiscovered: 0, jobsHydrated: 0, jobsScored: 0, failures: 0,
      tokensUsed: 0, scoringCalls: 0, costUsd: 0, costKnown: true
    },
    usageEstimate: preflight.usageEstimate || null,
    budget: preflight.budget || null,
    budgetStopped: false,
    discoveryComplete: false,
    hydrationComplete: false,
    scoringComplete: false,
    scannerTabId: null,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  await jobScanPersist(state);
  chrome.alarms?.create(JOB_SCAN_ALARM, { periodInMinutes: 1 });
  Promise.resolve().then(() => runJobScan(state.id)).catch(() => {});
  return { started: true, state };
}

async function jobScanDiscover(state) {
  state.stage = 'discovering';
  await jobScanPersist(state);
  const apiSpec = await jobScanResolveApiSpec(state.normalizedUrl);
  if (apiSpec) {
    const jobs = await jobScanApiJobs(apiSpec, state.config);
    if (jobs.length > JOB_SCAN_HARD_CAP) {
      state.status = 'needs_filter';
      state.error = `The API returned ${jobs.length} jobs, above the hard cap of ${JOB_SCAN_HARD_CAP}. Narrow the site filters.`;
      await jobScanPersist(state);
      return false;
    }
    jobScanMergeJobs(state, jobs);
    // A live listing total drifts while the walk runs (a posting can close
    // mid-scan), so once the walk has completed without hitting the cap the
    // number actually discovered is the authoritative total.
    if (state.jobs.length < state.config.maxPostings) state.estimatedTotal = state.jobs.length;
    state.progress.pagesDiscovered = 1;
    state.discoveryComplete = true;
    await jobScanPersist(state);
    return true;
  }

  let tabId = null;
  let pageUrl = state.normalizedUrl;
  let noNewPages = 0;
  let noGrowthScrolls = 0;
  let inspectCurrentPage = '';
  let firstPageChecked = false;
  const visitedUrls = new Set();
  try {
    while (await jobScanControlAllowsRun(state)) {
      const inPlaceMode = inspectCurrentPage;
      inspectCurrentPage = '';
      let inspection;
      if (tabId && inPlaceMode) {
        inspection = await jobScanInspectListingWhenReady(tabId);
      } else {
        const opened = await jobScanOpenAndInspect(pageUrl, 'listing', tabId);
        tabId = opened.tabId;
        state.scannerTabId = tabId;
        await jobScanPersist(state);
        if (!(await jobScanControlAllowsRun(state))) return false;
        inspection = opened.inspection;
      }

      if (!firstPageChecked) {
        firstPageChecked = true;
        if (inspection.firstPageUrl && inspection.firstPageUrl !== inspection.url) {
          pageUrl = inspection.firstPageUrl;
          const restarted = await jobScanOpenAndInspect(pageUrl, 'listing', tabId);
          inspection = restarted.inspection;
          state.normalizedUrl = inspection.url || pageUrl;
        } else if (inspection.firstPageControl) {
          const clicked = await jobScanInvokeFrame(tabId, inspection.controlFrameId || 0, 'clickFirst', { timeoutMs: 3000 });
          if (clicked?.changed) {
            inspection = await jobScanInspectListingWhenReady(tabId);
            pageUrl = inspection.url || pageUrl;
            state.normalizedUrl = pageUrl;
          }
        }
      }

      if (inspection.blocked) {
        state.status = 'blocked';
        state.blockedReason = inspection.blocked.reason;
        state.blockedUrl = inspection.url || pageUrl;
        state.error = inspection.blocked.message;
        await jobScanPersist(state);
        return false;
      }

      if (inspection.reportedTotal !== null) {
        state.estimatedTotal = inspection.reportedTotal;
        if (inspection.reportedTotal > state.config.maxPostings) {
          state.status = 'needs_filter';
          state.error = inspection.reportedTotal > JOB_SCAN_HARD_CAP
            ? `The site reports ${inspection.reportedTotal} jobs, above the scanner's hard cap of ${JOB_SCAN_HARD_CAP}. Narrow the site filters and start a new scan.`
            : `The site reports ${inspection.reportedTotal} jobs, above this run's cap of ${state.config.maxPostings}. Narrow the site filters or start a new scan and explicitly confirm a cap of at least ${inspection.reportedTotal}.`;
          await jobScanPersist(state);
          return false;
        }
      }

      if (state.progress.pagesDiscovered === 0 && inspection.listingSuspect) {
        state.listingSuspect = inspection.listingSuspect;
      }

      const before = state.jobs.length;
      jobScanMergeJobs(state, inspection.jobs || []);
      const added = state.jobs.length - before;
      if (inPlaceMode !== 'scroll') noNewPages = added ? 0 : noNewPages + 1;
      state.progress.pagesDiscovered++;
      pageUrl = inspection.url || pageUrl;
      visitedUrls.add(pageUrl);
      await jobScanPersist(state);

      if (state.estimatedTotal !== null && state.jobs.length >= state.estimatedTotal) break;
      if (noNewPages >= 2) break;
      if (state.jobs.length >= state.config.maxPostings) {
        state.status = 'needs_filter';
        state.error = `The scan reached its cap of ${state.config.maxPostings} before proving the listing was complete. Narrow the site filters.`;
        await jobScanPersist(state);
        return false;
      }

      if (inspection.nextUrl && !visitedUrls.has(inspection.nextUrl)) {
        pageUrl = inspection.nextUrl;
        noGrowthScrolls = 0;
        await jobScanSleep(state.config.delayMs);
        continue;
      }

      if (inspection.nextControl) {
        try {
          const result = await jobScanInvokeFrame(tabId, inspection.controlFrameId || 0, 'clickNext', { timeoutMs: 3000 });
          if (result?.changed) {
            pageUrl = result.url || pageUrl;
            inspectCurrentPage = 'pagination';
            noGrowthScrolls = 0;
            await jobScanSleep(state.config.delayMs);
            continue;
          }
        } catch (_) {}
      }

      const scrollResult = await jobScanInvokeFrame(tabId, inspection.controlFrameId || 0, 'advanceInfiniteScroll', { timeoutMs: 3000 }).catch(() => null);
      if (scrollResult?.changed) {
        inspectCurrentPage = 'scroll';
        noGrowthScrolls = 0;
        await jobScanSleep(state.config.delayMs);
        continue;
      }
      noGrowthScrolls++;
      if (noGrowthScrolls >= 3) break;
      inspectCurrentPage = 'scroll';
      await jobScanSleep(state.config.delayMs);
    }
  } finally {
    state.scannerTabId = null;
    await jobScanCloseTab(tabId);
    await jobScanPersist(state);
  }

  if (state.status !== 'running') return false;
  state.discoveryComplete = true;
  await jobScanPersist(state);
  return true;
}

async function jobScanExtractPdf(url, config) {
  let lastError;
  for (let attempt = 0; attempt <= config.retries; attempt++) {
    if (attempt) await jobScanSleep(config.delayMs * (2 ** attempt));
    try {
      const response = await fetch(url, { credentials: 'include', redirect: 'follow' });
      if (response.status === 429) throw jobScanError('The PDF host returned HTTP 429.', 'rate_limited');
      if (response.status === 401 || response.status === 403) throw jobScanError('The PDF requires a manual sign-in.', 'login_required');
      if (!response.ok) throw jobScanError(`The PDF returned HTTP ${response.status}.`, response.status === 404 ? 'expired' : 'pdf_failed');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > 15 * 1024 * 1024) throw jobScanError('The PDF is larger than the 15 MB scanner limit.', 'unsupported_pdf');
      const headerLength = Math.min(bytes.length, 1024);
      let hasPdfHeader = false;
      for (let index = 0; index <= headerLength - 5; index++) {
        if (
          bytes[index] === 0x25 && bytes[index + 1] === 0x50 &&
          bytes[index + 2] === 0x44 && bytes[index + 3] === 0x46 &&
          bytes[index + 4] === 0x2D
        ) {
          hasPdfHeader = true;
          break;
        }
      }
      if (!hasPdfHeader) throw jobScanError('The linked resource is not a valid PDF job posting.', 'unsupported_pdf');
      if (typeof parsePdfBytesOffscreen !== 'function') throw jobScanError('The local PDF parser is unavailable.', 'unsupported_pdf');
      const text = await parsePdfBytesOffscreen(bytes, config.maxDescriptionChars);
      if (text.length < config.minDescriptionChars) throw jobScanError('The PDF contains insufficient extractable text and may be image-only.', 'unsupported_pdf');
      return text;
    } catch (error) {
      lastError = error;
      if (attempt >= config.retries || !JOB_SCAN_TRANSIENT_RE.test(error.message)) throw error;
    }
  }
  throw lastError;
}

async function jobScanHydrate(state) {
  state.stage = 'hydrating';
  await jobScanPersist(state);
  let tabId = null;
  let lastRequestAt = 0;
  try {
    for (const job of state.jobs) {
      if (!(await jobScanControlAllowsRun(state))) return false;
      if (job.status !== 'discovered') continue;

      if (['api', 'jsonld_detail'].includes(job.descriptionSource) && job.description.length >= state.config.minDescriptionChars) {
        job.description = job.description.slice(0, state.config.maxDescriptionChars);
        job.status = 'ready_to_score';
        job.hydratedAt = Date.now();
        await jobScanPersist(state);
        continue;
      }

      // Adapters that discover postings from a paginated search endpoint carry
      // a per-posting description URL. Fetching it is far cheaper than opening
      // a tab, and falls through to the tab path if it comes back too thin.
      if (job.detailApiUrl) {
        const remainingApiDelay = Math.min(state.config.delayMs, 400) - (Date.now() - lastRequestAt);
        if (remainingApiDelay > 0) await jobScanSleep(remainingApiDelay);
        lastRequestAt = Date.now();
        try {
          const detailJson = await jobScanFetchJson(job.detailApiUrl, state.config.retries, state.config.delayMs);
          const detail = detailJson?.data || {};
          const detailText = jobScanStripHtml(detail.jobDescription || detail.description || '');
          if (detailText.length >= state.config.minDescriptionChars) {
            job.description = detailText.slice(0, state.config.maxDescriptionChars);
            job.descriptionSource = 'api';
            if (!job.applyUrl && detail.publicUrl) job.applyUrl = String(detail.publicUrl);
            job.status = 'ready_to_score';
            job.hydratedAt = Date.now();
            await jobScanPersist(state);
            continue;
          }
        } catch (error) {
          if (['rate_limited', 'login_required'].includes(error.code)) {
            state.status = 'blocked';
            state.blockedReason = error.code;
            state.blockedUrl = job.url;
            state.error = error.message;
            await jobScanPersist(state);
            return false;
          }
        }
      }

      if (/\.pdf(?:$|[?#])/i.test(job.url)) {
        const remainingPdfDelay = state.config.delayMs - (Date.now() - lastRequestAt);
        if (remainingPdfDelay > 0) await jobScanSleep(remainingPdfDelay);
        try {
          job.description = await jobScanExtractPdf(job.url, state.config);
          job.descriptionSource = 'pdf';
          job.status = 'ready_to_score';
          job.hydratedAt = Date.now();
        } catch (error) {
          if (['rate_limited', 'login_required'].includes(error.code)) {
            state.status = 'blocked';
            state.blockedReason = error.code;
            state.blockedUrl = job.url;
            state.error = error.message;
            await jobScanPersist(state);
            return false;
          }
          job.status = error.code || 'unsupported_pdf';
          job.error = error.message;
        } finally {
          lastRequestAt = Date.now();
        }
        await jobScanPersist(state);
        continue;
      }

      const remainingDelay = state.config.delayMs - (Date.now() - lastRequestAt);
      if (remainingDelay > 0) await jobScanSleep(remainingDelay);
      let detail = null;
      let detailError = null;
      for (let attempt = 0; attempt <= state.config.retries; attempt++) {
        try {
          const opened = await jobScanOpenAndInspect(job.url, 'detail', tabId);
          tabId = opened.tabId;
          state.scannerTabId = tabId;
          await jobScanPersist(state);
          if (!(await jobScanControlAllowsRun(state))) return false;
          detail = opened.inspection;
          if (detail.blocked?.reason === 'rate_limited') throw jobScanError(detail.blocked.message, 'rate_limited');
          break;
        } catch (error) {
          detailError = error;
          if (attempt >= state.config.retries || !JOB_SCAN_TRANSIENT_RE.test(error.message)) break;
          await jobScanSleep(state.config.delayMs * (2 ** (attempt + 1)));
        } finally {
          lastRequestAt = Date.now();
        }
      }

      if (detailError && ['rate_limited', 'login_required', 'captcha', 'bot_detection'].includes(detailError.code)) {
        state.status = 'blocked';
        state.blockedReason = detailError.code;
        state.blockedUrl = job.url;
        state.error = detailError.message;
        await jobScanPersist(state);
        return false;
      }

      if (detail?.blocked) {
        state.status = 'blocked';
        state.blockedReason = detail.blocked.reason;
        state.blockedUrl = job.url;
        state.error = detail.blocked.message;
        await jobScanPersist(state);
        return false;
      }
      if (detail?.expired) {
        job.status = 'expired';
        job.error = 'The posting is expired or unavailable.';
        await jobScanPersist(state);
        continue;
      }

      job.title = detail?.title || job.title;
      job.company = detail?.company || job.company;
      job.location = detail?.location || job.location;
      job.requisitionId = detail?.requisitionId || job.requisitionId;
      job.postedDate = detail?.postedDate || job.postedDate;
      job.applyUrl = detail?.applyUrl || job.applyUrl;

      if (detail?.description) {
        job.description = detail.description.slice(0, state.config.maxDescriptionChars);
        job.descriptionSource = detail.descriptionSource || 'detail_dom';
      } else if (detail?.pdfUrl) {
        try {
          job.description = await jobScanExtractPdf(detail.pdfUrl, state.config);
          job.descriptionSource = 'pdf';
        } catch (error) {
          if (['rate_limited', 'login_required'].includes(error.code)) {
            state.status = 'blocked';
            state.blockedReason = error.code;
            state.blockedUrl = detail.pdfUrl;
            state.error = error.message;
            await jobScanPersist(state);
            return false;
          }
          job.status = error.code || 'unsupported_pdf';
          job.error = error.message;
          await jobScanPersist(state);
          continue;
        }
      }

      if (job.description.length >= state.config.minDescriptionChars && job.descriptionSource !== 'listing') {
        job.status = 'ready_to_score';
      } else if (job.description.length >= state.config.minDescriptionChars && state.config.allowListingOnly) {
        job.status = 'ready_to_score';
        job.descriptionSource = 'listing_approved';
      } else if (job.description.length >= state.config.minDescriptionChars) {
        job.status = 'listing_only_needs_approval';
        job.error = 'Only a listing summary was available; scoring was not approved.';
      } else {
        job.status = 'insufficient_description';
        job.error = detailError?.message || 'The posting did not contain a scoreable job description.';
      }
      job.hydratedAt = Date.now();
      await jobScanPersist(state);
    }
  } finally {
    state.scannerTabId = null;
    await jobScanCloseTab(tabId);
    await jobScanPersist(state);
  }
  if (state.status !== 'running') return false;
  state.hydrationComplete = true;
  await jobScanPersist(state);
  return true;
}

function jobScanTokens(value) {
  return new Set(String(value || '').toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').split(/\s+/).filter(token => token.length > 2));
}

function jobScanIdentityText(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function jobScanSimilarity(a, b) {
  const left = jobScanTokens(a);
  const right = jobScanTokens(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  left.forEach(token => { if (right.has(token)) shared++; });
  return shared / (left.size + right.size - shared);
}

function jobScanGroupNearDuplicates(state) {
  for (let i = 0; i < state.jobs.length; i++) {
    const first = state.jobs[i];
    if (first.description.length < state.config.minDescriptionChars) continue;
    for (let j = i + 1; j < state.jobs.length; j++) {
      const second = state.jobs[j];
      if (second.description.length < state.config.minDescriptionChars) continue;
      const sameIdentity = jobScanIdentityText(first.title) === jobScanIdentityText(second.title)
        && jobScanIdentityText(first.company) === jobScanIdentityText(second.company)
        && jobScanIdentityText(first.location) === jobScanIdentityText(second.location);
      if (!sameIdentity || jobScanSimilarity(first.description, second.description) < 0.9) continue;
      const groupId = first.duplicateGroupId || `dup_${jobScanHashString(`${first.id}|${second.id}`)}`;
      first.duplicateGroupId = groupId;
      second.duplicateGroupId = groupId;
    }
  }
}

// Adds one scoring call's usage to the scan's running totals. Cost is summed
// only while every call so far had a known price; one unpriced model marks the
// whole running cost as partial rather than quietly understating it.
function jobScanAddUsage(state, usage) {
  if (!state.progress) state.progress = {};
  const progress = state.progress;
  progress.scoringCalls = (progress.scoringCalls || 0) + 1;
  if (!usage) {
    progress.costKnown = false;
    return;
  }
  progress.tokensUsed = (progress.tokensUsed || 0) + (Number(usage.totalTokens) || 0);
  if (Number.isFinite(usage.costUsd)) progress.costUsd = (progress.costUsd || 0) + usage.costUsd;
  else progress.costKnown = false;
  if (usage.usageMissing) progress.costKnown = false;
}

// Checked between postings, never mid-call, so a scan that hits its budget
// stops on a clean boundary with everything scored so far kept.
async function jobScanBudgetExceeded(state) {
  try {
    const budget = await UsageTracking.getBudget();
    if (!budget.usageBudgetEnabled) return null;
    const progress = state.progress || {};
    let todayTokens = 0;
    let todayCostUsd = 0;
    if (budget.usageBudgetScope === 'daily') {
      const since = UsageTracking.periodRanges().today;
      const records = (await UsageTracking.readLog()).filter(record => Number(record.ts) >= since);
      todayTokens = records.reduce((sum, record) => sum + (Number(record.totalTokens) || 0), 0);
      todayCostUsd = records.reduce((sum, record) => sum + (Number(record.costUsd) || 0), 0);
    }
    const result = UsageTracking.evaluateBudget(budget, {
      projected: 0,
      scanTokens: progress.tokensUsed || 0,
      scanCostUsd: progress.costUsd || 0,
      todayTokens,
      todayCostUsd
    });
    return result?.exceeded ? result : null;
  } catch (_) {
    return null;
  }
}

async function jobScanScore(state) {
  state.stage = 'scoring';
  state.jobs.forEach(job => {
    if (job.status === 'scoring') job.status = 'ready_to_score';
  });
  jobScanGroupNearDuplicates(state);
  await jobScanPersist(state);
  const storedProfile = await jobScanLocalGet(JOB_SCAN_PROFILE_KEYS);
  const profile = {};
  JOB_SCAN_PROFILE_KEYS.forEach(key => { if (storedProfile[key] !== undefined) profile[key] = storedProfile[key]; });
  const scoreableJobs = state.jobs.some(job => job.status === 'ready_to_score');
  if (scoreableJobs) {
    const provider = profile.qualityProvider || profile.aiProvider || 'gemini';
    const providerKey = {
      claude: profile.apiKey,
      gemini: profile.geminiKey,
      groq: profile.groqKey,
      cerebras: profile.cerebrasKey,
      openrouter: profile.openrouterKey,
      deepseek: profile.deepseekKey
    }[provider];
    if (!providerKey) throw new Error(`No API key is configured for the ${provider} scoring provider.`);
    profile.resume = await resolveScoringResumeText(profile);
    profile.resumeSource = 'text';   // score every job against this one extracted text
    delete profile.pdfBase64;
  }

  for (const job of state.jobs) {
    if (!(await jobScanControlAllowsRun(state))) return false;
    if (job.status !== 'ready_to_score') continue;
    const overBudget = await jobScanBudgetExceeded(state);
    if (overBudget) {
      state.status = 'over_budget';
      state.stage = 'scoring';
      state.budgetStopped = true;
      state.error = `${overBudget.stopMessage} Postings scored before the stop are kept.`;
      await jobScanPersist(state);
      return false;
    }
    job.status = 'scoring';
    await jobScanPersist(state);
    let lastError;
    for (let attempt = 0; attempt <= state.config.retries; attempt++) {
      try {
        const result = await handleAnalyzeJob(
          profile,
          `${job.title}${job.company ? ` at ${job.company}` : ''}\n\n${job.description}`,
          'batch-scan'
        );
        jobScanAddUsage(state, result.usage);
        const data = result.data;
        job.score = data.score;
        job.matchLevel = data.match_level;
        job.matchedKeywords = data.matched_keywords;
        job.missingKeywords = data.missing_keywords;
        job.salaryLow = data.salary_low;
        job.salaryMid = data.salary_mid;
        job.salaryHigh = data.salary_high;
        job.salaryNote = data.salary_note;
        job.company = job.company || data.company;
        job.title = job.title || data.job_title;
        job.summary = data.summary;
        job.status = 'scored';
        job.scoredAt = Date.now();
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        if (attempt >= state.config.retries || !JOB_SCAN_TRANSIENT_RE.test(error.message)) break;
        await jobScanSleep(state.config.delayMs * (2 ** (attempt + 1)));
      }
    }
    if (lastError) {
      job.status = 'score_failed';
      job.error = lastError.message;
    }
    await jobScanPersist(state);
    await jobScanSleep(state.config.delayMs);
  }
  if (state.status !== 'running') return false;
  state.scoringComplete = true;
  await jobScanPersist(state);
  return true;
}

async function runJobScan(scanId) {
  if (JOB_SCAN_RUNNING.has(scanId)) return;
  JOB_SCAN_RUNNING.add(scanId);
  try {
    const state = await getJobScanState();
    if (!state || state.id !== scanId || state.status !== 'running') return;
    if (state.scannerTabId) {
      await jobScanCloseTab(state.scannerTabId);
      state.scannerTabId = null;
      await jobScanPersist(state);
    }
    if (!state.discoveryComplete && !(await jobScanDiscover(state))) return;
    if (!state.hydrationComplete && !(await jobScanHydrate(state))) return;
    if (!state.scoringComplete && !(await jobScanScore(state))) return;
    state.status = 'complete';
    state.stage = 'complete';
    state.completedAt = Date.now();
    await jobScanPersist(state);
    chrome.alarms?.clear(JOB_SCAN_ALARM);
  } catch (error) {
    const state = await getJobScanState();
    if (state?.id === scanId && state.status === 'running') {
      state.status = error.code === 'needs_filter' ? 'needs_filter' : 'error';
      state.error = error.message;
      await jobScanPersist(state);
    }
  } finally {
    const current = await getJobScanState().catch(() => null);
    if (current?.id === scanId && current.status !== 'running') chrome.alarms?.clear(JOB_SCAN_ALARM);
    JOB_SCAN_RUNNING.delete(scanId);
  }
}

async function pauseJobScan() {
  const state = await getJobScanState();
  if (!state) return null;
  state.status = 'paused';
  state.stage = state.stage || 'paused';
  const tabId = state.scannerTabId;
  state.scannerTabId = null;
  await jobScanPersist(state);
  await jobScanCloseTab(tabId);
  chrome.alarms?.clear(JOB_SCAN_ALARM);
  return state;
}

async function resumeJobScan() {
  let state = await getJobScanState();
  if (!state) throw new Error('No saved scan is available to resume.');
  if (['complete', 'cancelled'].includes(state.status)) throw new Error(`A ${state.status} scan cannot be resumed.`);
  for (let attempt = 0; attempt < 100 && JOB_SCAN_RUNNING.has(state.id); attempt++) {
    await jobScanSleep(100);
  }
  if (JOB_SCAN_RUNNING.has(state.id)) throw new Error('The previous scan operation is still stopping. Try Resume again in a moment.');
  state = await getJobScanState();
  if (!state) throw new Error('No saved scan is available to resume.');
  state.status = 'running';
  state.error = '';
  state.blockedReason = '';
  state.blockedUrl = '';
  // Cleared so the banner goes away; if the budget is still exceeded the
  // scoring loop stops again on the next posting boundary.
  state.budgetStopped = false;
  await jobScanPersist(state);
  chrome.alarms?.create(JOB_SCAN_ALARM, { periodInMinutes: 1 });
  Promise.resolve().then(() => runJobScan(state.id)).catch(() => {});
  return state;
}

async function cancelJobScan() {
  const state = await getJobScanState();
  if (!state) return null;
  state.status = 'cancelled';
  state.stage = 'cancelled';
  const tabId = state.scannerTabId;
  state.scannerTabId = null;
  await jobScanPersist(state);
  await jobScanCloseTab(tabId);
  chrome.alarms?.clear(JOB_SCAN_ALARM);
  return state;
}

chrome.alarms?.onAlarm.addListener(alarm => {
  if (alarm.name !== JOB_SCAN_ALARM) return;
  getJobScanState().then(state => {
    if (state?.status === 'running') runJobScan(state.id).catch(() => {});
  });
});

setTimeout(() => {
  getJobScanState().then(state => {
    if (state?.status === 'running') {
      chrome.alarms?.create(JOB_SCAN_ALARM, { periodInMinutes: 1 });
      runJobScan(state.id).catch(() => {});
    }
  });
}, 0);
