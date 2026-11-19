// Background service worker: the message router, the side panel, the PDF
// offscreen document. The handlers live in the bg-*.js files (split out of
// this file in v1.56.0) and in the shared modules, all loaded here, before
// anything below runs.
importScripts(
  'storage.js', 'latex-guard.js', 'profile-builder.js',
  'sync-auth.js', 'sync-api.js', 'sync-crypto.js',
  'sync-jobs.js', 'sync-merge.js', 'sync-settings.js', 'sync-history.js', 'sync-secure.js', 'sync-engine.js',
  'usage-tracking.js', 'resume-check.js', 'tailor-instructions.js', 'history.js',
  'docgen.js', 'page-inject.js',
  'bg-common.js', 'bg-providers.js', 'bg-analyze.js', 'bg-fill.js', 'bg-writing.js',
  'bg-tailor.js', 'bg-latex.js', 'bg-smart-apply.js', 'bg-gmail.js',
  'job-scan.js'
);

// Sync runs on an alarm, never a timer: the service worker sleeps and a
// setInterval dies with it. Listeners must be registered at top level so a
// woken worker re-attaches them before the alarm is delivered.
// ── Side panel ──────────────────────────────────────────────────────────────
// The toolbar icon opens the docked panel instead of a popup. A popup closes
// on blur, which made the core workflow impossible: you cannot click around a
// job posting — scroll it, follow a link, switch tabs — while a popup is open,
// because the first click on the page dismisses it.
//
// This only works because the manifest has NO default_popup. Chrome's action
// docs are explicit: "This event will not fire if the action has a popup", and
// the same precedence makes openPanelOnActionClick inert. It is genuinely
// either/or, so the popup was removed rather than kept alongside.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((error) => console.warn('[JAF] Side panel behavior not set:', error?.message));

JafSyncEngine.attachListeners();

JafAuth.isSignedIn().then(signedIn => { if (signedIn) JafSyncEngine.start(); });

// ── Token usage instrumentation ──────────────────────────────────────────────
// Called by each provider function the moment its response body is in hand and
// BEFORE any JSON parsing that could throw — a reply that fails to parse still
// consumed tokens, and logging after the parse would silently under-count
// exactly the calls that went wrong. Never throws: tracking is best-effort and
// must not be able to fail an AI call.
function trackUsage(provider, json, requestedModel, meta) {
  try {
    const usage = UsageTracking.extractUsage(provider, json, requestedModel);
    UsageTracking.recordUsage({ ...usage, feature: (meta && meta.feature) || 'unknown' });
    return usage;
  } catch (_) {
    return null;
  }
}

const PDF_OFFSCREEN_PATH = 'pdf-offscreen.html';

let pdfOffscreenCreating = null;

async function ensurePdfOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(PDF_OFFSCREEN_PATH);
  let exists = false;

  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    exists = contexts.length > 0;
  } else if (typeof clients !== 'undefined') {
    const extensionClients = await clients.matchAll();
    exists = extensionClients.some(client => client.url === offscreenUrl);
  }

  if (exists) return;
  if (!pdfOffscreenCreating) {
    pdfOffscreenCreating = chrome.offscreen.createDocument({
      url: PDF_OFFSCREEN_PATH,
      reasons: ['WORKERS'],
      justification: 'Parse text from resume and job-posting PDF files locally.'
    }).finally(() => {
      pdfOffscreenCreating = null;
    });
  }
  await pdfOffscreenCreating;
}

function encodeBase64Bytes(bytes) {
  const chunks = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return btoa(chunks.join(''));
}

async function parsePdfBase64Offscreen(pdfBase64, maxChars, withPages = false) {
  await ensurePdfOffscreenDocument();
  const response = await chrome.runtime.sendMessage({
    target: 'pdf-offscreen',
    type: 'PARSE_PDF_TEXT',
    pdfBase64,
    maxChars
  });
  if (!response || response.error) {
    throw new Error(response?.error || 'The local PDF parser did not respond.');
  }
  const text = String(response.text || '').trim();
  return withPages ? { text, pages: Number(response.pages) || null } : text;
}

