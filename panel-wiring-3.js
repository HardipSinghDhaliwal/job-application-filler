// panel-wiring-3.js — event wiring and startup code (document.getElementById('tailorCompileUploadBtn').addEventLi …)
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

document.getElementById('tailorCompileUploadBtn').addEventListener('click', async () => {
  const btn    = document.getElementById('tailorCompileUploadBtn');
  const source = document.getElementById('tailorPreview').value.trim();
  if (!source) return;

  const orig = btn.textContent;
  btn.disabled = true;

  const key = srcKey(source);
  let result;
  if (lastCompiled.key === key && lastCompiled.b64) {
    // Already compiled this exact source — skip the network entirely.
    result = { pdfBase64: lastCompiled.b64 };
    btn.textContent = '⏳ Uploading...';
  } else {
    btn.textContent = '⏳ Compiling...';
    try {
      result = await chrome.runtime.sendMessage({ type: 'COMPILE_LATEX', source });
    } catch (e) {
      result = { error: (e && e.message) || 'the popup closed before the compile finished' };
    }
    if (result && !result.error && result.pdfBase64) lastCompiled = { key, b64: result.pdfBase64 };
  }

  if (!result || result.error || !result.pdfBase64) {
    btn.disabled = false;
    btn.textContent = '❌ Compile failed';
    document.getElementById('tailorStatus').textContent = '❌ ' + reportCompileFailure(result, 'tailored resume compile') + ' — details below; press again to retry.';
    document.getElementById('tailorStatus').style.color = '#b91c1c';
    setTimeout(() => { btn.textContent = orig; }, 3000);
    return;
  }

  btn.textContent = '⏳ Uploading...';
  const pdfName = await candidateFileName('Resume.pdf');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let ok = false;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: injectPdfIntoFileInput,
      args: [result.pdfBase64, pdfName]
    });
    ok = results.some(r => r.result === true);
  } catch (_) {}

  btn.disabled = false;
  btn.textContent = ok ? '✅ Uploaded!' : '⚠️ No upload field found';
  if (!ok) {
    const st = document.getElementById('tailorStatus');
    st.textContent = '✅ PDF compiled and kept. Click the resume upload box on the page, then press this button again — it will upload instantly (no recompile).';
    st.style.color = '#b45309';
  }
  setTimeout(() => { btn.textContent = orig; }, 3000);
  if (ok) saveTailoredHistory();
});

// Copy LaTeX to clipboard and open Overleaf in a new tab
document.getElementById('tailorOverleafBtn').addEventListener('click', () => {
  const text = document.getElementById('tailorPreview').value.trim();
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    chrome.tabs.create({ url: 'https://www.overleaf.com/project' });
  });
});

// Inject the tailored resume as a PDF into the page's resume upload field
document.getElementById('tailorUploadBtn').addEventListener('click', async () => {
  const text = document.getElementById('tailorPreview').value.trim();
  const btn  = document.getElementById('tailorUploadBtn');
  if (!text) return;
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳';

  const pdfB64 = btoa(unescape(encodeURIComponent(resumeToPdf(text))));
  const pdfName = await candidateFileName('Resume.pdf');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let ok = false;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: injectPdfIntoFileInput,
      args: [pdfB64, pdfName]
    });
    ok = results.some(r => r.result === true);
  } catch (_) {}

  btn.textContent = ok ? '✅ Uploaded!' : '⚠️ No file input found';
  btn.disabled = false;
  setTimeout(() => { btn.textContent = orig; }, 2500);
  if (ok) saveTailoredHistory();
});

document.getElementById('emailToggleBtn').addEventListener('click', () => {
  const section = document.getElementById('emailSection');
  section.classList.toggle('open');
  // Close other sections
  document.getElementById('tailorSection').classList.remove('open');
  document.getElementById('certsSection').classList.remove('open');
  document.getElementById('tailorToggleBtn').textContent = '✨ Tailor Resume';
  document.getElementById('certsToggleBtn').textContent  = '📜 Certs';
  document.getElementById('emailToggleBtn').textContent =
    section.classList.contains('open') ? '✖ Close' : '📧 Email Application';
});

