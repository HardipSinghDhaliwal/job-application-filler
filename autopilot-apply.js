// autopilot-apply.js — Auto-submit executor.
// Loaded into the service worker via importScripts() from background.js.
// Opens a job in a background tab, fills the form with the existing FILL_FORM
// AI handler, injects the resume PDF, walks multi-step forms, and submits —
// but ONLY under the guardrails checked in submitJobGuarded().

// ── Guardrail gate ─────────────────────────────────────────────────────────
async function submitJobGuarded(job) {
  const cfg = await getAutopilotConfig();
  const st  = await rollDailyCounter();

  if (cfg.killSwitch)                 return { blocked: 'killSwitch' };
  if (!cfg.autoSubmit)                return { blocked: 'autoSubmit-off' };
  if (typeof job.score !== 'number' || job.score < cfg.autoSubmitThreshold)
                                      return { blocked: 'below-threshold' };
  if (job.ghostFlag?.isGhost && cfg.ghostJobFilter)
                                      return { blocked: 'ghost' };
  if ((st.submittedToday || 0) >= cfg.dailyCap)
                                      return { blocked: 'daily-cap' };

  const profile = await loadFullProfile();
  const result  = await runApplyFlow(job, profile);

  if (result.status === 'submitted' || result.status === 'submitted_unverified') {
    await setAutopilotState({ submittedToday: (st.submittedToday || 0) + 1 });
    job.status = 'submitted';
    job.submittedAt = Date.now();
    job.log.push({ t: Date.now(), step: 'submit', status: result.status });
    await upsertQueueJob(job);
    await addToTracker(job, profile);
    await apLog(`✅ Auto-submitted: ${job.title} @ ${job.company} (score ${job.score})`);
  } else {
    job.status = 'failed';
    job.log.push({ t: Date.now(), step: 'submit', status: result.status, error: result.error });
    await upsertQueueJob(job);
    await apLog(`⚠️ Auto-submit failed for ${job.title} @ ${job.company}: ${result.error || result.status}`);
  }
  return result;
}

// Manual submit from the queue-review UI (respects kill switch + cap, ignores autoSubmit toggle)
async function submitJobManual(jobId) {
  const q = await getQueue();
  const job = q.find(j => j.id === jobId);
  if (!job) return { error: 'Job not found in queue.' };

  const cfg = await getAutopilotConfig();
  const st  = await rollDailyCounter();
  if (cfg.killSwitch) return { blocked: 'killSwitch' };
  if ((st.submittedToday || 0) >= cfg.dailyCap) return { blocked: 'daily-cap' };

  const profile = await loadFullProfile();
  const result  = await runApplyFlow(job, profile);
  if (result.status === 'submitted' || result.status === 'submitted_unverified') {
    await setAutopilotState({ submittedToday: (st.submittedToday || 0) + 1 });
    job.status = 'submitted'; job.submittedAt = Date.now();
    job.log.push({ t: Date.now(), step: 'manual-submit', status: result.status });
    await upsertQueueJob(job);
    await addToTracker(job, profile);
    await apLog(`✅ Submitted (manual): ${job.title} @ ${job.company}`);
  } else {
    job.log.push({ t: Date.now(), step: 'manual-submit', status: result.status, error: result.error });
    await upsertQueueJob(job);
  }
  return result;
}

