// panel-wiring-4.js — event wiring and startup code (document.getElementById('eaSubmitBtn').addEventListener('cli …)
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

document.getElementById('eaSubmitBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const confirmBar = document.getElementById('easyApplyConfirm');
  confirmBar.style.display = 'none';

  let result;
  try {
    result = await chrome.tabs.sendMessage(tab.id, { type: 'EASY_APPLY_SUBMIT' });
  } catch (e) {
    setStatus('❌ Submit failed: ' + e.message, 'error'); return;
  }

  if (result?.error) { setStatus('❌ ' + result.error, 'error'); return; }

  setStatus('🎉 Application submitted! Don\'t forget to log it.', 'success');
  // Show log bar
  const logBar = document.getElementById('logBar');
  logBar.style.display = 'flex';
  chrome.tabs.query({ active: true, currentWindow: true }, ([t]) => {
    logBar.dataset.tabTitle = t?.title || '';
    logBar.dataset.tabUrl   = t?.url   || '';
  });
});

// Fill cover letter into any cover letter field on the page
// Clear all filled fields (all frames)
document.getElementById('clearBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: () => {
      document.querySelectorAll('[data-ai-filled]').forEach(el => {
        el.value = '';
        el.style.backgroundColor = '';
        delete el.dataset.aiFilled;
      });
    }
  });
  setStatus('Fields cleared.', 'info');
});

// ── Smart Apply ───────────────────────────────────────────────────────────────
// Persist toggle
chrome.storage.local.get('smartApplyEnabled', (d) => {
  if (d.smartApplyEnabled === false) document.getElementById('smartApplyToggle').checked = false;
});

document.getElementById('smartApplyToggle').addEventListener('change', (e) => {
  jafSave({ smartApplyEnabled: e.target.checked });
});

chrome.storage.local.get(['smartResumeEnabled', 'smartCLEnabled'], (d) => {
  if (d.smartResumeEnabled === false) document.getElementById('smartResumeChk').checked = false;
  if (d.smartCLEnabled === false) document.getElementById('smartCLChk').checked = false;
});

document.getElementById('smartResumeChk').addEventListener('change', (e) => jafSave({ smartResumeEnabled: e.target.checked }));

document.getElementById('smartCLChk').addEventListener('change', (e) => jafSave({ smartCLEnabled: e.target.checked }));

// ── SOQ (Statement of Qualifications) — government-job narrative response ────
document.getElementById('soqToggleBtn').addEventListener('click', () => {
  const section = document.getElementById('soqSection');
  section.classList.toggle('open');
  document.getElementById('soqToggleBtn').textContent =
    section.classList.contains('open') ? '✖ Close' : '🏛️ SOQ';
  ['emailSection', 'analyzeSection', 'tailorSection', 'certsSection'].forEach(id =>
    document.getElementById(id).classList.remove('open'));
  document.getElementById('emailToggleBtn').textContent   = '📧 Email';
  document.getElementById('analyzeToggleBtn').textContent = '🎯 Job Fit';
  document.getElementById('tailorToggleBtn').textContent  = '✨ Tailor Resume';
  document.getElementById('certsToggleBtn').textContent   = '📜 Certs';
});

// Close the SOQ section when any other toggle is clicked (added as a second
// listener so the existing handlers stay untouched).
['emailToggleBtn','analyzeToggleBtn','tailorToggleBtn','certsToggleBtn'].forEach(id => {
  const b = document.getElementById(id);
  if (b) b.addEventListener('click', () => {
    const s = document.getElementById('soqSection');
    if (s && s.classList.contains('open')) { s.classList.remove('open'); document.getElementById('soqToggleBtn').textContent = '🏛️ SOQ'; }
  });
});

document.getElementById('soqPromptInput').addEventListener('input', (e) => {
  jafSave({ savedSoqPrompt: e.target.value });
});

document.getElementById('soqPreview').addEventListener('input', (e) => {
  chrome.storage.local.set({ lastSOQ: e.target.value });
  updateSoqWordCount();
  updateSoqEmailHint(e.target.value);
});

chrome.storage.local.get(['savedSoqPrompt', 'lastSOQ'], (d) => {
  if (d.savedSoqPrompt) document.getElementById('soqPromptInput').value = d.savedSoqPrompt;
  if (d.lastSOQ) {
    document.getElementById('soqPreview').value = d.lastSOQ;
    document.getElementById('soqPanel').style.display = 'block';
  }
  updateSoqWordCount();
  updateSoqEmailHint(d.lastSOQ);
});