document.getElementById('genEmailBtn').addEventListener('click', async () => {
  const recipient = document.getElementById('recipientEmail').value.trim();
  if (!recipient) {
    document.getElementById('emailStatus').textContent = '❌ Enter a recipient email first.';
    document.getElementById('emailStatus').style.color = '#b91c1c';
    return;
  }

  const PROFILE_KEYS = [
    'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
    'fullName','email','phone','location','jobTitle',
    'resume','instructions','pdfBase64','references','baseResumeTex'
  ];
  const data = await chrome.storage.local.get(PROFILE_KEYS);
  const provider = data.aiProvider || 'gemini';

  if (provider === 'gemini' && !data.geminiKey) { setStatus('❌ No Gemini key. Click ⚙️ Settings.', 'error'); return; }
  if (provider === 'claude' && !data.apiKey)    { setStatus('❌ No Claude key. Click ⚙️ Settings.', 'error'); return; }

  const genBtn = document.getElementById('genEmailBtn');
  genBtn.disabled = true;
  genBtn.textContent = '⏳ Writing email...';

  const jobDesc = document.getElementById('emailJobDesc').value.trim();

  let result;
  try {
    result = await chrome.runtime.sendMessage({
      type: 'GENERATE_EMAIL',
      profile: data,
      jobDescription: jobDesc,
      recipientEmail: recipient
    });
  } catch (e) {
    document.getElementById('emailStatus').textContent = '❌ ' + e.message;
    document.getElementById('emailStatus').style.color = '#b91c1c';
    genBtn.disabled = false;
    genBtn.textContent = '✉️ Write Email';
    return;
  }

  genBtn.disabled = false;
  genBtn.textContent = '✉️ Write Email';

  if (result.error) {
    document.getElementById('emailStatus').textContent = '❌ ' + result.error;
    document.getElementById('emailStatus').style.color = '#b91c1c';
    return;
  }

  generatedEmail = result;
  document.getElementById('emailSubjectPreview').textContent = '📨 ' + result.subject;
  document.getElementById('emailBodyPreview').textContent = result.body;
  document.getElementById('emailPreviewBox').style.display = 'block';
  document.getElementById('emailStatus').textContent = '';
});

document.getElementById('editEmailBtn').addEventListener('click', () => {
  if (!generatedEmail) return;
  const newBody = prompt('Edit email body:', generatedEmail.body);
  if (newBody !== null) {
    generatedEmail.body = newBody;
    document.getElementById('emailBodyPreview').textContent = newBody;
  }
});

document.getElementById('copyEmailBtn').addEventListener('click', () => {
  if (!generatedEmail) return;
  const text = `Subject: ${generatedEmail.subject}\n\n${generatedEmail.body}`;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById('copyEmailBtn');
    btn.textContent = '✅ Copied!';
    setTimeout(() => { btn.textContent = '📋 Copy'; }, 2000);
  });
});

