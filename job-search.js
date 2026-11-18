const ui = Object.fromEntries([
  'scanUrl', 'postingCap', 'delayMs', 'retries', 'allowListingOnly', 'inspectBtn',
  'openUrlBtn',
  'notice', 'preflightSummary', 'pfDomain', 'pfPlatform', 'pfTotal', 'pfProvider',
  'pfUrl', 'pfCap', 'pfCalls', 'pfTokens', 'pfCost', 'pfFilters', 'pfOrigins', 'preflightWarnings',
  'largeConfirmWrap', 'largeConfirm', 'suspectConfirmWrap', 'suspectConfirm',
  'startBtn', 'scanCard', 'pagesCount',
  'discoveredCount', 'hydratedCount', 'scoredCount', 'failureCount',
  'tokensCount', 'costCount', 'progressFill',
  'scanUsage', 'scanStatus', 'pauseBtn', 'resumeBtn', 'cancelBtn', 'exportBtn', 'minScore',
  'blockedPageBtn', 'titleFilter', 'locationFilter', 'statusFilter', 'resultsBody', 'emptyResults'
].map(id => [id, document.getElementById(id)]));

let preflight = null;
let scanState = null;
let sortKey = 'score';
let sortDirection = -1;
let pollTimer = null;

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(response || {});
    });
  });
}

function setNotice(message = '', type = 'info') {
  ui.notice.textContent = message;
  ui.notice.className = message ? type : '';
}

function currentConfig() {
  return {
    maxPostings: Number(ui.postingCap.value) || 100,
    delayMs: Number(ui.delayMs.value) || 1000,
    retries: Number(ui.retries.value),
    minDescriptionChars: 300,
    maxDescriptionChars: 20000,
    scoringConcurrency: 1,
    allowListingOnly: ui.allowListingOnly.checked
  };
}

function displayValue(value, fallback = 'Not available') {
  if (Array.isArray(value)) return value.length ? value.join(', ') : fallback;
  return value === null || value === undefined || value === '' ? fallback : String(value);
}

const formatTokens = value => Math.round(Number(value) || 0).toLocaleString();
const formatCost = (value, known = true) => {
  if (!Number.isFinite(value)) return 'No price data for this model';
  const amount = value < 0.01 && value > 0 ? value.toFixed(4) : value.toFixed(2);
  return `${known ? '~' : '≥'}$${amount}`;
};

function startShouldBeDisabled(data) {
  if (!data) return true;
  if (data.blocked || data.exceedsHardCap) return true;
  if (data.requiresLargeConfirmation && !ui.largeConfirm.checked) return true;
  if (data.listingSuspect && !ui.suspectConfirm.checked) return true;
  // A hard budget block is a settings change, not something to click past here.
  if (data.budget?.willExceed && data.budget.action === 'block') return true;
  return false;
}

function renderPreflight(data) {
  preflight = data;
  ui.preflightSummary.hidden = false;
  ui.pfDomain.textContent = displayValue(data.domain);
  ui.pfPlatform.textContent = data.apiAdapter ? `${data.platform} public API` : displayValue(data.platform);
  ui.pfTotal.textContent = data.estimatedTotal === null
    ? `Unknown (${data.sampleCount} found on sample page)`
    : String(data.estimatedTotal);
  ui.pfProvider.textContent = displayValue(data.provider);
  ui.pfUrl.textContent = displayValue(data.normalizedUrl);
  ui.pfCap.textContent = `${data.requestedCap} (hard cap ${data.hardCap})`;
  ui.pfCalls.textContent = displayValue(data.expectedScoringCalls);
  const estimate = data.usageEstimate;
  ui.pfTokens.textContent = estimate
    ? `~${formatTokens(estimate.totalTokens)} (~${formatTokens(estimate.tokensPerCall)}/call, `
      + `${estimate.basis === 'history' ? `averaged from your last ${estimate.sample} scoring calls` : 'default estimate — no scoring history yet'})`
    : 'Unavailable';
  ui.pfCost.textContent = estimate ? formatCost(estimate.costUsd) : 'Unavailable';
  ui.pfFilters.textContent = displayValue(data.filters, 'None visible');
  ui.pfOrigins.textContent = displayValue(data.allowedOrigins);
  const warnings = [];
  if (data.blocked) warnings.push(data.blocked.message);
  if (data.exceedsHardCap) warnings.push(`This site reports more than the hard cap of ${data.hardCap}. Narrow the filters before starting.`);
  if (data.requiresLargeConfirmation) warnings.push('The estimated posting count exceeds the selected cap. Explicit confirmation is required.');
  if (data.estimatedTotal === null) warnings.push('The site did not report a total. The scan will stop and ask for narrower filters if it reaches the cap before proving completion.');
  if (data.listingSuspect) warnings.push(data.listingSuspect.message);
  if (data.budget?.willExceed) {
    warnings.push(data.budget.action === 'block'
      ? `${data.budget.message} Raise or disable the budget in Settings before starting.`
      : `${data.budget.message} The scan will stop on a posting boundary once the budget is reached.`);
  }
  ui.preflightWarnings.textContent = warnings.join(' ');
  ui.largeConfirmWrap.hidden = !data.requiresLargeConfirmation;
  ui.largeConfirm.checked = false;
  // A page that looks like a list but yielded almost nothing is a detection
  // failure, not a one-posting site: make the user look before scanning,
  // rather than silently reporting the single result as the complete listing.
  ui.suspectConfirmWrap.hidden = !data.listingSuspect;
  ui.suspectConfirm.checked = false;
  ui.startBtn.disabled = startShouldBeDisabled(data);
}