document.getElementById('genSoqBtn').addEventListener('click', async () => {
  const promptEl  = document.getElementById('soqPromptInput');
  const soqPrompt = promptEl.value.trim();
  const statusEl  = document.getElementById('soqStatus');
  const panel     = document.getElementById('soqPanel');
  const preview   = document.getElementById('soqPreview');
  const btn       = document.getElementById('genSoqBtn');

  if (!soqPrompt) {
    statusEl.textContent = '❌ Paste the SOQ prompt(s)/criteria from the posting first.';
    statusEl.style.color = '#b91c1c';
    return;
  }

  const PROFILE_KEYS = [
    'apiKey','geminiKey','groqKey','cerebrasKey','openrouterKey','deepseekKey','cerebrasModel','openrouterModel','deepseekModel','aiProvider','fastProvider','qualityProvider',
    'fullName','email','phone','location','jobTitle',
    'resume','instructions','pdfBase64','references','baseResumeTex'
  ];
  const data = await chrome.storage.local.get(PROFILE_KEYS);
  const provider = data.aiProvider || 'gemini';

  if (provider === 'gemini' && !data.geminiKey) { statusEl.textContent = '❌ No Gemini API key. Click ⚙️ Settings.'; statusEl.style.color = '#b91c1c'; return; }
  if (provider === 'claude' && !data.apiKey)    { statusEl.textContent = '❌ No Claude API key. Click ⚙️ Settings.'; statusEl.style.color = '#b91c1c'; return; }
  if (provider === 'groq'   && !data.groqKey)   { statusEl.textContent = '❌ No Groq API key. Click ⚙️ Settings.'; statusEl.style.color = '#b91c1c'; return; }
  if (!data.resume && !data.pdfBase64 && !data.baseResumeTex) { statusEl.textContent = '❌ No resume found. Click ⚙️ Settings.'; statusEl.style.color = '#b91c1c'; return; }

  const { savedTailorDesc } = await chrome.storage.local.get('savedTailorDesc');
  const jobDescription = savedTailorDesc || '';

  btn.disabled = true;
  btn.textContent = '⏳ Writing SOQ...';
  statusEl.textContent = '⏳ Working...';
  statusEl.style.color = 'var(--ink-secondary)';

  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: 'GENERATE_SOQ', profile: data, jobDescription, soqPrompt });
  } catch (e) {
    result = { error: e.message };
  }

  btn.disabled = false;
  btn.textContent = '✨ Generate SOQ';

  if (result.error) {
    statusEl.textContent = '❌ ' + result.error;
    statusEl.style.color = '#b91c1c';
    return;
  }

  preview.value = result.text || '';
  panel.style.display = 'block';
  chrome.storage.local.set({ lastSOQ: result.text || '' });
  updateSoqWordCount();
  updateSoqEmailHint(result.text);
  statusEl.textContent = '✅ Ready — edit if needed';
  statusEl.style.color = '#16a34a';
});

document.getElementById('soqCopyBtn').addEventListener('click', () => {
  const text = document.getElementById('soqPreview').value;
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById('soqCopyBtn');
    btn.textContent = '✅ Copied!';
    setTimeout(() => { btn.textContent = '📋 Copy'; }, 2000);
  });
});

document.getElementById('soqPdfBtn').addEventListener('click', async () => {
  const text = document.getElementById('soqPreview').value.trim();
  const btn  = document.getElementById('soqPdfBtn');
  if (!text) return;
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Compiling...';
  const b64 = await soqPdfBase64(text);
  if (!b64) { btn.disabled = false; btn.textContent = '❌ compile failed — try again'; setTimeout(() => { btn.textContent = orig; }, 2500); return; }
  downloadBase64(b64, await candidateFileName('SOQ.pdf'), 'application/pdf');
  btn.disabled = false;
  btn.textContent = '✅ Downloaded!';
  setTimeout(() => { btn.textContent = orig; }, 2000);
});

document.getElementById('soqUploadBtn').addEventListener('click', async () => {
  const text = document.getElementById('soqPreview').value.trim();
  const btn  = document.getElementById('soqUploadBtn');
  if (!text) return;
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Compiling...';
  const b64 = await soqPdfBase64(text);
  if (!b64) { btn.disabled = false; btn.textContent = '❌ compile failed — try again'; setTimeout(() => { btn.textContent = orig; }, 2500); return; }
  btn.textContent = '⏳ Uploading...';
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let ok = false;
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: injectSoqPdfIntoFileInput, args: [b64, await candidateFileName('SOQ.pdf')] });
    ok = results.some(r => r.result === true);
  } catch (_) {}
  btn.disabled = false;
  btn.textContent = ok ? '✅ Uploaded!' : '⚠️ No SOQ field found';
  setTimeout(() => { btn.textContent = orig; }, 2500);
});
