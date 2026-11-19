// panel-wiring-2.js — event wiring and startup code (document.getElementById('tailorCheckRerun')?.addEventListene …)
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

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

document.getElementById('tailorJobDesc').addEventListener('input', (e) => {
  chrome.storage.local.set({ savedTailorDesc: e.target.value });
});

// Paste the job description straight from the clipboard (replaces the field).
document.getElementById('pasteJobBtnTailor').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const ta  = document.getElementById('tailorJobDesc');
  const orig = btn.textContent;
  try {
    // clipboardRead is optional (asked for on the first Paste, inside the click).
    if (!(await chrome.permissions.request({ permissions: ['clipboardRead'] }))) throw new Error('denied');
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
        style: clStyle,
        instructions: globalThis.JafInstrUI ? JafInstrUI.current() : ''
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
    const results = await jafExecuteScript({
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