function invalidatePreflight() {
  if (!preflight) return;
  preflight = null;
  ui.preflightSummary.hidden = true;
  setNotice('Scan settings changed. Inspect the URL again before starting.', 'info');
}

// Site access is optional (v1.58): ask for the scanned site's origins inside
// the click, before the worker fetches anything from them.
function requestOrigins(urls) {
  const origins = [...new Set([].concat(urls || []).map(u => { try { return new URL(u).origin + '/*'; } catch (_) { return ''; } }).filter(o => /^https?:/.test(o)))];
  if (!origins.length) return Promise.resolve(true);
  return chrome.permissions.request({ origins }).catch(() => false);
}
const SITE_DENIED = 'Site access was not allowed. Allow it when Chrome asks, or turn on "Allow on all sites" in Settings → Site access.';

async function inspectUrl() {
  if (!(await requestOrigins([ui.scanUrl.value]))) { setNotice(SITE_DENIED, 'error'); return; }
  setNotice('Inspecting the listing page and detecting its adapter...', 'info');
  ui.inspectBtn.disabled = true;
  ui.startBtn.disabled = true;
  try {
    const response = await sendMessage({ type: 'JOB_SCAN_PREFLIGHT', url: ui.scanUrl.value, config: currentConfig() });
    if (response.error) throw new Error(response.error);
    renderPreflight(response);
    setNotice('Inspection complete. Review the exact domain, filters, cap, and AI-call estimate before starting.', 'success');
  } catch (error) {
    preflight = null;
    ui.preflightSummary.hidden = true;
    setNotice(error.message, 'error');
  } finally {
    ui.inspectBtn.disabled = false;
  }
}

async function startScan() {
  if (!preflight) return;
  if (!(await requestOrigins([preflight.normalizedUrl, ...(preflight.allowedOrigins || [])]))) { setNotice(SITE_DENIED, 'error'); return; }
  setNotice('Starting the persisted scan...', 'info');
  ui.startBtn.disabled = true;
  try {
    const response = await sendMessage({
      type: 'JOB_SCAN_START',
      url: preflight.normalizedUrl,
      config: currentConfig(),
      confirmLarge: ui.largeConfirm.checked
    });
    if (response.error) throw new Error(response.error);
    scanState = response.state;
    renderState();
    startPolling();
    setNotice('Scan started.', 'success');
  } catch (error) {
    setNotice(error.message, 'error');
    ui.startBtn.disabled = false;
  }
}

function terminalStatus(status) {
  return ['complete', 'cancelled', 'error', 'blocked', 'needs_filter', 'over_budget'].includes(status);
}

function progressPercent(state) {
  const progress = state.progress || {};
  const target = Math.max(1, Number(state.estimatedTotal) || Number(state.config?.maxPostings) || progress.jobsDiscovered || 1);
  if (state.status === 'complete') return 100;
  if (state.stage === 'discovering') return Math.min(30, (progress.jobsDiscovered / target) * 30);
  if (state.stage === 'hydrating') return 30 + Math.min(35, (progress.jobsHydrated / Math.max(1, progress.jobsDiscovered)) * 35);
  if (state.stage === 'scoring') return 65 + Math.min(34, (progress.jobsScored / Math.max(1, progress.jobsDiscovered)) * 34);
  return 0;
}

