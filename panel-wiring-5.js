// panel-wiring-5.js — event wiring and startup code (// ── Main fill action ───────────────────────────────────── …)
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

// ── Main fill action ──────────────────────────────────────────────────────────
// The shared engine (panel-fill.js → vendor/jaf-core) fills what the saved
// profile answers, asks the AI about the rest, and lists what it left empty.
// With "Every page" on, it then clicks Next and fills the next page, until
// the last page or something only you can answer. It never ticks consents
// and never presses Submit. While it runs, the Fill button is Stop.
let jafFillRun = null;   // { stop } while a fill is walking pages

fillBtn.addEventListener('click', () => jafFill());

// opts.allPages: walk every page whatever the switch says (Easy Apply).
async function jafFill(opts = {}) {
  if (jafFillRun) { jafFillRun.stop = true; fillBtn.disabled = true; fillBtn.textContent = 'Stopping…'; return; }
  const data = await chrome.storage.local.get(['apiKey', 'geminiKey', 'groqKey', 'aiProvider', 'qualityProvider',
    'resume', 'pdfBase64', 'baseResumeTex']);
  const provider = data.qualityProvider || data.aiProvider || 'gemini';

  if (provider === 'groq'   && !data.groqKey)   { setStatus('No Groq API key set. Click Settings.', 'error'); return; }
  if (provider === 'gemini' && !data.geminiKey) { setStatus('No Gemini API key set. Click Settings.', 'error'); return; }
  if (provider === 'claude' && !data.apiKey)    { setStatus('No Claude API key set. Click Settings.', 'error'); return; }
  if (!data.resume && !data.pdfBase64 && !data.baseResumeTex) {
    setStatus('No resume found. Click Settings.', 'error'); return;
  }

  // ── Smart Apply: tailor resume + CL in parallel with the form fill ─────────
  const { savedTailorDesc } = await chrome.storage.local.get('savedTailorDesc');
  const smartToggleOn = document.getElementById('smartApplyToggle').checked;
  const smartApply = smartToggleOn && (savedTailorDesc || '').trim().length > 50;
  const allPages = !!opts.allPages || document.getElementById('allPagesToggle').checked;
  const wantResume = document.getElementById('smartResumeChk').checked;

  jafFillRun = { stop: false };
  fillBtn.disabled = false;
  fillBtn.textContent = 'Stop';
  setStatus(smartToggleOn && !smartApply
    ? 'Smart Apply skipped: no job description grabbed (Tailor Resume → Grab from Page). Filling the form only…'
    : 'Reading the form…', smartToggleOn && !smartApply ? 'info' : 'loading');
  setProgress(15);
  countBadge.textContent = '';

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // Site access first (site-access.js): Smart Apply injects from the worker,
  // so the answer must be in before it starts.
  try { await JafSiteAccess.ready(tab.id); }
  catch (e) { setStatus(e.message, 'error'); jafFillRun = null; resetBtn(); return; }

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
      includeResume: wantResume,
      includeCoverLetter: document.getElementById('smartCLChk').checked,
      // The same instructions Tailor uses: the box plus ticked presets
      // (e.g. "I started a new job at …"), so Smart Apply's resume has them too.
      instructions: globalThis.JafInstrUI ? JafInstrUI.current() : '',
      profile: fullProfile
    }).catch(() => {});
  }

  const smartDone = async () => (await chrome.storage.local.get('smartApplyStatus')).smartApplyStatus || {};
  let base = null;   // the base resume PDF, fetched once

  // The resume (and cover letter) on whichever page asks for a file.
  async function uploadsFor(page) {
    if (!wantResume && !smartApply) return false;
    if (page > 1 && !(await jafPageWantsFile(tab.id))) return false;
    try {
      if (smartApply) {
        // Smart Apply uploads on the first page itself; walking on, wait for
        // it first, or Next would leave with the old resume (LinkedIn).
        if (page === 1 && (!allPages || !(await jafPageWantsFile(tab.id)))) return false;
        let st = {};
        for (let i = 0; i < 360 && !jafFillRun.stop; i++) {   // up to 3 minutes for tailoring
          st = await smartDone();
          if (st.state === 'done' || st.state === 'error') break;
          setStatus('Waiting for the tailored resume and cover letter before uploading them on this page…', 'loading');
          await new Promise(r => setTimeout(r, 500));
        }
        if (page === 1 && st.resumeUploaded) return true;
        const r = await chrome.runtime.sendMessage({ type: 'SMART_APPLY_REUPLOAD', tabId: tab.id });
        return !!(r && r.resumeUploaded);
      }
      if (!(data.baseResumeTex || data.pdfBase64)) return false;
      base = base || await chrome.runtime.sendMessage({ type: 'BASE_RESUME_PDF' });
      if (!base || !base.pdfBase64) { if (base && base.error) console.warn('[JAF] Base resume PDF unavailable: ' + base.error); return false; }
      const res = await jafExecuteScript({ target: { tabId: tab.id, allFrames: true }, func: injectPdfIntoFileInput, args: [base.pdfBase64, base.pdfName] });
      return res.some(r => r.result === true);
    } catch (_) { return false; }
  }

  // ── Fill, page by page ──────────────────────────────────────────────────────
  const totals = { filled: 0, written: [], pages: 0, pdf: false };
  let rep = null, stopNote = '';
  for (let page = 1; page <= 15; page++) {
    rep = null;
    let fieldsOnPage = 0;                                // filled or not: is there a form here?
    for (let attempt = 0; attempt < 3; attempt++) {     // forms that render late get a second look
      try {
        rep = await jafEngineFill(tab.id, {
          control: () => (jafFillRun && jafFillRun.stop ? 'stop' : 'run'),
          onStep: (e) => {
            const p = page > 1 ? `Page ${page}: ` : '';
            if (e.type === 'collect') { fieldsOnPage = Math.max(fieldsOnPage, e.fields); setProgress(30); setStatus(`${p}found ${e.fields} field${e.fields !== 1 ? 's' : ''}…`, 'loading'); }
            if (e.type === 'ai') { setProgress(50); setStatus(`${p}asking the AI about ${e.fields} question${e.fields !== 1 ? 's' : ''} the profile does not cover…`, 'loading'); }
            if (e.type === 'filled') setProgress(75);
          }
        });
      } catch (e) {
        setStatus('Fill failed: ' + e.message, 'error'); jafFillRun = null; resetBtn(); return;
      }
      if (rep.filled.length || rep.needsYou.length || rep.failed.length || fieldsOnPage) break;   // a page already complete is fine
      setStatus('Waiting for the form to load…', 'loading');
      await new Promise((res) => setTimeout(res, 900));
    }
    if (!rep.filled.length && !rep.needsYou.length && !rep.failed.length && !fieldsOnPage) {
      if (page === 1) {
        setStatus('No fillable fields found. Make sure you are on the application form itself (not the listing) and the fields are visible, then try again.', 'info');
        jafFillRun = null; resetBtn(); return;
      }
    }
    totals.pages = page;
    totals.filled += rep.filled.length;
    totals.written.push(...rep.filled.filter(f => f.written).map(f => f.label));
    if (await uploadsFor(page)) totals.pdf = true;
    if (!allPages || jafFillRun.stop) { if (jafFillRun.stop) stopNote = 'Stopped.'; break; }

    const step = await jafNextStep(tab.id, rep);
    if (!step.next) { stopNote = step.stop || ''; break; }
    setStatus(`Page ${page} done. Clicking "${step.next.text}"…`, 'loading');
    const moved = await jafGoNext(tab.id, step.next);
    if (!moved.ok) { stopNote = moved.message; break; }
  }

  setProgress(100);
  const pdfNote = totals.pdf ? ' + resume uploaded' : '';
  const needCount = rep.needsYou.length + rep.failed.length;
  const pagesNote = totals.pages > 1 ? ` across ${totals.pages} pages` : '';
  countBadge.textContent = `${totals.filled} filled${pagesNote}${needCount ? ` · ${needCount} need you` : ''}${pdfNote}`;
  const summary = (totals.pages > 1 ? `${totals.filled} fields filled${pagesNote}. This page: ` : '') + jafFillSummary(rep, pdfNote)
    + (totals.pages > 1 && totals.written.length ? ` Written for you on earlier pages: ${totals.written.slice(0, 4).map(l => l.slice(0, 40)).join(' · ')}.` : '');
  setStatus((stopNote ? stopNote + ' ' : '') + summary, needCount || rep.aiError ? 'info' : 'success');

  // ── Smart Apply: background worker handles tailor/compile/upload; show progress ──
  if (smartApply) {
    const renderSA = (s) => {
      if (!s) return;
      if (s.state === 'done') {
        const notes = [
          s.resumeOff ? 'resume off' : (s.resumeUploaded ? 'resume uploaded' : 'resume not uploaded on the first page'),
          s.clOff ? 'cover letter off' : (s.clSkipped ? 'no cover-letter field (skipped)' : (s.clUploaded ? 'cover letter uploaded' : 'cover letter not uploaded'))
        ];
        const errNote = s.errors && s.errors.length ? ` (${s.errors.join('; ')})` : '';
        const shown = (!s.resumeOff || (s.clTarget && !s.clOff)) && jafShowSmartApplyDocs(s);
        setStatus(`Smart Apply done: ${notes.join(' · ')}${errNote}.${shown ? ' The tailored documents are open below in Tailor Resume (download, compile or edit them there).' : ''} ${stopNote ? stopNote + ' ' : ''}${summary}`,
          (s.errors && s.errors.length) || !s.resumeUploaded ? 'info' : 'success');
      } else if (s.state === 'error') {
        setStatus('Smart Apply failed: ' + s.error, 'error');
      } else if (s.state === 'compiling') {
        setStatus('Compiling the PDFs…', 'loading');
      } else if (s.state === 'uploading') {
        setStatus('Uploading the tailored resume and cover letter…', 'loading');
      }
    };
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.smartApplyStatus) renderSA(changes.smartApplyStatus.newValue);
    });
    chrome.storage.local.get('smartApplyStatus', (d) => renderSA(d.smartApplyStatus));
  }

  jafFillRun = null;
  resetBtn();
  setTimeout(() => progressBar.classList.remove('active'), 1500);

  // Show quick-log bar so user can log this application to the tracker
  if (totals.filled > 0) {
    const logBar = document.getElementById('logBar');
    logBar.style.display = 'flex';
    // Grab page title/url for pre-filling
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      logBar.dataset.tabTitle = tab?.title || '';
      logBar.dataset.tabUrl   = tab?.url   || '';
    });
  }
}