// ── Core apply flow (open tab → fill → walk → submit) ───────────────────────
// opts.submit (default true): when false, fills every step but STOPS at the final
// submit button and leaves the tab open for the user to review and send.
async function runApplyFlow(job, profile, opts = {}) {
  const allowSubmit = opts.submit !== false;
  if (!job.url) return { status: 'failed', error: 'No application URL.' };

  // Snapshot existing tabs so we can FOLLOW any new tab the apply flow opens
  // (JobRight's "No, Apply Manually" usually opens the company site in a new tab).
  const known = await new Promise(r => chrome.tabs.query({}, ts => r(new Set(ts.map(t => t.id)))));

  let tab;
  try { tab = await chrome.tabs.create({ url: job.url, active: false }); }
  catch (e) { return { status: 'failed', error: 'Could not open tab: ' + e.message }; }
  known.add(tab.id);
  let tabId = tab.id;
  let everFilled = false;
  let smartDone = false;
  const jobDesc = `${job.title || ''}${job.company ? ' at ' + job.company : ''}\n${job.description || ''}`.trim();

  try {
    await waitForTabComplete(tabId, 25000).catch(() => {});
    await sleep(1500);

    const MAX_STEPS = 16;
    let idle = 0;
    for (let step = 0; step < MAX_STEPS; step++) {
      // Follow a newly opened tab (e.g. JobRight → company site) if one appeared
      const newTab = await adoptNewTab(known);
      if (newTab) { tabId = newTab; await waitForTabComplete(tabId, 20000).catch(() => {}); await sleep(1300); }
      else await waitForTabComplete(tabId, 12000).catch(() => {});

      // 1. Collect fillable fields across all frames
      const frameResults = await execAllFrames(tabId, apCollectFields).catch(() => []);
      const fields = [];
      for (const fr of (frameResults || [])) { if (fr.result?.length) for (const f of fr.result) fields.push({ ...f, frameId: fr.frameId }); }

      // 2. Fill them with AI (pass job context so it can answer "which position", etc.)
      if (fields.length) {
        const fieldsForAI = fields.map(({ frameId, ...f }) => f);
        let fillMap = {};
        try { const res = await handleFillForm(profile, fieldsForAI, jobDesc); fillMap = res.data || {}; }
        catch (e) { job.log.push({ t: Date.now(), step: 'fill', error: e.message }); }
        const byFrame = {};
        fields.forEach(f => { const v = fillMap[String(f.idx)]; if (!v || v === '__SKIP__') return; (byFrame[f.frameId] = byFrame[f.frameId] || {})[String(f.idx)] = v; });
        for (const [fid, map] of Object.entries(byFrame)) await execFrame(tabId, parseInt(fid), apApplyFills, [map]).catch(() => {});
        // Custom dropdowns (combobox/listbox/react-select) — type + pick, per frame
        for (const [fid, map] of Object.entries(byFrame)) await execFrame(tabId, parseInt(fid), apSetComboboxes, [map]).catch(() => {});

        // Tailored resume + cover letter per job (reuses Smart Apply: tailor → compile → upload).
        // Runs once, only on a real application form (3+ fields) so we don't waste a
        // compile on a job-details page that has a stray search box.
        if (!smartDone && fields.length >= 3) {
          smartDone = true;
          try { const t = await new Promise(r => chrome.tabs.get(tabId, r)); await apLog(`Applying on ${apDetectATS(t?.url || '')}: ${job.title} @ ${job.company}`); } catch (_) {}
          try { await handleSmartApply(tabId, jobDesc, profile); }
          catch (e) {
            if (profile.pdfBase64 && profile.pdfName) await execAllFrames(tabId, apInjectPdf, [profile.pdfBase64, profile.pdfName]).catch(() => {});
          }
        }
        everFilled = true;
        idle = 0;
        await sleep(700);
      }

      // 3. Decide the next action from the page's buttons
      const [{ result: nav } = {}] = await execTop(tabId, apFindNav).catch(() => [{}]);
      if (nav?.submit) {
        if (!allowSubmit) return { status: 'filled_ready', tabId };   // stop for review
        await execTop(tabId, apClickByText, [nav.submitText]).catch(() => {});
        await sleep(1800);
        const [{ result: ok } = {}] = await execTop(tabId, apDetectSuccess).catch(() => [{}]);
        await closeTabSafe(tabId);
        return { status: ok ? 'submitted' : 'submitted_unverified' };
      }
      if (nav?.next) { await execTop(tabId, apClickByText, [nav.nextText]).catch(() => {}); await sleep(1700); idle = 0; continue; }

      // 4. No form and no submit/next yet — click into the application
      //    (e.g. the company posting page's "Apply" / "Apply Now" / "Start application").
      const [{ result: clicked } = {}] = await execTop(tabId, apClickApplyEntry).catch(() => [{}]);
      if (clicked) { await sleep(1900); idle = 0; continue; }

      // Nothing actionable this round
      idle++;
      if (idle >= 2) break;
      await sleep(1200);
    }

    // Out of steps: if we filled something, leave the tab open for review.
    if (everFilled) return { status: 'filled_ready', tabId };
    return { status: 'failed', error: 'Reached the site but could not find an application form to fill.' };
  } catch (e) {
    if (everFilled) return { status: 'filled_ready', tabId };
    return { status: 'failed', error: e.message };
  }
}