function renderState() {
  if (!scanState) return;
  const progress = scanState.progress || {};
  ui.scanCard.hidden = false;
  ui.pagesCount.textContent = progress.pagesDiscovered || 0;
  ui.discoveredCount.textContent = progress.jobsDiscovered || 0;
  ui.hydratedCount.textContent = progress.jobsHydrated || 0;
  ui.scoredCount.textContent = progress.jobsScored || 0;
  ui.failureCount.textContent = progress.failures || 0;
  ui.tokensCount.textContent = formatTokens(progress.tokensUsed);
  ui.costCount.textContent = Number.isFinite(progress.costUsd) && progress.costUsd > 0
    ? formatCost(progress.costUsd, progress.costKnown !== false)
    : '—';
  ui.progressFill.style.width = `${progressPercent(scanState)}%`;

  // Live spend readout so a scan that is getting expensive is visible while it
  // runs, not only after it finishes.
  const scored = progress.jobsScored || 0;
  const target = Number(scanState.estimatedTotal) || progress.jobsDiscovered || 0;
  if (progress.scoringCalls) {
    let usageLine = `Scored ${scored}${target ? `/${target}` : ''} jobs — ~${formatTokens(progress.tokensUsed)} tokens used so far`;
    if (Number.isFinite(progress.costUsd) && progress.costUsd > 0) {
      usageLine += ` (${formatCost(progress.costUsd, progress.costKnown !== false)})`;
    }
    if (progress.costKnown === false) usageLine += ' — cost partial: some calls had no price data';
    ui.scanUsage.textContent = usageLine;
  } else {
    ui.scanUsage.textContent = '';
  }

  let statusText = `${scanState.status}: ${scanState.stage}`;
  if (scanState.error) statusText += ` - ${scanState.error}`;
  if (scanState.blockedUrl) statusText += ` Blocked URL: ${scanState.blockedUrl}`;
  ui.scanStatus.textContent = statusText;
  ui.pauseBtn.disabled = scanState.status !== 'running';
  ui.resumeBtn.disabled = !['paused', 'blocked', 'error', 'over_budget'].includes(scanState.status);
  ui.cancelBtn.disabled = ['complete', 'cancelled'].includes(scanState.status);
  ui.blockedPageBtn.hidden = !scanState.blockedUrl;
  ui.exportBtn.disabled = !(scanState.jobs || []).length;
  const knownStatuses = new Set([...ui.statusFilter.options].map(option => option.value));
  for (const status of new Set((scanState.jobs || []).map(job => job.status).filter(Boolean))) {
    if (knownStatuses.has(status)) continue;
    const option = document.createElement('option');
    option.value = status;
    option.textContent = status.replace(/_/g, ' ');
    ui.statusFilter.appendChild(option);
  }
  renderResults();
}

function normalizedFilter(value) {
  return String(value || '').trim().toLowerCase();
}

function filteredJobs() {
  const minScore = Math.max(0, Number(ui.minScore.value) || 0);
  const title = normalizedFilter(ui.titleFilter.value);
  const location = normalizedFilter(ui.locationFilter.value);
  const status = ui.statusFilter.value;
  const jobs = (scanState?.jobs || []).filter(job => {
    if (job.score !== null && Number(job.score) < minScore) return false;
    if (job.score === null && minScore > 0) return false;
    if (title && !normalizedFilter(job.title).includes(title)) return false;
    if (location && !normalizedFilter(job.location).includes(location)) return false;
    if (status && job.status !== status) return false;
    return true;
  });
  return jobs.sort((left, right) => {
    const a = left[sortKey] ?? (sortKey === 'score' ? -1 : '');
    const b = right[sortKey] ?? (sortKey === 'score' ? -1 : '');
    const value = typeof a === 'number' && typeof b === 'number'
      ? a - b
      : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
    return value * sortDirection;
  });
}

function chip(text, missing = false) {
  const element = document.createElement('span');
  element.className = `chip${missing ? ' missing' : ''}`;
  element.textContent = text;
  element.title = text;
  return element;
}

function addCell(row, text, className = '') {
  const cell = row.insertCell();
  if (className) cell.className = className;
  cell.textContent = text;
  return cell;
}

function scoreClass(score) {
  if (score >= 80) return 'high';
  if (score >= 65) return 'mid';
  return 'low';
}

