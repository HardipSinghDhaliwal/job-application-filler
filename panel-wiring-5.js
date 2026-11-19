// panel-wiring-5.js — event wiring and startup code (// ── Main fill action ──────────────────────────────────────────────────────────
// The shared engine (panel-fill.js → vendor/jaf-core) fills what the saved
// profile answers, asks the AI only about the rest, and lists everything it
// left empty. It never guesses, never ticks consents, never submits.
fillBtn.addEventListener('click', async () => {
  const data = await chrome.storage.local.get(['apiKey', 'geminiKey', 'groqKey', 'aiProvider', 'qualityProvider',
    'resume', 'pdfBase64', 'baseResumeTex']);
  const provider = data.qualityProvider || data.aiProvider || 'gemini';

  if (provider === 'groq'   && !data.groqKey)   { setStatus('❌ No Groq API key set. Click ⚙️ Settings.', 'error'); return; }
  if (provider === 'gemini' && !data.geminiKey) { setStatus('❌ No Gemini API key set. Click ⚙️ Settings.', 'error'); return; }
  if (provider === 'claude' && !data.apiKey)    { setStatus('❌ No Claude API key set. Click ⚙️ Settings.', 'error'); return; }
  if (!data.resume && !data.pdfBase64 && !data.baseResumeTex) {
    setStatus('❌ No resume found. Click ⚙️ Settings.', 'error'); return;
  }

  // ── Smart Apply: tailor resume + CL in parallel with the form fill ─────────
  const { savedTailorDesc } = await chrome.storage.local.get('savedTailorDesc');
  const smartToggleOn = document.getElementById('smartApplyToggle').checked;
  const smartApply = smartToggleOn && (savedTailorDesc || '').trim().length > 50;

  fillBtn.disabled = true;
  fillBtn.innerHTML = '<div class="spinner"></div> Reading the form...';
  setStatus(smartToggleOn && !smartApply
    ? 'ℹ️ Smart Apply skipped — no job description grabbed (✨ Tailor Resume → 📋 Grab from Page). Filling form only...'
    : '🔍 Reading form fields...', smartToggleOn && !smartApply ? 'info' : 'loading');
  setProgress(15);
  countBadge.textContent = '';

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // Site access first (site-access.js): Smart Apply injects from the worker,
  // so the answer must be in before it starts.
  try { await JafSiteAccess.ready(tab.id); }
  catch (e) { setStatus('❌ ' + e.message, 'error'); resetBtn(); return; }

  // Smart Apply runs ENTIRELY in the background worker so it survives the
  // popup closing — kick it off now, in parallel with the form fill
  if (smartApply) {
    // The same profile the fill used to carry, for tailoring and the cover letter.
    const fullProfile = await chrome.storage.local.get([...JAF_FILL_PROFILE_KEYS,
      'apiKey', 'geminiKey', 'groqKey', 'cerebrasKey', 'openrouterKey', 'deepseekKey', 'cerebrasModel', 'openrouterModel',
      'deepseekModel', 'aiProvider', 'fastProvider', 'qualityProvider', 'resume', 'instructions', 'certNames',
      'baseResumeTex', 'pdfBase64', 'pdfName', 'references', 'secondaryPhoneType']);
    chrome.storage.local.remove('smartApplyStatus');
    chrome.runtime.sendMessage({
      type: 'SMART_APPLY',
      tabId: tab.id,
      jobDescription: savedTailorDesc.trim(),
      includeResume: document.getElementById('smartResumeChk').checked,
      includeCoverLetter: document.getElementById('smartCLChk').checked,
      // The same instructions Tailor uses: the box plus ticked presets
      // (e.g. "I started a new job at …"), so Smart Apply's resume has them too.
      instructions: globalThis.JafInstrUI ? JafInstrUI.current() : '',
      profile: fullProfile
    }).catch(() => {});
  }

  // ── Fill (every frame; forms that finish rendering late get a second look) ──
  let rep = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      rep = await jafEngineFill(tab.id, {
        onStep: (e) => {
          if (e.type === 'collect') { setProgress(30); setStatus(`🔍 Found ${e.fields} field${e.fields !== 1 ? 's' : ''} in ${e.frames} frame${e.frames !== 1 ? 's' : ''}...`, 'loading'); }
          if (e.type === 'ai') { setProgress(50); fillBtn.innerHTML = '<div class="spinner"></div> Asking AI...'; setStatus(`🤖 Asking the AI about ${e.fields} question${e.fields !== 1 ? 's' : ''} the profile does not cover...`, 'loading'); }
          if (e.type === 'filled') { setProgress(75); fillBtn.innerHTML = '<div class="spinner"></div> Filling fields...'; }
        }
      });
    } catch (e) {
      setStatus('❌ Fill failed: ' + e.message, 'error'); resetBtn(); return;
    }
    if (rep.filled.length || rep.needsYou.length || rep.failed.length) break;
    setStatus('🔍 Waiting for the form to load…', 'loading');
    await new Promise((res) => setTimeout(res, 900));
  }
  if (!rep.filled.length && !rep.needsYou.length && !rep.failed.length) {
    setStatus('⚠️ No fillable fields found. Make sure you are on the application form itself (not the listing) and the fields are visible, then try again.', 'info');
    resetBtn(); return;
  }
  const totalFilled = rep.filled.length;

  // ── Inject stored PDF into file upload inputs ─────────────────────────────
  // (skipped in Smart Apply — the tailored compiled resume is uploaded instead)
  // The base PDF is compiled from the saved .tex (cached); an uploaded PDF is
  // only the fallback.
  let pdfFilled = false;
  if ((data.baseResumeTex || data.pdfBase64) && !smartApply && document.getElementById('smartResumeChk').checked) {
    try {
      const base = await chrome.runtime.sendMessage({ type: 'BASE_RESUME_PDF' });
      if (base && base.pdfBase64) {
        const pdfResults = await jafExecuteScript({
          target: { tabId: tab.id, allFrames: true },
          func: injectPdfIntoFileInput,
          args: [base.pdfBase64, base.pdfName]
        });
        pdfFilled = pdfResults.some(r => r.result === true);
      } else if (base && base.error) {
        console.warn('[JAF] Base resume PDF unavailable: ' + base.error);
      }
    } catch (_) {}
  }

  setProgress(100);
  const pdfNote = pdfFilled ? ' + resume PDF uploaded' : '';
  const needCount = rep.needsYou.length + rep.failed.length;
  countBadge.textContent = `${totalFilled} filled${needCount ? ` · ${needCount} need you` : ''}${pdfNote}`;
  const summary = jafFillSummary(rep, pdfNote);
  setStatus(summary, needCount || rep.aiError ? 'info' : 'success');

  // ── Smart Apply: background worker handles tailor/compile/upload; show progress ──
  if (smartApply) {
    setStatus('🧵 Smart Apply: tailoring documents in background — uploads land on the page automatically. You can close this popup.', 'loading');
    const renderSA = (s) => {
      if (!s) return;
      if (s.state === 'done') {
        const notes = [
          s.resumeOff ? '📄 resume off' : (s.resumeUploaded ? '📄 resume uploaded' : '📄 resume NOT uploaded'),
          s.clOff ? '✍️ cover letter off' : (s.clSkipped ? '✍️ no cover-letter field (skipped)' : (s.clUploaded ? '✍️ cover letter uploaded' : '✍️ cover letter NOT uploaded'))
        ];
        const errNote = s.errors && s.errors.length ? ` (${s.errors.join('; ')})` : '';
        const shown = (!s.resumeOff || (s.clTarget && !s.clOff)) && jafShowSmartApplyDocs(s);
        setStatus(`🚀 Smart Apply done · ${notes.join(' · ')}${errNote}.${shown ? ' 📂 The tailored documents are open below in ✨ Tailor Resume (download, compile or edit them there).' : ''} ${summary}`,
          (s.errors && s.errors.length) || !s.resumeUploaded ? 'info' : 'success');
      } else if (s.state === 'error') {
        setStatus('❌ Smart Apply failed: ' + s.error, 'error');
      } else if (s.state === 'compiling') {
        setStatus('🧵 Compiling PDFs (same engine as Overleaf)...', 'loading');
      } else if (s.state === 'uploading') {
        setStatus('⬆️ Uploading tailored resume + cover letter to the page...', 'loading');
      }
    };
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.smartApplyStatus) renderSA(changes.smartApplyStatus.newValue);
    });
    chrome.storage.local.get('smartApplyStatus', (d) => renderSA(d.smartApplyStatus));
  }

  resetBtn();
  setTimeout(() => progressBar.classList.remove('active'), 1500);

  // Show quick-log bar so user can log this application to the tracker
  if (totalFilled > 0) {
    const logBar = document.getElementById('logBar');
    logBar.style.display = 'flex';
    // Grab page title/url for pre-filling
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      logBar.dataset.tabTitle = tab?.title || '';
      logBar.dataset.tabUrl   = tab?.url   || '';
    });
  }
});

