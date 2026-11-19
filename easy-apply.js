// easy-apply.js — LinkedIn Easy Apply (and Indeed's Apply now) from the side panel
//
// Part of the side panel (popup.html), after panel-wiring-5.js (jafFill) and
// panel-docs.js (jafGrabPosting). The button shows while the job you are
// looking at has an Easy Apply button, and follows you as you click from job
// to job in LinkedIn's results. One click:
//   1. grabs that job's posting (its "About the job" section, not the results
//      list) for Smart Apply's tailored resume and cover letter
//   2. presses the site's own Easy Apply button
//   3. runs Fill through every step of the pop-up (Next, Review …)
// and stops at "Submit application": that click is always yours.

(() => {
  const btn = document.getElementById('easyApplyBtn');
  if (!btn) return;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  // ── In the page ───────────────────────────────────────────────────────────
  // The site's own control: { site, open } or null. open: its form is up.
  function inspectPage(press) {
    const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden'; };
    // A pop-up with fields or a Next / Review / Submit: not a menu or a chat.
    const formOpen = [...document.querySelectorAll('dialog[open],[role=dialog][aria-modal="true"]')]
      .some(d => shown(d) && (d.querySelector('input:not([type=hidden]):not([type=checkbox]),select,textarea')
        || [...d.querySelectorAll('button')].some(b => /^(next|continue|review|submit application)\b/i.test((b.innerText || '').trim()))));
    let el = null, site = null;
    if (/(^|\.)linkedin\.com$/.test(location.hostname)) {
      el = [...document.querySelectorAll('button,a,[role=button]')].filter(shown)
        .find(b => /^easy apply\b/i.test((b.getAttribute('aria-label') || b.textContent || '').trim()));
      site = el ? 'linkedin' : null;
    } else if (/(^|\.)indeed\.com$/.test(location.hostname)) {
      el = [...document.querySelectorAll('#indeedApplyButton,[data-testid="indeedApplyButton"],.indeed-apply-button,button[data-indeed-apply-widget]')].find(shown);
      site = el ? 'indeed' : null;
    }
    if (!site && !formOpen) return null;
    if (press && el && !formOpen) el.click();
    return { site: site || 'linkedin', open: formOpen };
  }

  const LINKEDIN_JOBS = /^https:\/\/([a-z]+\.)?linkedin\.com\/jobs\//i;
  const INDEED = /^https:\/\/([a-z]+\.)?indeed\.com\//i;

  async function check(tabId) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: inspectPage, args: [false] });
    return r ? r.result : null;
  }

  // ── Show or hide the button for the page the panel points at ──────────────
  let seq = 0;
  async function refresh(tab) {
    const mine = ++seq;
    const hide = () => { if (mine === seq) btn.style.display = 'none'; };
    if (!tab || !(LINKEDIN_JOBS.test(tab.url || '') || INDEED.test(tab.url || ''))) return hide();
    // Without site access the page cannot be read: offer it on LinkedIn job
    // pages, and the click asks for access.
    if (!(await JafSiteAccess.has([tab.url]))) {
      if (mine !== seq) return;
      if (LINKEDIN_JOBS.test(tab.url)) { btn.style.display = 'block'; btn.textContent = 'LinkedIn Easy Apply'; }
      else hide();
      return;
    }
    // LinkedIn swaps the job pane in after the address changes: look again.
    for (const wait of [0, 1200, 2500]) {
      await sleep(wait);
      if (mine !== seq) return;
      let r = null;
      try { r = await check(tab.id); } catch (_) {}
      if (mine !== seq) return;
      if (r) {
        btn.style.display = 'block';
        if (!btn.disabled) btn.textContent = r.site === 'indeed' ? 'Indeed Easy Apply' : 'LinkedIn Easy Apply';
        return;
      }
    }
    hide();
  }
  if (globalThis.JafPanel) JafPanel.onPageChange(refresh);

  // ── Click ─────────────────────────────────────────────────────────────────
  btn.addEventListener('click', async () => {
    if (jafFillRun) return;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    try { await JafSiteAccess.ready(tab.id); } catch (e) { setStatus(e.message, 'error'); return; }
    const label = btn.textContent;
    btn.disabled = true;
    const done = () => { btn.disabled = false; btn.textContent = label; };

    // 1. The posting this job shows, for Smart Apply and written answers.
    setStatus('Easy Apply: reading this job\'s posting…', 'loading');
    let posting = '';
    try { posting = await jafGrabPosting(tab.id); } catch (_) {}
    if (posting) {
      const box = document.getElementById('tailorJobDesc');
      if (box) box.value = posting;
      await chrome.storage.local.set({ savedTailorDesc: posting });
    }

    // 2. The site's Easy Apply button, unless its form is already open.
    let r;
    try {
      const [res] = await jafExecuteScript({ target: { tabId: tab.id, frameIds: [0] }, func: inspectPage, args: [true] });
      r = res && res.result;
    } catch (e) { setStatus('Easy Apply: ' + e.message, 'error'); done(); return; }
    if (!r) { setStatus('No Easy Apply button on this job. Use Fill on the company\'s own application page instead.', 'info'); done(); return; }
    if (r.site === 'indeed') {
      setStatus('Indeed opened its application. On that page, press Fill (with "Every page" on).', 'info');
      done(); return;
    }

    // 3. Wait for the pop-up, then Fill every step of it.
    setStatus('Easy Apply: opening the application…', 'loading');
    let open = r.open;
    for (let i = 0; i < 25 && !open; i++) {
      await sleep(400);
      try { open = !!((await check(tab.id)) || {}).open; } catch (_) {}
    }
    done();
    if (!open) {
      setStatus('The Easy Apply form did not open (LinkedIn may want you to sign in, or it opened somewhere else). Open it yourself, then press Fill.', 'info');
      return;
    }
    if (!posting) setStatus('Could not read this job\'s posting, so Smart Apply is skipped. Filling the form…', 'info');
    await jafFill({ allPages: true });
  });
})();