function renderResults() {
  const jobs = filteredJobs();
  ui.resultsBody.replaceChildren();
  ui.emptyResults.style.display = jobs.length ? 'none' : 'block';
  ui.emptyResults.textContent = scanState?.jobs?.length ? 'No jobs match the current filters.' : 'No scan results yet.';
  for (const job of jobs) {
    const row = ui.resultsBody.insertRow();
    const score = job.score === null || job.score === undefined ? '-' : String(job.score);
    addCell(row, score, `score ${job.score === null ? '' : scoreClass(job.score)}`);
    const titleCell = addCell(row, job.title || 'Untitled');
    if (job.summary) {
      const summary = document.createElement('div');
      summary.className = 'muted';
      summary.textContent = job.summary;
      titleCell.appendChild(summary);
    }
    if (job.duplicateGroupId) {
      const duplicate = document.createElement('div');
      duplicate.className = 'muted';
      duplicate.textContent = `Near-duplicate group: ${job.duplicateGroupId}`;
      titleCell.appendChild(duplicate);
    }
    addCell(row, job.company || '-');
    addCell(row, job.location || '-');
    addCell(row, job.postedDate || '-');
    const keywordCell = row.insertCell();
    const matched = document.createElement('div');
    matched.className = 'chips';
    (job.matchedKeywords || []).forEach(value => matched.appendChild(chip(value)));
    const missing = document.createElement('div');
    missing.className = 'chips';
    (job.missingKeywords || []).forEach(value => missing.appendChild(chip(value, true)));
    keywordCell.append(matched, missing);
    const statusCell = addCell(row, job.status || '-');
    if (job.error) {
      const error = document.createElement('div');
      error.className = 'muted';
      error.textContent = job.error;
      statusCell.appendChild(error);
    }
    const actionCell = row.insertCell();
    const actions = document.createElement('div');
    actions.className = 'row-actions';
    const openButton = document.createElement('button');
    openButton.type = 'button';
    openButton.textContent = 'Open job';
    openButton.disabled = !job.url;
    openButton.addEventListener('click', () => openJob(job, false));
    const fillButton = document.createElement('button');
    fillButton.type = 'button';
    fillButton.textContent = 'Open and auto-fill';
    fillButton.disabled = !job.url || job.status !== 'scored';
    fillButton.addEventListener('click', () => openJob(job, true));
    actions.append(openButton, fillButton);
    actionCell.appendChild(actions);
  }
}

function waitForTab(tabId, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (error) reject(error); else resolve();
    };
    const onUpdated = (updatedId, info) => {
      if (updatedId === tabId && info.status === 'complete') done();
    };
    const timer = setTimeout(() => done(new Error('The job page did not finish loading.')), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId, tab => {
      if (chrome.runtime.lastError) done(new Error(chrome.runtime.lastError.message));
      else if (tab?.status === 'complete') done();
    });
  });
}

async function openJob(job, autoFill) {
  try {
    if (autoFill) {
      await chrome.storage.local.set({
        savedTailorDesc: job.description,
        savedJobDesc: job.description,
        savedCoverDesc: job.description
      });
    }
    // Open the side panel FIRST, while the click that started this is still a
    // live user gesture. chrome.sidePanel.open() requires one, and the
    // `await waitForTab()` below is long enough to lose it — opening after
    // that await fails with "must be called in response to a user gesture".
    //
    // This replaces chrome.action.openPopup(), which stopped existing as an
    // option the moment default_popup left the manifest: with no popup
    // declared there is nothing for it to open.
    let panelOpened = false;
    if (autoFill) {
      try {
        const win = await chrome.windows.getCurrent();
        await chrome.sidePanel.open({ windowId: win.id });
        panelOpened = true;
      } catch (_) { /* fall back to the notice below */ }
    }

    const targetUrl = autoFill && job.applyUrl ? job.applyUrl : job.url;
    const tab = await chrome.tabs.create({ url: targetUrl, active: true });
    if (!autoFill) return;
    await waitForTab(tab.id);
    await chrome.storage.session.set({
      jobScanPendingAutofill: { tabId: tab.id, jobId: job.id, expiresAt: Date.now() + 5 * 60 * 1000 }
    });
    // The panel is already mounted and watching for tab changes, so arriving
    // at the new tab is what triggers the pending autofill — no reopen needed.
    if (!panelOpened) {
      setNotice('The job page is open. Click the extension icon once to open the panel and continue auto-fill.', 'info');
    }
  } catch (error) {
    setNotice(error.message, 'error');
  }
}