// Adopt (and remember) any brand-new http(s) tab that appeared — used to follow
// the flow when it jumps from JobRight to the company's application site.
async function adoptNewTab(known) {
  const tabs = await new Promise(r => chrome.tabs.query({}, r));
  for (const t of tabs) {
    const url = t.url || t.pendingUrl || '';
    if (!known.has(t.id) && /^https?:/i.test(url)) { known.add(t.id); return t.id; }
  }
  return null;
}

// ── Add a submitted job to the tracker ──────────────────────────────────────
// Writes the v1.48 tracker schema into `jobs`. It previously wrote the retired
// `applications` key in the old shape (jobTitle / date / gotResponse), so every
// job Autopilot submitted was invisible in the tracker.
//
// Upserts on urlKey: if you had already saved this posting by hand, Autopilot
// promotes that entry to Applied rather than adding a second row for it.
async function addToTracker(job, profile) {
  const tracked = await JafStorage.getValue('jobs', []);
  const jobs = Array.isArray(tracked) ? tracked : [];
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  const urlKey = autopilotUrlKey(job.url);
  const notes = `Auto-applied by Autopilot (match ${job.score ?? '—'}). Source: ${job.source}.`;

  const existing = urlKey ? jobs.find(j => j.urlKey === urlKey && !j.deletedAt) : null;
  if (existing) {
    existing.status = 'Applied';
    existing.appliedAt = existing.appliedAt || today;
    existing.statusChangedAt = now;
    existing.updatedAt = now;
    existing.notes = existing.notes ? `${existing.notes}\n${notes}` : notes;
  } else {
    jobs.unshift({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      title: job.title || '',
      company: job.company || '',
      location: job.location || '',
      url: job.url || '',
      urlKey,
      status: 'Applied',
      savedAt: today,
      appliedAt: today,
      notes,
      source: 'autopilot',
      statusChangedAt: now,
      updatedAt: now
    });
  }
  await JafStorage.set({ jobs });
}

// ── Tab / timing helpers ────────────────────────────────────────────────────
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function closeTabSafe(tabId) { return new Promise(r => chrome.tabs.remove(tabId, () => { void chrome.runtime.lastError; r(); })); }

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(listener); reject(new Error('Page load timed out.')); }, timeoutMs);
    function listener(id, info) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
    // In case it's already complete
    chrome.tabs.get(tabId, t => { if (t && t.status === 'complete') { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); resolve(); } });
  });
}

function execAllFrames(tabId, func, args = []) {
  return chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, args });
}
function execFrame(tabId, frameId, func, args = []) {
  return chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func, args });
}
function execTop(tabId, func, args = []) {
  return chrome.scripting.executeScript({ target: { tabId }, func, args });
}

// ── Injected functions (self-contained; run in the page) ────────────────────
function apClickApplyEntry() {
  const norm = el => (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const visible = el => (el.offsetParent !== null) || (el.getClientRects && el.getClientRects().length > 0);
  const cands = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="button"]')).filter(visible);

  // "Apply" family — /^apply\b/ matches "apply", "apply now", "apply for this job",
  // "apply on company site" but NOT "applied" / "application status".
  const isApply = t =>
    /^apply\b/.test(t) || t === 'easy apply' || t === "i'm interested" ||
    /^start( your)? application/.test(t) || t === 'begin application' || t === 'get started';

  // 1) If JobRight's autofill dialog is up, choose "No, Apply Manually" first.
  let btn = cands.find(el => { const t = norm(el); return t === 'no, apply manually' || t === 'apply manually'; });
  // 2) Otherwise click the strongest apply entry.
  if (!btn) btn = cands.find(el => isApply(norm(el)));
  // 3) Class/id fallback for sites (e.g. ADP) whose Apply is a styled link.
  if (!btn) btn = cands.find(el => {
    const meta = ((el.className && el.className.toString()) + ' ' + (el.id || '') + ' ' + (el.getAttribute('data-automation-id') || '')).toLowerCase();
    return /\bapply\b/.test(meta) && !/applied|application-?status|applications/.test(meta);
  });
  if (btn) { btn.click(); return true; }
  return false;
}