async function parsePdfBytesOffscreen(bytes, maxChars) {
  return parsePdfBase64Offscreen(encodeBase64Bytes(bytes), maxChars);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'JOB_SCAN_PREFLIGHT') {
    handleJobScanPreflight(msg)
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ error: err.message, code: err.code || '' }));
    return true;
  }

  if (msg.type === 'JOB_SCAN_START') {
    handleJobScanStart(msg)
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ error: err.message, code: err.code || '' }));
    return true;
  }

  if (msg.type === 'JOB_SCAN_GET_STATE') {
    getJobScanState()
      .then(state => sendResponse({ state }))
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'JOB_SCAN_PAUSE') {
    pauseJobScan()
      .then(state => sendResponse({ state }))
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'JOB_SCAN_RESUME') {
    resumeJobScan()
      .then(state => sendResponse({ state }))
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'JOB_SCAN_CANCEL') {
    cancelJobScan()
      .then(state => sendResponse({ state }))
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'JAF_AI') {
    handleEngineAI(msg.system, msg.user)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'GENERATE_EMAIL') {
    handleGenerateEmail(msg.profile, msg.jobDescription, msg.recipientEmail)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'SEND_EMAIL') {
    handleSendEmail(msg)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'GENERATE_COVER_LETTER') {
    handleCoverLetter(msg.profile, msg.jobDescription, msg.style || 'A', msg.instructions || '')
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'ANALYZE_JOB') {
    handleAnalyzeJob(msg.profile, msg.jobDescription)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'SYNC_GMAIL') {
    handleSyncGmail(msg.profile)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'DETECT_GMAIL_ACCOUNT') {
    detectGmailAccount(msg.clientId)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'GENERATE_FOLLOWUP') {
    handleGenerateFollowup(msg.profile, msg.application)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'SEND_FOLLOWUP') {
    handleSendEmail(msg)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'GENERATE_TAILORED_RESUME') {
    handleTailorResume(msg.profile, msg.jobDescription, msg.format || 'text', msg.fixKeywords || null, msg.currentDraft || null, msg.instructions || '')
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'OPEN_SIDE_PANEL') {
    (async () => {
      try {
        const windowId = msg.windowId ?? sender.tab?.windowId
          ?? (await chrome.windows.getCurrent()).id;
        await chrome.sidePanel.open({ windowId });
        sendResponse({ ok: true });
      } catch (error) {
        sendResponse({ error: error.message });
      }
    })();
    return true;
  }

  if (msg.type === 'BASE_RESUME_PDF') {
    getBaseResumePdf({ from: msg.from })
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ error: err.message || String(err) }));
    return true;
  }

  // Which resume is in use and its text (Resume check, self-test).
  if (msg.type === 'RESUME_CONTEXT') {
    (async () => {
      try {
        const ctx = await resumeContext({});
        let text = '';
        try { text = await resumeTextFor({}, ctx); } catch (_) {}
        sendResponse({ mode: ctx.mode, text, hasTex: !!ctx.tex, hasPdf: !!ctx.pdfBase64 });
      } catch (err) { sendResponse({ error: err.message || String(err) }); }
    })();
    return true;
  }

  // Resume check, item 7: compile (cached by source hash, so a later
  // Compile & Upload costs nothing) and extract the text an ATS would read.
  if (msg.type === 'ATS_TEXT_CHECK') {
    (async () => {
      try {
        const compiled = await handleCompileLatex(msg.source);
        const { text, pages } = await parsePdfBase64Offscreen(compiled.pdfBase64, 60000, true);
        sendResponse({ text, pages, pdfBase64: compiled.pdfBase64 });
      } catch (err) {
        sendResponse({ error: err.message || String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'COMPILE_LATEX') {
    handleCompileLatex(msg.source)
      .then(result => sendResponse(result))
      // Carry the structured diagnosis across the message boundary. An Error
      // does not survive sendResponse, so the fields the UI needs to show a
      // real error (line, excerpt, full log) have to be copied out by hand.
      .catch(err => sendResponse({
        error: err.message,
        latex: err.latex ? {
          detail: err.latex.detail,
          line: err.latex.line,
          excerpt: err.latex.excerpt,
          log: String(err.latex.log || '').slice(0, 60000),
          warnings: err.latex.validation?.warnings || []
        } : null
      }));
    return true;
  }

  if (msg.type === 'GENERATE_SOQ') {
    handleGenerateSOQ(msg.profile, msg.jobDescription, msg.soqPrompt)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'SMART_APPLY_REUPLOAD') {
    handleSmartReupload(msg.tabId)
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'SMART_APPLY') {
    handleSmartApply(msg.tabId, msg.jobDescription, msg.profile, { includeResume: msg.includeResume, includeCoverLetter: msg.includeCoverLetter, instructions: msg.instructions })
      .catch(err => chrome.storage.local.set({
        smartApplyStatus: { state: 'error', error: err.message, ts: Date.now() }
      }));
    sendResponse({ started: true });
    return false;
  }
});
