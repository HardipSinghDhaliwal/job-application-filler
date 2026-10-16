// panel-context.js — keeps the side panel pointed at the right page.
//
// A popup was mounted fresh on every open, so "the active tab" was whatever
// you were looking at one moment ago and every load-time initializer ran again.
// A side panel is mounted once and stays for hours while you move between tabs
// and windows, which breaks that assumption in two directions:
//
//   1. Anything read at mount goes stale (the resume filename, the grabbed job
//      description, the provider pill).
//   2. State from one tab is silently displayed while you look at another. You
//      grab a description on tab A, switch to tab B, and the panel still shows
//      tab A's text with nothing saying so.
//
// (1) is fixed by re-running those initializers on tab change. (2) is fixed by
// telling the truth: a header that always names the page the panel is aimed at.
//
// Everything here is additive. Click handlers keep querying the active tab at
// click time, which was already correct — a click resolves the tab it happens
// on, whether it came from a popup or a panel.

(() => {
  if (globalThis.JafPanel) return;

  const listeners = [];        // fn(tab) — run whenever the target page changes
  let current = null;          // last tab we reported
  let debounce = null;

  const isWebPage = (url) => /^https?:/i.test(url || '');

  // Cheap, synchronous guess at whether this looks like a job posting. The real
  // detection is inspectDetail() in job-scraper-content.js, which needs script
  // injection and is far too heavy to run on every tab switch. This is only a
  // label, so a URL-shaped heuristic is the right cost.
  const JOB_URL = /\/(jobs?|careers?|opening|position|vacanc|requisition)(\/|-|_|\?|$)/i;
  const JOB_HOST = /(greenhouse\.io|lever\.co|myworkdayjobs\.com|icims\.com|jobvite\.com|smartrecruiters\.com|workable\.com|ashbyhq\.com|bamboohr\.com|taleo\.net|phenompeople|recruitee\.com|linkedin\.com|indeed\.com|glassdoor\.com|ziprecruiter\.com|dice\.com|monster\.com)/i;

  function looksLikeJobPage(tab) {
    if (!tab || !isWebPage(tab.url)) return false;
    try {
      const url = new URL(tab.url);
      return JOB_URL.test(url.pathname) || JOB_HOST.test(url.hostname);
    } catch (_) {
      return false;
    }
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); }
    catch (_) { return ''; }
  }

  // The panel belongs to a window, so the page it acts on is the active tab of
  // ITS window — not chrome.tabs.query's last-focused-window default, which
  // would follow the user into a different window the panel is not in.
  async function activeTab() {
    try {
      const win = await chrome.windows.getCurrent();
      const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
      return tab || null;
    } catch (_) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab || null;
    }
  }

  function announce(tab) {
    const changed = !current
      || current.id !== tab?.id
      || current.url !== tab?.url
      || current.title !== tab?.title;
    if (!changed) return;
    current = tab ? { id: tab.id, url: tab.url, title: tab.title } : null;
    render(tab);
    for (const fn of listeners) {
      try { fn(tab); } catch (error) { console.warn('[JAF] panel listener failed:', error); }
    }
  }

  // Tab events fire in bursts during a navigation (loading, then title, then
  // complete). Coalesce so listeners re-run once per settled page, not four
  // times mid-load.
  function refresh() {
    clearTimeout(debounce);
    debounce = setTimeout(async () => announce(await activeTab()), 120);
  }

  // ── Header ────────────────────────────────────────────────────────────────
  function render(tab) {
    const host = document.getElementById('panelHost');
    const title = document.getElementById('panelTitle');
    const badge = document.getElementById('panelBadge');
    if (!host || !title || !badge) return;

    if (!tab || !isWebPage(tab.url)) {
      host.textContent = 'No page';
      title.textContent = tab?.title || 'Open a job posting in this window';
      badge.textContent = '';
      badge.dataset.state = 'none';
      return;
    }

    host.textContent = hostOf(tab.url);
    title.textContent = tab.title || tab.url;
    title.title = tab.url;

    const job = looksLikeJobPage(tab);
    badge.textContent = job ? 'Job page' : 'Not a job page';
    badge.dataset.state = job ? 'job' : 'other';
  }

  // ── Public API ────────────────────────────────────────────────────────────
  // onPageChange(fn, { immediate }) — re-run something whenever the panel's
  // target page changes. This is what replaces "the popup remounted".
  function onPageChange(fn, { immediate = true } = {}) {
    listeners.push(fn);
    if (immediate && current) { try { fn(current); } catch (_) {} }
    return () => {
      const i = listeners.indexOf(fn);
      if (i !== -1) listeners.splice(i, 1);
    };
  }

  const getTab = () => activeTab();
  const getCurrent = () => current;
  const isJobPage = () => looksLikeJobPage(current);

  // ── Wire up ───────────────────────────────────────────────────────────────
  function start() {
    chrome.tabs.onActivated.addListener(refresh);
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      // Only care about the tab we are pointed at, and only once it has
      // something new to say.
      if (!current || tabId !== current.id) { refresh(); return; }
      if (changeInfo.url || changeInfo.title || changeInfo.status === 'complete') refresh();
    });
    chrome.tabs.onRemoved.addListener(refresh);
    chrome.windows.onFocusChanged.addListener(refresh);
    refresh();
  }

  globalThis.JafPanel = {
    onPageChange, getTab, getCurrent, isJobPage, looksLikeJobPage, refresh, start,
    // True when this document is running as the side panel rather than a tab.
    // Kept for callers that need to branch; the panel is the only surface now,
    // but options.html and tracker.html load some of the same helpers.
    isPanel: () => location.pathname.endsWith('popup.html')
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
