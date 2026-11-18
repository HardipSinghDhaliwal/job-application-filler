// panel-wiring-5.js — event wiring and startup code (// ── Main fill action ───────────────────────────────────── …)
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

// ── Main fill action ──────────────────────────────────────────────────────────
fillBtn.addEventListener('click', async () => {
  const PROFILE_KEYS = [
    'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
    // Basic
    'fullName','email','phone','linkedin',
    'streetAddress','city','state','zipCode','country','location','county',
    'jobTitle','yearsExp','salary','workAuth','portfolio','resume','instructions',
    'certNames','baseResumeTex',
    // Legal name & ID
    'legalFirstName','middleName','legalLastName','suffix',
    'dateOfBirth','ssn',
    'secondaryPhone','secondaryPhoneType',
    'driversLicenseNumber','driversLicenseExpiry',
    'referralSource','referralName','availableStartDate',
    // Education
    'institutionType','institutionName','institutionCity','institutionState',
    'degree','graduationYear','major','minor','gpa','graduated',
    // Eligibility
    'isOver18','hasTransportation','hasDriversLicense',
    'willingOvertime','willingWeekends','willingRelocate','willingTravel',
    'canLift','willingBackgroundCheck','willingDrugTest',
    'schedulePreference','felonyRecord','felonyDetails','smsConsent','languages',
    // Voluntary
    'gender','ethnicity','race','veteranStatus','disabilityStatus',
    'snapBenefits','tanfBenefits','ssiBenefits','unemployed27weeks','vocationalRehab',
    // PDF
    'pdfBase64','pdfName','references'
  ];

  const data = await chrome.storage.local.get(PROFILE_KEYS);
  const provider = data.aiProvider || 'gemini';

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
  fillBtn.innerHTML = '<div class="spinner"></div> Scanning page...';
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
    chrome.storage.local.remove('smartApplyStatus');
    chrome.runtime.sendMessage({
      type: 'SMART_APPLY',
      tabId: tab.id,
      jobDescription: savedTailorDesc.trim(),
      includeResume: document.getElementById('smartResumeChk').checked,
      includeCoverLetter: document.getElementById('smartCLChk').checked,
      profile: data
    }).catch(() => {});
  }

  // ── Collect fields from ALL frames (handles iframes like iCIMS, Workday) ──
  // Enumerate EVERY frame (iCIMS/Workday embed the form in nested, sometimes
  // late-loading iframes) and inject per-frame — reaches srcdoc/about:blank
  // frames that allFrames can miss. Falls back to allFrames if webNavigation
  // isn't available.
  const collectEveryFrame = async () => {
    const ff = [];
    let frames = null;
    try { frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id }); } catch (_) {}
    if (frames && frames.length) {
      await Promise.all(frames.map(async (fr) => {
        try {
          const [res] = await jafExecuteScript({ target: { tabId: tab.id, frameIds: [fr.frameId] }, func: collectFormFields });
          if (res && res.result && res.result.length) for (const field of res.result) ff.push({ ...field, frameId: fr.frameId });
        } catch (_) {}
      }));
      return { fields: ff, frames: frames.length };
    }
    try {
      const res = await jafExecuteScript({ target: { tabId: tab.id, allFrames: true }, func: collectFormFields });
      let fc = 0;
      for (const fr of res) { fc++; if (fr.result && fr.result.length) for (const field of fr.result) ff.push({ ...field, frameId: fr.frameId }); }
      return { fields: ff, frames: fc };
    } catch (e) { return { fields: [], frames: 0 }; }
  };

  // Retry for a couple of seconds while the form finishes rendering.
  let formFields = [], framesScanned = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await collectEveryFrame();
    formFields = r.fields; framesScanned = r.frames;
    if (formFields.length) break;
    if (attempt < 3) {
      setStatus(`🔍 Waiting for the form to load… (${framesScanned} frame${framesScanned !== 1 ? 's' : ''} scanned)`, 'loading');
      await new Promise((res) => setTimeout(res, 800));
    }
  }

  if (formFields.length === 0) {
    setStatus(`⚠️ No fillable fields found after scanning ${framesScanned} frame${framesScanned !== 1 ? 's' : ''}. Make sure you're on the actual application form (not the listing) and the fields are visible, then try again.`, 'info');
    resetBtn(); return;
  }

  // ── Accessibility-tree enrichment (best-effort: adds axLabel/axRole) ──
  let axInfo = { enriched: 0 };
  try { axInfo = await enrichFieldsWithAX(tab.id, formFields); } catch (_) {}

  // ── Step 1: Auto-fill eligibility questions (no AI needed) ───────────────
  // Split fields into eligibility (deterministic yes/no) and AI fields
  const ELIGIBILITY_KEYWORDS = [
    '18', 'age', 'legal age', 'of age',
    'transport', 'commut', 'reliable transportation',
    'background check', 'background screen', 'drug screen', 'drug test',
    'work authoriz', 'right to work', 'authorized to work', 'legally authorized',
    'u.s. citizen', 'work in the us', 'work in the united states',
    'citizen', 'permanent resident',
    'willing to relocat', 'willing to travel',
    'lift', 'physical', 'stand for',
    'equal opportunity', 'handbook', 'policy', 'policies',
    'overtime', 'weekends', 'flexible hours', 'shift',
    'social security', 'valid driver', 'driver\'s license'
  ];

  // Consent/acknowledgment checkboxes — check them client-side, no AI needed
  const CONSENT_KEYWORDS = [
    'acknowledge', 'agree', 'certify', 'consent', 'disclosure',
    'terms', 'authorize', 'i have read', 'confirm'
  ];

  const eligibilityFields = []; // handled client-side
  const aiFields = [];           // sent to AI

  for (const field of formFields) {
    const labelLow = (field.label || '').toLowerCase();
    const isEligibility = field.type === 'radio' &&
      field.options?.some(o => /^yes$/i.test(o.trim())) &&
      ELIGIBILITY_KEYWORDS.some(kw => labelLow.includes(kw));
    const isConsentCheckbox = field.type === 'checkbox' &&
      CONSENT_KEYWORDS.some(kw => labelLow.includes(kw));
    if (isEligibility || isConsentCheckbox) {
      eligibilityFields.push(field);
    } else {
      aiFields.push(field);
    }
  }

  // Apply eligibility answers directly (pick the "Yes" option / check the box)
  let autoFilled = 0;
  if (eligibilityFields.length > 0) {
    // Group by frameId
    const eligFrameMap = {};
    for (const field of eligibilityFields) {
      if (!eligFrameMap[field.frameId]) eligFrameMap[field.frameId] = {};
      const value = field.type === 'checkbox'
        ? 'true'
        : (field.options.find(o => /^yes$/i.test(o.trim())) || 'Yes');
      eligFrameMap[field.frameId][String(field.idx)] = value;
    }
    for (const [frameId, fillMap] of Object.entries(eligFrameMap)) {
      try {
        const [res] = await jafExecuteScript({
          target: { tabId: tab.id, frameIds: [parseInt(frameId)] },
          func: applyFills,
          args: [fillMap]
        });
        autoFilled += res.result || 0;
      } catch (_) {}
    }
  }

  // ── Step 2: Send remaining fields to AI ──────────────────────────────────
  fillBtn.innerHTML = '<div class="spinner"></div> Asking AI...';
  setStatus(`🤖 Found ${formFields.length} fields (${autoFilled} auto-answered${axInfo.enriched ? ', ' + axInfo.enriched + ' AX-labeled' : ''}) — asking AI...`, 'loading');
  setProgress(50);

  // SSN never goes to an AI provider: fill it here from the saved SSN, or
  // leave it for you (listed under "Still needs you"). profile-builder.js.
  const ssnFields = aiFields.filter(f => isSsnField(f));
  const ssnFills = ssnLocalFills(ssnFields, data.ssn);
  const ssnLeft = ssnFields.filter(f => !(String(f.idx) in ssnFills)).map(f => f.label || 'Social Security number');

  // Strip frameId before sending to AI (not needed in prompt)
  const fieldsForAI = aiFields.filter(f => !ssnFields.includes(f)).map(({ frameId, ...f }) => f);

  let fills = { data: {} };
  if (fieldsForAI.length > 0) {
    try {
      fills = await chrome.runtime.sendMessage({
        type: 'FILL_FORM',
        profile: data,
        fields: fieldsForAI,
        jobDescription: savedTailorDesc || ''
      });
    } catch (e) {
      setStatus('❌ Error calling AI: ' + e.message, 'error');
      resetBtn(); return;
    }

    if (fills.error) {
      setStatus('❌ ' + fills.error, 'error');
      resetBtn(); return;
    }
  }

  fills.data = Object.assign({}, fills.data, ssnFills);

  setProgress(85);
  fillBtn.innerHTML = '<div class="spinner"></div> Filling fields...';
  setStatus('⚡ Filling fields...', 'loading');

  // ── Apply AI fills frame by frame ─────────────────────────────────────────
  // Group fill indices by frameId
  const frameMap = {}; // frameId -> { localIdx -> value }
  aiFields.forEach((field) => {
    const val = fills.data[String(field.idx)];
    if (!val || val === '__SKIP__') return;
    if (!frameMap[field.frameId]) frameMap[field.frameId] = {};
    frameMap[field.frameId][String(field.idx)] = val;
  });

  let totalFilled = autoFilled;
  for (const [frameId, fillMap] of Object.entries(frameMap)) {
    try {
      const [res] = await jafExecuteScript({
        target: { tabId: tab.id, frameIds: [parseInt(frameId)] },
        func: applyFills,
        args: [fillMap]
      });
      totalFilled += res.result || 0;
    } catch (_) { /* frame may have navigated away */ }
  }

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

  // ── Post-fill check: which required fields are still empty? ───────────────
  let unfilled = [];
  try {
    const reportResults = await jafExecuteScript({
      target: { tabId: tab.id, allFrames: true },
      func: reportEmptyRequired
    });
    unfilled = [...new Set(reportResults.flatMap(r => r.result || []))];
  } catch (_) {}
  unfilled = [...new Set([...ssnLeft, ...unfilled])];

  setProgress(100);
  const pdfNote = pdfFilled ? ' + resume PDF uploaded' : '';
  const warnNote = (fills && fills.warning) ? ` ⚠️ ${fills.warning}` : '';
  countBadge.textContent = `${totalFilled} field${totalFilled !== 1 ? 's' : ''} filled${pdfNote}`;
  if (unfilled.length) {
    const shown = unfilled.slice(0, 6).join(' · ');
    const more = unfilled.length > 6 ? ` (+${unfilled.length - 6} more)` : '';
    setStatus(`✅ ${totalFilled} filled${pdfNote}. ⚠️ Still needs you: ${shown}${more}${warnNote}`, 'info');
  } else {
    setStatus(`✅ Done! ${totalFilled} field${totalFilled !== 1 ? 's' : ''} filled${pdfNote}. Review before submitting.${warnNote}`, warnNote ? 'info' : 'success');
  }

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
        const warn = unfilled.length ? ` ⚠️ Still needs you: ${unfilled.slice(0, 4).join(' · ')}` : '';
        setStatus(`🚀 Smart Apply done: ${totalFilled} filled · ${notes.join(' · ')}${errNote}.${warn}`,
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