// Smart Apply wrote lastTailoredLatex / lastTailorCL: show them where a manual
// Tailor run shows its results, with the same download / compile / edit
// buttons. Returns true when something was shown.
function jafShowSmartApplyDocs(s = {}) {
  chrome.storage.local.get(['lastTailoredLatex', 'lastTailorCL'], async (d) => {
    // What the tailor did with the instructions (applied, not applied, its
    // questions, the option to update the base resume), as after Tailor.
    if (s.instr && s.instr.used && d.lastTailoredLatex && globalThis.JafInstrUI) {
      try {
        await JafInstrUI.prepare({ text: d.lastTailoredLatex, used: s.instr.used, hash: s.instr.hash, report: s.instr.report || null });
        JafInstrUI.render(null);
      } catch (_) {}
    }
    const section = document.getElementById('tailorSection');
    if (!d.lastTailoredLatex && !d.lastTailorCL) return;
    if (section && !section.classList.contains('open')) document.getElementById('tailorToggleBtn').click();
    if (d.lastTailoredLatex) {
      document.getElementById('tailorPanel').style.display = 'block';
      refreshTailorFormatUI();                       // loads the stored LaTeX into the preview
      const st = document.getElementById('tailorStatus');
      if (st) { st.textContent = '✅ From Smart Apply: download or compile it below'; st.style.color = '#16a34a'; }
    }
    if (d.lastTailorCL) {
      document.getElementById('tailorCLPreview').value = d.lastTailorCL;
      document.getElementById('tailorCLPanel').style.display = 'block';
      const cs = document.getElementById('tailorCLStatus');
      if (cs) { cs.textContent = '✅ From Smart Apply: edit or download it below'; cs.style.color = '#16a34a'; }
    }
    if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  return true;
}

// ── Quick-log to tracker ──────────────────────────────────────────────────────
// Same capture path as Save Job, but the entry lands as Applied. If the job was
// saved earlier, this promotes that row rather than adding a second one.
document.getElementById('logNowBtn').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const logBar = document.getElementById('logBar');
  button.disabled = true;
  button.textContent = 'Logging…';

  let result;
  try {
    result = await jafCaptureAndStore('Applied');
  } catch (e) {
    result = { error: e.message || 'Log failed.' };
  }

  button.disabled = false;
  button.textContent = 'Log It';

  if (result.error) {
    setStatus('⚠️ ' + result.error + ' Add it manually in the tracker.', 'info');
    chrome.tabs.create({ url: chrome.runtime.getURL('tracker.html') });
    logBar.style.display = 'none';
    return;
  }

  chrome.tabs.create({
    url: chrome.runtime.getURL(`tracker.html?highlight=${encodeURIComponent(result.entry.id)}`)
  });
  logBar.style.display = 'none';
});

// Fill the tailored cover letter into any cover-letter field on the page.
// Ported from the removed standalone Cover Letter section — it was the one
// action the tailor CL panel did not already have.
document.getElementById('tailorCLFillBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorCLPreview').value;
  if (!text) return;
  const btn = document.getElementById('tailorCLFillBtn');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await jafExecuteScript({
    target: { tabId: tab.id, allFrames: true },
    func: (t) => {
      const sels = ['textarea[name*="cover" i]', 'textarea[id*="cover" i]',
                    'textarea[placeholder*="cover" i]', 'textarea[aria-label*="cover" i]'];
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (el) {
          el.focus(); el.value = t;
          el.dispatchEvent(new Event('input',  { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
      }
      return false;
    },
    args: [text]
  });
  const orig = btn.textContent;
  btn.textContent = '✅ Filled';
  setTimeout(() => { btn.textContent = orig; }, 2000);
});
