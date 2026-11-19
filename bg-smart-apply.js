// bg-smart-apply.js — Smart Apply: tailor → compile → upload inside the worker
//
// Part of the service worker: background.js loads it with importScripts.
// Moved verbatim from background.js in v1.56.0.

// ── SMART APPLY: tailor → compile → upload, all inside the service worker ────
// Runs here so it survives the popup closing (any click on the page closes it).
function bgFileSafeName(fullName, suffix) {
  const base = (fullName || '').trim().replace(/[^A-Za-z0-9 ]/g, '').replace(/\s+/g, '_');
  return (base ? base + '_' : '') + suffix;
}

function bgTextToB64(s) { return btoa(unescape(encodeURIComponent(s))); }

async function bgInjectWithRetry(tabId, func, args, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, args });
      if (res.some(r => r.result === true)) return true;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 1500));
  }
  return false;
}

async function scanForCLTarget(tabId) {
  for (let i = 0; i < 2; i++) {
    try {
      const res = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: scanCoverLetterTarget });
      const vals = res.map(r => r.result).filter(Boolean);
      if (vals.includes('file')) return 'file';
      if (vals.includes('textarea')) return 'textarea';
    } catch (_) {}
    await new Promise(r => setTimeout(r, 700));
  }
  return null;
}

// tabId → the documents the last Smart Apply made for that tab.
const smartApplyCache = new Map();

// A later page of the same application asks for files (Fill walks the
// pages): put the tailored resume and cover letter there too.
async function handleSmartReupload(tabId) {
  const c = smartApplyCache.get(tabId);
  if (!c) return { resumeUploaded: false, clUploaded: false, none: true };
  let resumeUploaded = false, clUploaded = false;
  if (c.resumePdf) resumeUploaded = await bgInjectWithRetry(tabId, injectPdfIntoFileInput, [c.resumePdf, bgFileSafeName(c.name, 'Resume.pdf')], 1);
  const target = await scanForCLTarget(tabId);
  if (target === 'file' && c.clPdf) clUploaded = await bgInjectWithRetry(tabId, injectCoverPdfIntoFileInput, [c.clPdf, bgFileSafeName(c.name, 'Cover_Letter.pdf')], 1);
  else if (target === 'textarea' && c.clText) clUploaded = await bgInjectWithRetry(tabId, injectCoverTextIntoTextarea, [c.clText], 1);
  return { resumeUploaded, clUploaded };
}