function apCollectFields() {
  const fields = [];
  const seen = new Set();
  function label(el, i) {
    let l = '';
    if (el.id) { const lb = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (lb) l = lb.innerText.trim(); }
    if (!l) l = el.getAttribute('aria-label') || '';
    if (!l) l = el.getAttribute('placeholder') || el.name || '';
    if (!l) { let n = el.parentElement; for (let k = 0; k < 4 && n; k++) { const t = n.innerText?.replace(/\s+/g, ' ').trim(); if (t && t.length < 80) { l = t; break; } n = n.parentElement; } }
    return l || ('field_' + i);
  }
  function optLabel(el) {
    if (el.id) { const lb = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (lb) return lb.innerText.trim(); }
    const p = el.closest('label'); if (p) { const c = p.cloneNode(true); c.querySelectorAll('input').forEach(n => n.remove()); const t = c.innerText.trim(); if (t) return t; }
    return el.value || el.id || '';
  }
  // ── Custom widgets FIRST: ARIA comboboxes / listboxes / react-select. These
  //    dropdowns ignore direct value-setting, so they must be typed + picked
  //    (handled by apSetComboboxes). Tag them and skip their inputs below. ──
  let comboN = 0;
  document.querySelectorAll('[role="combobox"], [aria-haspopup="listbox"], [class*="select__control"]').forEach(host => {
    const s = getComputedStyle(host); if (s.display === 'none' || s.visibility === 'hidden') return;
    if (host.closest('[data-jaf-combo]')) return;           // nested — skip
    const lab = label(host, comboN);
    const key = 'combo|' + lab + '|' + comboN;
    if (seen.has(key)) return; seen.add(key);
    host.setAttribute('data-jaf-combo', String(comboN));
    host.querySelectorAll('input, textarea, select').forEach(n => n.setAttribute('data-jaf-skip', '1'));
    if (host.matches('input, textarea, select')) host.setAttribute('data-jaf-skip', '1');
    fields.push({ idx: 'combo:' + comboN, label: lab.slice(0, 120), type: 'combobox', name: host.getAttribute('name') || host.id || '', required: host.getAttribute('aria-required') === 'true' });
    comboN++;
  });

  const inputs = document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=file]):not([type=image]):not([type=reset]):not([type=checkbox]):not([type=radio]), textarea, select');
  inputs.forEach((el, i) => {
    if (el.hasAttribute('data-jaf-skip') || el.closest('[data-jaf-combo]')) return;   // part of a combobox
    const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden') return;
    const lab = label(el, i); const key = lab + '|' + el.tagName + '|' + (el.name || el.id || i); if (seen.has(key)) return; seen.add(key);
    const f = { idx: i, label: lab.slice(0, 120), type: el.type || el.tagName.toLowerCase(), name: el.name || el.id || '', required: el.required, currentValue: el.value || '' };
    if (el.tagName === 'SELECT') f.options = Array.from(el.options).map(o => o.text).slice(0, 20);
    fields.push(f);
  });
  const groups = {};
  document.querySelectorAll('input[type=radio]').forEach(el => {
    const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden') return;
    const n = el.name || el.id || 'radio_anon'; (groups[n] = groups[n] || { first: el, options: [], checked: null, required: el.required }); groups[n].options.push(optLabel(el)); if (el.checked) groups[n].checked = optLabel(el);
  });
  Object.entries(groups).forEach(([n, g]) => {
    let q = ''; const fs = g.first.closest('fieldset'); if (fs) { const lg = fs.querySelector('legend'); if (lg) q = lg.innerText.trim(); }
    if (!q) { let nd = g.first.parentElement; for (let k = 0; k < 6 && nd; k++) { const t = nd.innerText?.replace(/\s+/g, ' ').trim(); if (t && t.length > 6 && t.length < 250) { q = t.slice(0, 150); break; } nd = nd.parentElement; } }
    fields.push({ idx: 'r:' + n, label: q || n, type: 'radio', name: n, required: g.required, options: g.options, currentValue: g.checked || '' });
  });
  document.querySelectorAll('input[type=checkbox]').forEach((el, i) => {
    const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden') return;
    const lab = optLabel(el) || label(el, i); const key = 'cb|' + lab + '|' + (el.name || el.id || i); if (seen.has(key)) return; seen.add(key);
    fields.push({ idx: 'cb:' + (el.name || el.id || i), label: lab.slice(0, 120), type: 'checkbox', name: el.name || el.id || '', required: el.required, currentValue: el.checked ? 'checked' : 'unchecked' });
  });
  return fields;
}

