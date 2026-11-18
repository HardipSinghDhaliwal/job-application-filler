// panel-wiring-1.js — event wiring and startup code (// ── Persist fields across popup opens ──────────────────── …)
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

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

chrome.storage.local.get(['qualityProvider', 'aiProvider'], (d) => {
  updateProviderPill(d.qualityProvider || d.aiProvider || 'gemini');
});

document.getElementById('providerPill').addEventListener('click', () => {
  if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
  else window.open(chrome.runtime.getURL('options.html'));
});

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

if (globalThis.JafPanel) {
  JafPanel.onPageChange((tab) => {
    jafRefreshPanelState();
    jafMarkGrabbedStale(tab);
  });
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

// Open settings
document.getElementById('settingsBtn').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

// Open tracker
document.getElementById('trackerBtn').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('tracker.html') });
});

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

loadGmailAccounts();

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