async function handleSmartApply(tabId, jobDescription, profile, opts = {}) {
  const setP = (state, extra = {}) =>
    chrome.storage.local.set({ smartApplyStatus: { state, ts: Date.now(), tabId, ...extra } });

  await setP('generating');
  // LaTeX-only: uses the saved template when present, otherwise fresh LaTeX.
  // No built-in-generator fallbacks — compile failures are reported as errors.
  const stored = await new Promise(r => chrome.storage.local.get('lastCoverLetterStyle', r));
  const clStyle = stored.lastCoverLetterStyle || 'A';

  // Only make a cover letter if the form has somewhere to put one — avoids
  // wasting tokens + a compile when there's no CL slot. Resume tailoring runs
  // in parallel with the target scan (resume is basically always wanted).
  const wantResume = opts.includeResume !== false;
  const wantCL = opts.includeCoverLetter !== false;
  // The instructions the side panel sent: the box plus ticked presets, the
  // same as Tailor (a new job written in the box must reach this resume too).
  // Without them (an older caller), the ticked presets only.
  let smartInstr;
  if (typeof opts.instructions === 'string') smartInstr = JafInstr.clean(opts.instructions);
  else {
    const { tailorInstructionPresets } = await chrome.storage.local.get('tailorInstructionPresets');
    smartInstr = JafInstr.combine('', tailorInstructionPresets || []);
  }
  const smartRunId = JafHistory.newId();
  const resumeP = wantResume
    ? handleTailorResume(profile, jobDescription, 'latex', null, null, smartInstr).catch(e => ({ error: e.message }))
    : Promise.resolve(null);
  let clTarget = wantCL ? await scanForCLTarget(tabId) : null; // 'file' | 'textarea' | 'doc-multi' | null
  // If the résumé and cover letter would share one multi-file doc area (Workday),
  // let the résumé own it and only route the CL there when the résumé is off.
  if (clTarget === 'doc-multi' && wantResume) clTarget = null;
  const clP = clTarget
    ? handleCoverLetter(profile, jobDescription, clStyle, smartInstr).catch(e => ({ error: e.message }))
    : Promise.resolve(null);
  const [r, c] = await Promise.all([resumeP, clP]);

  const errors = [];
  let resumePdf = null, clPdf = null;

  if (r && !r.error && r.text) {
    chrome.storage.local.set({ lastTailoredLatex: r.text, lastTailoredFormat: 'latex' });
    await setP('compiling');
    try { resumePdf = (await handleCompileLatex(r.text)).pdfBase64; }
    catch (e) { errors.push('resume compile: ' + e.message); }
  } else if (wantResume) {
    errors.push('resume: ' + ((r && r.error) || 'generation failed'));
  }

  // Cover letter: only if a target was found. 'file' → compile to PDF; 'textarea'
  // → keep it as text (no compile). null → never generated, nothing to do.
  if (clTarget && c && !c.error && c.text) {
    chrome.storage.local.set({ lastTailorCL: c.text, lastCoverLetterStyle: c.style || clStyle });
    if (clTarget === 'file' || clTarget === 'doc-multi') {
      await setP('compiling');
      try { clPdf = (await handleCompileLatex(clToLatex(c.text, profile))).pdfBase64; }
      catch (e) { errors.push('cover letter compile: ' + e.message); }
    }
  } else if (clTarget) {
    errors.push('cover letter: ' + ((c && c.error) || 'generation failed'));
  }

  // Kept for later pages of the same application (SMART_APPLY_REUPLOAD).
  smartApplyCache.set(tabId, { resumePdf, clPdf, clText: (c && c.text) || '', name: profile.fullName, at: Date.now() });

  await setP('uploading');
  let resumeUploaded = false, clUploaded = false;
  if (resumePdf) resumeUploaded = await bgInjectWithRetry(tabId, injectPdfIntoFileInput, [resumePdf, bgFileSafeName(profile.fullName, 'Resume.pdf')]);
  if (clTarget === 'file' && clPdf) clUploaded = await bgInjectWithRetry(tabId, injectCoverPdfIntoFileInput, [clPdf, bgFileSafeName(profile.fullName, 'Cover_Letter.pdf')]);
  else if (clTarget === 'doc-multi' && clPdf) clUploaded = await bgInjectWithRetry(tabId, injectCoverPdfIntoDocArea, [clPdf, bgFileSafeName(profile.fullName, 'Cover_Letter.pdf')]);
  else if (clTarget === 'textarea' && c && c.text) clUploaded = await bgInjectWithRetry(tabId, injectCoverTextIntoTextarea, [c.text]);

  // Save this version to the resume history
  // One entry per Smart Apply run (history.js).
  try {
    const s = await new Promise(res => chrome.storage.local.get(['lastTailorScores'], res));
    const info = s.lastTailorScores || {};
    await JafHistory.addHistoryEntry({
      runId: smartRunId,
      company: info.company || '',
      jobTitle: info.jobTitle || '',
      scoreBefore: info.before ?? null,
      scoreAfter: info.after ?? null,
      resumeText: (r && r.text) || '',
      coverLetter: (c && c.text) || '',
      instructions: smartInstr,
      instructionsHash: smartInstr ? JafInstr.hash(smartInstr) : ''
    });
  } catch (_) {}

  // What the tailor did with the instructions, for the side panel to show.
  const instr = smartInstr && r && !r.error ? { used: smartInstr, hash: r.instructionsHash || JafInstr.hash(smartInstr), report: r.instructions || null } : null;
  await setP('done', { resumeUploaded, clUploaded, clSkipped: wantCL && !clTarget, clTarget, resumeOff: !wantResume, clOff: !wantCL, errors, instr });
}