document.getElementById('sendEmailBtn').addEventListener('click', async () => {
  if (!generatedEmail) return;

  const recipient = document.getElementById('recipientEmail').value.trim();
  const sendBtn   = document.getElementById('sendEmailBtn');
  const statusEl  = document.getElementById('emailStatus');

  sendBtn.disabled = true;
  sendBtn.textContent = '⏳ Sending...';
  statusEl.textContent = '';
  statusEl.style.color = '#555';

  const data = await chrome.storage.local.get(['pdfBase64', 'pdfName', 'fullName']);

  const attachResume = document.getElementById('popupAttachResume').checked;
  const attachCL     = document.getElementById('popupAttachCL').checked;
  const coverLetterText = attachCL
    ? (document.getElementById('popupCLPreview').value.trim() || null)
    : null;

  if (attachCL && !coverLetterText) {
    statusEl.textContent = '⚠️ Click Generate first to create your cover letter.';
    statusEl.style.color = '#92400e';
    sendBtn.disabled = false;
    sendBtn.textContent = '🚀 Send Email';
    return;
  }

  // Tailored resume override — always the LaTeX-compiled version (LaTeX-only).
  const useTailored   = document.getElementById('useTailoredResume').checked;
  const tStore        = await chrome.storage.local.get('lastTailoredLatex');
  const tailoredLatex = (tStore.lastTailoredLatex || '').trim();

  if (useTailored && !tailoredLatex) {
    statusEl.textContent = '⚠️ Generate a tailored resume first — click ✨ Tailor Resume.';
    statusEl.style.color = '#92400e';
    sendBtn.disabled = false;
    sendBtn.textContent = '🚀 Send Email';
    return;
  }

  let sendPdfBase64 = null;
  let sendPdfName   = null;
  if (attachResume && !useTailored) {
    statusEl.textContent = '⏳ Preparing resume PDF...';
    const base = await chrome.runtime.sendMessage({ type: 'BASE_RESUME_PDF' }).catch(e => ({ error: e.message }));
    if (!base || base.error || !base.pdfBase64) {
      statusEl.textContent = '❌ Resume PDF unavailable: ' + ((base && base.error) || 'no response') + ' Untick "Attach resume" or try again.';
      statusEl.style.color = '#b91c1c';
      sendBtn.disabled = false;
      sendBtn.textContent = '🚀 Send Email';
      return;
    }
    sendPdfBase64 = base.pdfBase64;
    sendPdfName   = base.pdfName;
  }
  if (useTailored) {
    statusEl.textContent = '⏳ Compiling resume PDF...';
    const comp = await chrome.runtime.sendMessage({ type: 'COMPILE_LATEX', source: tailoredLatex }).catch(() => null);
    if (comp && !comp.error && comp.pdfBase64) {
      sendPdfBase64 = comp.pdfBase64;
      sendPdfName   = await candidateFileName('Resume.pdf');
    } else {
      statusEl.textContent = '❌ Resume compile failed: ' + reportCompileFailure(comp, 'email resume compile') + ' — see details below.';
      statusEl.style.color = '#b91c1c';
      sendBtn.disabled = false;
      sendBtn.textContent = '🚀 Send Email';
      return;
    }
  }

  // Cover letter: always attached as a LaTeX-compiled PDF (matching the resume)
  let clAttachment  = null;
  let clTextForSend = null;
  if (coverLetterText) {
    statusEl.textContent = '⏳ Compiling cover letter PDF...';
    const b64 = await clPdfBase64(coverLetterText);
    if (!b64) {
      statusEl.textContent = '❌ Cover letter compile failed — try again.';
      statusEl.style.color = '#b91c1c';
      sendBtn.disabled = false;
      sendBtn.textContent = '🚀 Send Email';
      return;
    }
    clAttachment = { name: await candidateFileName('Cover_Letter.pdf'), base64: b64, mime: 'application/pdf' };
  }

  // SOQ (Statement of Qualifications) — attach as a LaTeX-compiled PDF if selected
  let soqAttachment = null;
  if (document.getElementById('popupAttachSOQ').checked) {
    const soqStore = await chrome.storage.local.get('lastSOQ');
    const soqText  = (soqStore.lastSOQ || '').trim();
    if (!soqText) {
      statusEl.textContent = '⚠️ Generate an SOQ first — click 🏛️ SOQ.';
      statusEl.style.color = '#92400e';
      sendBtn.disabled = false; sendBtn.textContent = '🚀 Send Email'; return;
    }
    statusEl.textContent = '⏳ Compiling SOQ PDF...';
    const b64 = await soqPdfBase64(soqText);
    if (!b64) {
      statusEl.textContent = '❌ SOQ compile failed — try again.';
      statusEl.style.color = '#b91c1c';
      sendBtn.disabled = false; sendBtn.textContent = '🚀 Send Email'; return;
    }
    soqAttachment = { name: await candidateFileName('SOQ.pdf'), base64: b64, mime: 'application/pdf' };
  }

  const extra = [];
  if (document.getElementById('popupAttachCerts').checked && popupCerts.length) {
    popupCerts.forEach(c => extra.push({ name: c.name, base64: c.base64, mime: 'application/pdf' }));
  }
  if (clAttachment) extra.push(clAttachment);
  if (soqAttachment) extra.push(soqAttachment);

  let result;
  try {
    result = await chrome.runtime.sendMessage({
      type:            'SEND_EMAIL',
      to:              recipient,
      subject:         generatedEmail.subject,
      body:            generatedEmail.body,
      pdfBase64:       sendPdfBase64,
      pdfName:         sendPdfName,
      coverLetterText: clTextForSend,
      coverLetterName: clTextForSend ? await candidateFileName('Cover_Letter.txt') : null,
      extraAttachments: extra.length ? extra : null,
      senderName:      data.fullName || '',
      fromEmail:       document.getElementById('fromEmailSelect')?.value || null
    });
  } catch (e) {
    statusEl.textContent = '❌ ' + e.message;
    statusEl.style.color = '#b91c1c';
    sendBtn.disabled = false;
    sendBtn.textContent = '🚀 Send Email';
    return;
  }

  sendBtn.disabled = false;
  sendBtn.textContent = '🚀 Send Email';

  if (result.error) {
    statusEl.textContent = '❌ ' + result.error;
    statusEl.style.color = '#b91c1c';
  } else {
    statusEl.textContent = '✅ Email sent successfully!';
    statusEl.style.color = '#16a34a';
    sendBtn.textContent = '✅ Sent!';
    setTimeout(() => { sendBtn.textContent = '🚀 Send Email'; }, 4000);
    if (useTailored && tailoredText) saveTailoredHistory();
  }
});

