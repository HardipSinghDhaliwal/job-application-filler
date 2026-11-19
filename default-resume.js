// default-resume.js — "Make this my default resume" and "Restore previous default"
//
// Part of the side panel (popup.html, after the wiring files); the pure part
// also loads in node for tests.
//
// Make default: the tailored LaTeX in the preview (with any edits) becomes
// baseResumeTex, the resume every later Tailor, Smart Apply and Fill starts
// from, and the resume source switches to LaTeX. The previous default (its
// .tex and which source was in use) is kept in baseResumePrevious, so one
// click puts it back. Resume Text follows the .tex unless you typed your own
// (the same rule as Settings). Written through JafStorage, so it syncs in
// the encrypted resume blob like the rest of the resume.

(() => {
  // ── pure: what to store ───────────────────────────────────────────────────
  function looksLikeLatex(tex) {
    const t = String(tex || '');
    return /\\documentclass/.test(t) && /\\end\{document\}/.test(t);
  }

  // Resume Text follows the .tex when it was generated from the old one.
  function resumeTextPatch(st, tex, check) {
    const cur = String(st.resume || '').trim();
    if (cur && check.textHash(cur) !== st.resumeTexHash) return {};
    const text = check.texToResumeText(tex);
    return text ? { resume: text, resumeTexHash: check.textHash(text) } : {};
  }

  function makeDefaultPatch(st, tex, check, now = Date.now()) {
    if (!looksLikeLatex(tex)) throw new Error('This is not a complete LaTeX resume (\\documentclass … \\end{document}).');
    return {
      baseResumePrevious: { tex: String(st.baseResumeTex || ''), source: String(st.resumeSource || ''), at: now },
      baseResumeTex: String(tex).trim() + '\n',
      resumeSource: 'tex',
      ...resumeTextPatch(st, tex, check)
    };
  }

  function restorePatch(st, check) {
    const prev = st.baseResumePrevious;
    if (!prev) throw new Error('There is no previous default to restore.');
    return {
      baseResumeTex: prev.tex || '',
      resumeSource: prev.source || (prev.tex ? 'tex' : ''),
      ...(prev.tex ? resumeTextPatch(st, prev.tex, check) : {})
    };
  }

  const api = { looksLikeLatex, makeDefaultPatch, restorePatch };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  globalThis.JafDefaultResume = api;

  // ── panel wiring ──────────────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);
  if (!$('tailorMakeDefaultBtn')) return;
  const save = (patch) => (globalThis.JafStorage ? JafStorage.set(patch) : chrome.storage.local.set(patch));
  const KEYS = ['baseResumeTex', 'baseResumePrevious', 'resume', 'resumeTexHash', 'resumeSource'];

  function note(text, ok = true) {
    const n = $('tailorDefaultNote');
    n.textContent = text;
    n.style.color = ok ? '#16a34a' : '#b91c1c';
  }
  async function refreshRestore() {
    const { baseResumePrevious } = await chrome.storage.local.get('baseResumePrevious');
    const b = $('tailorRestoreDefaultBtn');
    b.style.display = baseResumePrevious ? '' : 'none';
    if (baseResumePrevious) b.title = 'Put back the default resume saved on ' + new Date(baseResumePrevious.at).toLocaleString();
  }

  $('tailorMakeDefaultBtn').addEventListener('click', async () => {
    const tex = $('tailorPreview').value.trim();
    const st = await chrome.storage.local.get(KEYS);
    const fromPdf = st.resumeSource === 'pdf';
    const ok = confirm('Make this tailored resume your default?\n\n'
      + 'Every new Tailor, Smart Apply and Fill will start from it. It is worded for the job you tailored it for; '
      + 'you can edit it any time in Settings → Resume.'
      + (fromPdf ? '\n\nYour resume source switches from the uploaded PDF to this LaTeX resume.' : '')
      + '\n\nYour current default is kept: "Restore previous default" puts it back.');
    if (!ok) return;
    try {
      await save(makeDefaultPatch(st, tex, JafCheck));
      note('✅ This is now your default resume.');
    } catch (e) { note('❌ ' + (e.message || e), false); }
    refreshRestore();
  });

  $('tailorRestoreDefaultBtn').addEventListener('click', async () => {
    const st = await chrome.storage.local.get(KEYS);
    if (!confirm('Put back your previous default resume?')) return;
    try {
      await save(restorePatch(st, JafCheck));
      await chrome.storage.local.remove('baseResumePrevious');
      note('↩ Your previous default resume is back.');
    } catch (e) { note('❌ ' + (e.message || e), false); }
    refreshRestore();
  });

  refreshRestore();
})();