function csvValue(value) {
  const text = Array.isArray(value) ? value.join('; ') : String(value ?? '');
  const safeText = /^[\t ]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
}

function exportCsv() {
  if (!scanState?.jobs?.length) return;
  const columns = [
    ['score', 'Score'], ['matchLevel', 'Match Level'], ['title', 'Title'], ['company', 'Company'],
    ['location', 'Location'], ['postedDate', 'Posted Date'], ['status', 'Status'], ['url', 'URL'],
    ['applyUrl', 'Application URL'],
    ['requisitionId', 'Requisition ID'], ['duplicateGroupId', 'Near-Duplicate Group'],
    ['matchedKeywords', 'Matched Keywords'], ['missingKeywords', 'Missing Keywords'], ['error', 'Error']
  ];
  const rows = [columns.map(column => csvValue(column[1])).join(',')];
  for (const job of scanState.jobs) rows.push(columns.map(column => csvValue(job[column[0]])).join(','));
  const url = URL.createObjectURL(new Blob([rows.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `job-scan-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function updateScan(command) {
  try {
    const response = await sendMessage({ type: `JOB_SCAN_${command.toUpperCase()}` });
    if (response.error) throw new Error(response.error);
    scanState = response.state;
    renderState();
    if (command === 'resume') startPolling();
  } catch (error) {
    setNotice(error.message, 'error');
  }
}

async function pollState() {
  try {
    const response = await sendMessage({ type: 'JOB_SCAN_GET_STATE' });
    if (response.error) throw new Error(response.error);
    if (response.state) {
      scanState = response.state;
      renderState();
      if (terminalStatus(scanState.status) || scanState.status === 'paused') stopPolling();
    }
  } catch (error) {
    setNotice(error.message, 'error');
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(pollState, 1500);
  pollState();
}

function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

ui.inspectBtn.addEventListener('click', inspectUrl);
ui.openUrlBtn.addEventListener('click', () => {
  try {
    const url = new URL(ui.scanUrl.value);
    if (!/^https?:$/.test(url.protocol)) throw new Error('Only HTTP and HTTPS URLs are supported.');
    chrome.tabs.create({ url: url.href, active: true });
  } catch (_) {
    setNotice('Enter a valid HTTP or HTTPS careers-site URL first.', 'error');
  }
});
ui.startBtn.addEventListener('click', startScan);
[ui.scanUrl, ui.postingCap, ui.delayMs, ui.retries, ui.allowListingOnly]
  .forEach(element => element.addEventListener('input', invalidatePreflight));
ui.suspectConfirm.addEventListener('change', () => {
  ui.startBtn.disabled = startShouldBeDisabled(preflight);
});

ui.largeConfirm.addEventListener('change', () => {
  ui.startBtn.disabled = startShouldBeDisabled(preflight);
  if (preflight?.requiresLargeConfirmation) {
    ui.pfCap.textContent = ui.largeConfirm.checked
      ? `${preflight.estimatedTotal} confirmed (hard cap ${preflight.hardCap})`
      : `${preflight.requestedCap} (hard cap ${preflight.hardCap})`;
  }
});
ui.pauseBtn.addEventListener('click', () => updateScan('pause'));
ui.resumeBtn.addEventListener('click', () => updateScan('resume'));
ui.cancelBtn.addEventListener('click', () => updateScan('cancel'));
ui.blockedPageBtn.addEventListener('click', () => {
  if (scanState?.blockedUrl) chrome.tabs.create({ url: scanState.blockedUrl, active: true });
});
ui.exportBtn.addEventListener('click', exportCsv);
[ui.minScore, ui.titleFilter, ui.locationFilter, ui.statusFilter].forEach(element => element.addEventListener('input', renderResults));
document.querySelectorAll('[data-sort]').forEach(button => button.addEventListener('click', () => {
  const nextKey = button.dataset.sort;
  if (sortKey === nextKey) sortDirection *= -1;
  else { sortKey = nextKey; sortDirection = nextKey === 'score' ? -1 : 1; }
  renderResults();
}));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.jobScanState?.newValue) return;
  scanState = changes.jobScanState.newValue;
  renderState();
});

const urlFromQuery = new URLSearchParams(location.search).get('url');
if (urlFromQuery) ui.scanUrl.value = urlFromQuery;
pollState().then(() => {
  if (scanState?.status === 'running') startPolling();
});