// Copy cover letter
// ── Easy Apply ────────────────────────────────────────────────────────────────
// Show Easy Apply button when content script detects it on the page
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'EASY_APPLY_DETECTED') {
    const btn = document.getElementById('easyApplyBtn');
    btn.style.display = 'block';
    btn.textContent = msg.platform === 'linkedin'
      ? '⚡ LinkedIn Easy Apply'
      : '⚡ Indeed Easy Apply';
  }
});

// Also check on popup open (in case content script already sent the event)
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  if (!tab) return;
  chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const LINKEDIN = ['button[aria-label*="Easy Apply"]','.jobs-apply-button--top-card','.jobs-s-apply button'];
      const INDEED   = ['#indeedApplyButton','[data-testid="indeedApplyButton"]','.indeed-apply-button'];
      for (const s of LINKEDIN) if (document.querySelector(s)) return 'linkedin';
      for (const s of INDEED)   if (document.querySelector(s)) return 'indeed';
      return null;
    }
  }).then(([res]) => {
    if (res?.result) {
      const btn = document.getElementById('easyApplyBtn');
      btn.style.display = 'block';
      btn.textContent = res.result === 'linkedin' ? '⚡ LinkedIn Easy Apply' : '⚡ Indeed Easy Apply';
    }
  }).catch(() => {});
});

document.getElementById('easyApplyBtn').addEventListener('click', async () => {
  const btn = document.getElementById('easyApplyBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Starting...';
  setStatus('⚡ Auto-filling Easy Apply form...', 'loading');

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // Handle fill-step messages from content script
  const fillStepHandler = async (msg, _sender, sendResponse) => {
    if (msg.type !== 'EASY_APPLY_FILL_STEP') return;
    // Run fill on the current visible frame
    try {
      const [fieldsRes] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: collectFormFields
      });
      if (!fieldsRes.result?.length) { sendResponse({ filled: 0 }); return true; }
      try { await enrichFieldsWithAX(tab.id, fieldsRes.result); } catch (_) {}

      const PROFILE_KEYS = [
        'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
        'fullName','email','phone','linkedin','streetAddress','city','state',
        'zipCode','country','location','jobTitle','yearsExp','salary','workAuth',
        'legalFirstName','middleName','legalLastName','dateOfBirth',
        'isOver18','hasTransportation','willingBackgroundCheck','willingDrugTest',
        'resume','pdfBase64','references','certNames','baseResumeTex'
      ];
      const data = await chrome.storage.local.get(PROFILE_KEYS);
      const { savedTailorDesc: jd } = await chrome.storage.local.get('savedTailorDesc');
      const fills = await chrome.runtime.sendMessage({
        type: 'FILL_FORM', profile: data, fields: fieldsRes.result, jobDescription: jd || ''
      });
      if (fills.data) {
        const fillMap = {};
        fieldsRes.result.forEach(f => {
          const v = fills.data[String(f.idx)];
          if (v && v !== '__SKIP__') fillMap[String(f.idx)] = v;
        });
        await chrome.scripting.executeScript({
          target: { tabId: tab.id }, func: applyFills, args: [fillMap]
        });
      }
      sendResponse({ filled: Object.keys(fills.data || {}).length });
    } catch (e) { sendResponse({ error: e.message }); }
    return true;
  };
  chrome.runtime.onMessage.addListener(fillStepHandler);

  let result;
  try {
    result = await chrome.tabs.sendMessage(tab.id, { type: 'START_EASY_APPLY' });
  } catch (e) {
    setStatus('❌ Easy Apply failed: ' + e.message, 'error');
    btn.disabled = false; btn.textContent = '⚡ Easy Apply';
    chrome.runtime.onMessage.removeListener(fillStepHandler);
    return;
  }

  chrome.runtime.onMessage.removeListener(fillStepHandler);
  btn.disabled = false; btn.textContent = '⚡ Easy Apply';

  if (result?.error) { setStatus('❌ ' + result.error, 'error'); return; }

  if (result?.status === 'ready_to_submit') {
    // Show confirm bar — do NOT auto-submit
    setStatus('✅ All fields filled! Review the application, then confirm.', 'success');
    document.getElementById('easyApplyConfirm').style.display = 'block';
  }
});

document.getElementById('eaCancelBtn').addEventListener('click', () => {
  document.getElementById('easyApplyConfirm').style.display = 'none';
  setStatus('Easy Apply cancelled.', 'info');
});
