// site-access.js — per-site access, asked for at the moment you use it.
//
// Since v1.58 the extension no longer holds "read and change all your data on
// all websites" at install. Access to a job site is an optional host
// permission, requested the first time a side-panel button needs that page
// (Fill, Grab, Save Job, uploads, Easy Apply, Smart Apply …), or granted for
// every site at once in Settings → Site access. The AI providers, Gmail,
// Supabase and the LaTeX compilers stay required.
//
// How: a capture-phase click listener runs before the button's own handler,
// while the click still counts as a user gesture (chrome.permissions.request
// needs one), and asks for the active tab's origin. jafExecuteScript and
// jafTabMessage — used by the panel instead of chrome.scripting.executeScript
// and chrome.tabs.sendMessage — wait for that answer first, so the page is
// never touched before access is granted.

(() => {
  if (globalThis.JafSiteAccess) return;

  // Panel buttons whose handlers inject into, or message, the job page.
  // (Found by walking each click handler's calls; keep in sync when a new
  // page-touching button is added.)
  const PAGE_BUTTONS = new Set([
    'fillBtn', 'clearBtn', 'easyApplyBtn', 'eaSubmitBtn',
    'grabJobMainBtn', 'grabJobBtnAnalyze', 'grabJobBtnEmail', 'grabJobBtnTailor',
    'saveJobBtn', 'logNowBtn', 'certsUploadBtn', 'soqUploadBtn',
    'tailorUploadBtn', 'tailorCompileUploadBtn', 'tailorCLUploadBtn', 'tailorCLFillBtn'
  ]);

  const DENIED = 'Site access was not allowed for this page. Click the button again and choose Allow, or turn on "Allow on all sites" in Settings → Site access.';

  // An http(s) URL → its optional-permission pattern.
  function originPatterns(urls) {
    const out = new Set();
    for (const u of [].concat(urls || [])) {
      try {
        const url = new URL(u);
        if (url.protocol === 'https:' || url.protocol === 'http:') out.add(url.origin + '/*');
      } catch (_) {}
    }
    return [...out];
  }

  // Resolves true when access is (already) granted. Must start inside a click.
  async function request(urls) {
    const origins = originPatterns(urls);
    if (!origins.length) return true;
    try { return await chrome.permissions.request({ origins }); }
    catch (_) { return false; }
  }

  const has = async (urls) => {
    const origins = originPatterns(urls);
    if (!origins.length) return true;
    try { return await chrome.permissions.contains({ origins }); } catch (_) { return false; }
  };

  // The answer for the last page-touching click, keyed by tab.
  let pending = null;   // { tabId, promise }

  function watchClicks(root = document) {
    root.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('button') : null;
      if (!btn || !PAGE_BUTTONS.has(btn.id)) return;
      // The tab's origin plus its frames' (iCIMS and others embed the form
      // in an iframe on another domain), all in one prompt.
      const frameUrls = (tabId) => (chrome.webNavigation && chrome.webNavigation.getAllFrames
        ? chrome.webNavigation.getAllFrames({ tabId }).then(fs => (fs || []).map(f => f.url)).catch(() => [])
        : Promise.resolve([]));
      const promise = chrome.tabs.query({ active: true, currentWindow: true })
        .then(([tab]) => (tab
          ? frameUrls(tab.id).then(urls => request([tab.url, ...urls])).then(ok => ({ ok, tabId: tab.id }))
          : { ok: true, tabId: null }))
        .catch(() => ({ ok: false, tabId: null }));
      pending = { promise };
    }, true);
  }

  // Wait for the click's answer (if this tab was the one asked about).
  async function ready(tabId) {
    if (!pending) return true;
    const { ok, tabId: asked } = await pending.promise;
    if (asked !== null && tabId != null && asked !== tabId) return true;
    if (!ok) throw new Error(DENIED);
    return true;
  }

  function jafExecuteScript(details) {
    return ready(details && details.target && details.target.tabId).then(() => chrome.scripting.executeScript(details));
  }

  function jafTabMessage(tabId, message, options) {
    return ready(tabId).then(() => chrome.tabs.sendMessage(tabId, message, options));
  }

  const api = { PAGE_BUTTONS, DENIED, originPatterns, request, has, watchClicks, ready, jafExecuteScript, jafTabMessage };
  globalThis.JafSiteAccess = api;
  globalThis.jafExecuteScript = jafExecuteScript;
  globalThis.jafTabMessage = jafTabMessage;
  if (typeof document !== 'undefined' && document.getElementById('fillBtn')) watchClicks();
})();