// "Every page" and "Agree & sign for me" switches: remembered.
(() => {
  const t = document.getElementById('allPagesToggle');
  chrome.storage.local.get('fillAllPages', (d) => { if (d.fillAllPages === false) t.checked = false; });
  t.addEventListener('change', () => jafSave({ fillAllPages: t.checked }));
  const a = document.getElementById('autoAgreeToggle');
  chrome.storage.local.get('autoAgree', (d) => { a.checked = d.autoAgree === true; });
  a.addEventListener('change', () => jafSave({ autoAgree: a.checked }));
  chrome.storage.onChanged.addListener((ch) => { if (ch.autoAgree) a.checked = ch.autoAgree.newValue === true; });
})();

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
      if (st) { st.textContent = 'From Smart Apply: download or compile it below'; st.style.color = '#16a34a'; }
    }
    if (d.lastTailorCL) {
      document.getElementById('tailorCLPreview').value = d.lastTailorCL;
      document.getElementById('tailorCLPanel').style.display = 'block';
      const cs = document.getElementById('tailorCLStatus');
      if (cs) { cs.textContent = 'From Smart Apply: edit or download it below'; cs.style.color = '#16a34a'; }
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
    setStatus('' + result.error + ' Add it manually in the tracker.', 'info');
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
  btn.textContent = 'Filled';
  setTimeout(() => { btn.textContent = orig; }, 2000);
});