function apApplyFills(map) {
  let filled = 0;
  function setNative(el, val) {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, val); else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  // text/select/textarea by numeric index
  const inputs = document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=file]):not([type=image]):not([type=reset]):not([type=checkbox]):not([type=radio]), textarea, select');
  const visible = []; inputs.forEach(el => { if (el.hasAttribute('data-jaf-skip') || el.closest('[data-jaf-combo]')) return; const s = getComputedStyle(el); if (s.display !== 'none' && s.visibility !== 'hidden') visible.push(el); });
  // rebuild the same visible+deduped order as apCollectFields
  const seen = new Set(); const ordered = [];
  visible.forEach((el, i) => {
    let l = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || el.id || ('field_' + i);
    const key = l + '|' + el.tagName + '|' + (el.name || el.id || i); if (seen.has(key)) return; seen.add(key); ordered.push(el);
  });
  Object.keys(map).forEach(k => {
    if (/^r:/.test(k)) {
      const name = k.slice(2); const val = String(map[k]).trim().toLowerCase();
      const radios = document.querySelectorAll('input[type=radio][name="' + CSS.escape(name) + '"]');
      let hit = null;
      radios.forEach(r => {
        const lb = (r.closest('label')?.innerText || document.querySelector('label[for="' + CSS.escape(r.id) + '"]')?.innerText || r.value || '').trim().toLowerCase();
        if (!hit && (lb === val || lb.includes(val) || val.includes(lb))) hit = r;
      });
      if (hit) { hit.checked = true; hit.click?.(); hit.dispatchEvent(new Event('change', { bubbles: true })); filled++; }
    } else if (/^cb:/.test(k)) {
      const name = k.slice(3); const want = String(map[k]).toLowerCase() === 'true';
      const cb = document.querySelector('input[type=checkbox][name="' + CSS.escape(name) + '"], #' + CSS.escape(name));
      if (cb && cb.checked !== want) { cb.checked = want; cb.dispatchEvent(new Event('change', { bubbles: true })); filled++; }
    } else {
      const el = ordered[parseInt(k)]; if (!el) return;
      if (el.tagName === 'SELECT') {
        const opt = Array.from(el.options).find(o => o.text.trim().toLowerCase() === String(map[k]).trim().toLowerCase()) || Array.from(el.options).find(o => o.text.toLowerCase().includes(String(map[k]).toLowerCase()));
        if (opt) { el.value = opt.value; el.dispatchEvent(new Event('change', { bubbles: true })); filled++; }
      } else { setNative(el, map[k]); filled++; }
    }
  });
  return filled;
}

function apInjectPdf(b64, name) {
  const inputs = document.querySelectorAll('input[type=file]');
  if (!inputs.length) return false;
  const bin = atob(b64); const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const file = new File([arr], name || 'resume.pdf', { type: 'application/pdf' });
  let done = false;
  inputs.forEach(inp => {
    const accept = (inp.getAttribute('accept') || '').toLowerCase();
    if (accept && !accept.includes('pdf') && !accept.includes('*')) return;
    try { const dt = new DataTransfer(); dt.items.add(file); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); done = true; } catch (_) {}
  });
  return done;
}

function apFindNav() {
  const btns = Array.from(document.querySelectorAll('button, input[type=submit], a[role=button]'))
    .filter(b => b.offsetParent !== null && !b.disabled);
  const txt = b => ((b.innerText || b.value || b.getAttribute('aria-label') || '').trim());
  const submit = btns.find(b => /^(submit application|submit|send application|send)$/i.test(txt(b)));
  const next = btns.find(b => /^(next|continue|review|review your application|save and continue)$/i.test(txt(b)));
  return { submit: !!submit, submitText: submit ? txt(submit) : '', next: !!next, nextText: next ? txt(next) : '' };
}

function apClickByText(text) {
  const btns = Array.from(document.querySelectorAll('button, input[type=submit], a[role=button]'));
  const b = btns.find(x => ((x.innerText || x.value || x.getAttribute('aria-label') || '').trim().toLowerCase() === String(text).toLowerCase()) && x.offsetParent !== null);
  if (b) { b.click(); return true; }
  return false;
}

function apDetectSuccess() {
  const sel = '[data-test-modal-header],.artdeco-inline-feedback--success,.jobs-post-apply-modal,.jobs-confirmation,.application-confirmation,.post-apply';
  if (document.querySelector(sel)) return true;
  const body = (document.body.innerText || '').toLowerCase();
  return /(application (was )?(submitted|received|sent)|thank you for applying|your application has been|we('| ha)ve received your application)/.test(body);
}

// Injected: set ARIA combobox / listbox / react-select widgets the way a human
// would — focus, type the value, wait for the option list, click the best match.
// Handles the custom dropdowns on Workday, Greenhouse, Ashby, Rippling, ADP, etc.
async function apSetComboboxes(map) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let filled = 0;
  for (const k of Object.keys(map)) {
    if (!/^combo:/.test(k)) continue;
    const val = String(map[k]);
    if (!val || val === '__SKIP__') continue;
    const host = document.querySelector('[data-jaf-combo="' + k.slice(6) + '"]');
    if (!host) continue;
    const input = host.matches('input') ? host : (host.querySelector('input') || host);
    try {
      input.scrollIntoView({ block: 'center' });
      input.focus();
      input.click();
      await sleep(300);
      if (input.tagName === 'INPUT') {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(input, val); else input.value = val;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: (val.slice(-1) || 'a') }));
        input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: (val.slice(-1) || 'a') }));
      }
      await sleep(800);
      const lc = val.toLowerCase();
      const opts = Array.from(document.querySelectorAll('[role="option"], li[role="option"], [class*="option"]'))
        .filter(o => o.offsetParent !== null && o.textContent.trim());
      let match = opts.find(o => o.textContent.trim().toLowerCase() === lc)
              || opts.find(o => o.textContent.trim().toLowerCase().includes(lc))
              || (opts.length === 1 ? opts[0] : null);
      if (match) { match.click(); filled++; await sleep(350); }
      else { input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 })); }
    } catch (_) {}
  }
  return filled;
}

// Which ATS platform is this URL? Used to log per-job context and, later, to
// branch into site-specific field handlers as we add them.
function apDetectATS(url) {
  const u = (url || '').toLowerCase();
  if (/myworkdayjobs|workday/.test(u)) return 'workday';
  if (/greenhouse/.test(u)) return 'greenhouse';
  if (/lever\.co/.test(u)) return 'lever';
  if (/ashbyhq|jobs\.ashby/.test(u)) return 'ashby';
  if (/icims/.test(u)) return 'icims';
  if (/rippling/.test(u)) return 'rippling';
  if (/adp\.com|myjobs\.adp/.test(u)) return 'adp';
  if (/smartrecruiters/.test(u)) return 'smartrecruiters';
  if (/taleo/.test(u)) return 'taleo';
  if (/successfactors|sapsf/.test(u)) return 'successfactors';
  if (/jobvite/.test(u)) return 'jobvite';
  if (/bamboohr/.test(u)) return 'bamboohr';
  if (/greenhouse|boards/.test(u)) return 'greenhouse';
  return 'generic';
}

// ── JobRight "Apply using JobRight" flow (driven from the Settings page) ─────
// Reads the recommended job cards from an open jobright.ai tab.
async function jobrightList() {
  const tabs = await new Promise(r => chrome.tabs.query({}, r));
  const jr = tabs.find(t => /jobright\.ai/i.test(t.url || ''));
  if (!jr) return { error: 'No JobRight tab is open. Click "Open / Log in to JobRight" first, sign in, and open your Recommended jobs.' };
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: jr.id }, func: apScrapeJobRight });
    const cards = (res?.result || []).filter(c => c.url && c.title);
    return { jobs: cards };
  } catch (e) {
    return { error: 'Could not read the JobRight page: ' + e.message };
  }
}

// Applies to one JobRight job. Fills the form; submits only if autoSubmit is true,
// otherwise leaves the tab open on the review step for the user to send.
async function jobrightApplyOne(job, autoSubmit) {
  const profile = await loadFullProfile();
  const result = await runApplyFlow(job, profile, { submit: !!autoSubmit });
  if (result.status === 'submitted' || result.status === 'submitted_unverified') {
    await addToTracker(job, profile);
    return { status: 'submitted', title: job.title, company: job.company };
  }
  if (result.status === 'filled_ready') {
    return { status: 'filled_ready', title: job.title, company: job.company };
  }
  return { status: 'failed', error: result.error || 'Could not complete', title: job.title, company: job.company };
}
