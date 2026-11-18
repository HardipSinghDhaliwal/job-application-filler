// bg-latex.js — LaTeX compile (cache, retries, diagnosis) and the base resume PDF
//
// Part of the service worker: background.js loads it with importScripts.
// Moved verbatim from background.js in v1.56.0.

// ── COMPILE LATEX → PDF (server-side TeXLive, same engine as Overleaf) ────────
// Compiled-PDF cache (source hash -> base64). A recompile of identical source
// needs NO network — so retrying after a failed upload can never fail.
const COMPILE_CACHE = new Map();

function latexHash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; }
  return 'h' + (h >>> 0).toString(36) + '_' + s.length;
}

// Every failed compile is kept in full. The previous version decoded the log
// into a local, regexed one line out of it, truncated that to 200 chars and
// dropped the rest — so the line number and the offending command, which
// pdflatex prints on the lines AFTER the headline, were destroyed before the
// user ever saw a toast. There was no second copy anywhere.
async function recordCompileFailure(entry) {
  try {
    console.error('[JAF] LaTeX compile failed\n' + (entry.detail || entry.message) +
      (entry.excerpt ? '\n\nSource around the error:\n' + entry.excerpt : '') +
      '\n\nFull compiler log follows:\n' + (entry.log || '(no log returned)'));
    await chrome.storage.local.set({ lastCompileLog: {
      at: Date.now(),
      message: entry.message || '',
      detail: entry.detail || '',
      line: entry.line ?? null,
      excerpt: entry.excerpt || '',
      validation: entry.validation || null,
      // Capped: a TeX log can run to hundreds of KB and this sits in the same
      // storage as the resume PDF.
      log: String(entry.log || '').slice(0, 200000),
      source: String(entry.source || '').slice(0, 200000)
    } });
  } catch (_) {}
}

// Turn a compiler log into an error that names the line and the command.
function compileErrorFrom(log, source, validation) {
  const blocks = JafLatex.parseLog(log);
  if (!blocks.length) return null;

  const summary = JafLatex.summarize(blocks);
  const first = blocks[0];
  let message = 'LaTeX error: ' + summary;

  // When the checker already spotted the undefined macro, say so plainly
  // instead of leaving the user to decode TeX's phrasing.
  if (/Undefined control sequence/i.test(first.headline)) {
    // Last, not first: TeX cuts the context line at the failing token.
    const named = JafLatex.offendingMacro(first.context);
    const known = validation?.undefinedMacros?.find(m => m.name === named);
    if (named) {
      message = known?.template
        ? `LaTeX error: the generated resume used the template command \\${named} (line ${first.line ?? '?'}) without defining it, and auto-repair did not resolve it.`
        : `LaTeX error: undefined command \\${named}${first.line ? ` at line ${first.line}` : ''}. The AI used a command that is not defined in the document and not provided by any loaded package.`;
    }
  }

  const error = new Error(message);
  error.latex = {
    detail: blocks.map(b => b.detail).join('\n\n'),
    line: first.line,
    log,
    excerpt: JafLatex.excerpt(source, first.line),
    validation: validation || null
  };
  return error;
}

// One attempt at the compile services. Returns a PDF or the compile log, and
// never throws for a LaTeX error — the caller decides whether to repair and
// retry, which it cannot do if the error has already become an exception.
async function tryCompile(working) {
  const bufToB64 = (buf) => {
    const bytes = new Uint8Array(buf);
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  };
  const isPdf = (bytes) => bytes.length > 4 &&
    bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;

  // Primary: texlive.net latexcgi (the service behind learnlatex.org)
  try {
    const form = new FormData();
    form.append('filecontents[]', working);
    form.append('filename[]', 'document.tex');
    form.append('engine', 'pdflatex');
    form.append('return', 'pdf');
    const res = await fetch('https://texlive.net/cgi-bin/latexcgi', { method: 'POST', body: form });
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (res.ok && isPdf(bytes)) return { pdfBase64: bufToB64(buf) };
    return { log: new TextDecoder().decode(bytes) };
  } catch (_) {
    // Fallback: latexonline.cc (GET, fine for resume-sized sources)
    try {
      const res2 = await fetch('https://latexonline.cc/compile?text=' + encodeURIComponent(working));
      const buf2 = await res2.arrayBuffer();
      const b2 = new Uint8Array(buf2);
      if (res2.ok && isPdf(b2)) return { pdfBase64: bufToB64(buf2) };
      return { log: new TextDecoder().decode(b2) };
    } catch (_) {
      return { unreachable: true };
    }
  }
}

async function handleCompileLatex(source) {
  if (!source || !source.trim()) throw new Error('No LaTeX source to compile.');
  // Icons extract as junk characters in the text an ATS reads (see stripIcons).
  source = JafLatex.stripIcons(source);

  // ── Pre-flight ──────────────────────────────────────────────────────────
  // Structural faults are unambiguous, so they fail here with a specific
  // message rather than costing a round trip to come back as TeX noise.
  const validation = JafLatex.validate(source);
  if (!validation.ok) {
    const error = new Error('Resume is not valid LaTeX: ' + validation.errors[0]);
    error.latex = { detail: validation.errors.join('\n'), validation, line: null, log: '', excerpt: '' };
    await recordCompileFailure({ message: error.message, detail: error.latex.detail, validation, source });
    throw error;
  }

  // Known-undefined macros get their definitions up front: resume-template
  // structure macros, and the contact-line icon macros the model puts in the
  // header without ever loading fontawesome or moderncv.
  let working = source;
  const repaired = [];
  if (validation.canRepair) {
    const fixed = JafLatex.repair(source);
    if (fixed.repaired) {
      working = fixed.source;
      repaired.push(...fixed.added);
      console.warn('[JAF] Pre-flight defined missing macros: ' + fixed.added.join(', '));
    }
  }
  if (validation.warnings.length) {
    console.warn('[JAF] LaTeX pre-flight warnings:\n  ' + validation.warnings.join('\n  '));
  }

  const cacheKey = latexHash(working);
  if (COMPILE_CACHE.has(cacheKey)) return { pdfBase64: COMPILE_CACHE.get(cacheKey), cached: true, repaired };
  try {
    const st = await new Promise(r => chrome.storage.local.get('compileCache', r));
    const disk = st.compileCache || {};
    if (disk[cacheKey]) {
      COMPILE_CACHE.set(cacheKey, disk[cacheKey]);
      return { pdfBase64: disk[cacheKey], cached: true, repaired };
    }
  } catch (_) {}

  const remember = (b64, key) => {
    try {
      COMPILE_CACHE.set(key, b64);
      chrome.storage.local.get('compileCache', (st) => {
        const disk = st.compileCache || {};
        disk[key] = b64;
        // keep only the 3 most recent compiles (PDFs are large)
        const keys = Object.keys(disk);
        while (keys.length > 3) delete disk[keys.shift()];
        chrome.storage.local.set({ compileCache: disk });
      });
    } catch (_) {}
    return b64;
  };

  // ── Compile, learning from the compiler on failure ──────────────────────
  // A static allowlist can only survive macros it has heard of, and the model
  // invents new ones. So when pdflatex names an undefined command, define that
  // exact command as an empty no-op and try again. Anything the model invented
  // was decorative by definition: nothing defined it, so it carried no content.
  //
  // Two extra attempts, then stop — enough for a header full of icons, not
  // enough to loop on a document that is broken some other way.
  const MAX_REPAIR_ROUNDS = 2;
  let lastLog = '';

  for (let round = 0; round <= MAX_REPAIR_ROUNDS; round++) {
    const attempt = await tryCompile(working);

    if (attempt.pdfBase64) {
      return { pdfBase64: remember(attempt.pdfBase64, latexHash(working)), repaired };
    }

    if (attempt.unreachable) {
      await recordCompileFailure({
        message: 'Could not reach the LaTeX compile service.',
        detail: 'Both texlive.net and latexonline.cc were unreachable.',
        validation, log: lastLog, source: working
      });
      throw new Error('Could not reach the LaTeX compile service. Check your internet connection and try again.');
    }

    lastLog = attempt.log || '';

    if (round < MAX_REPAIR_ROUNDS) {
      const fix = JafLatex.repairFromLog(working, lastLog);
      if (fix.repaired) {
        working = fix.source;
        repaired.push(...fix.added);
        console.warn('[JAF] Compiler reported undefined ' + fix.added.join(', ') +
          ' — defined as no-ops and retrying (round ' + (round + 1) + ').');
        continue;
      }
    }

    // Nothing left to try: report with everything we have.
    const error = compileErrorFrom(lastLog, working, validation)
      || new Error('The LaTeX compile service did not return a PDF.');
    if (repaired.length) {
      error.message += ` (already auto-defined ${repaired.join(', ')})`;
    }
    await recordCompileFailure({
      message: error.message,
      detail: error.latex?.detail || '',
      line: error.latex?.line ?? null,
      excerpt: error.latex?.excerpt || JafLatex.excerpt(working, error.latex?.line),
      validation, log: lastLog, source: working
    });
    throw error;
  }
}

// ── BASE RESUME PDF: what gets uploaded / attached when not tailoring ────────
// Follows the resume source switch. LaTeX: compiled from the saved .tex once
// per change and kept in `baseResumePdf` (Settings builds it on save), so
// uploads and emails need no network after that. PDF: the uploaded file.
async function getBaseResumePdf({ from } = {}) {
  const st = await chrome.storage.local.get(['baseResumeTex', 'baseResumePdf', 'pdfBase64', 'pdfName', 'fullName', 'resumeSource']);
  const tex = String(st.baseResumeTex || '').trim();
  const pdfName = bgFileSafeName(st.fullName, 'Resume.pdf');
  // `from: 'tex'` builds the LaTeX PDF regardless of the switch (Settings
  // prebuilds it so switching back to LaTeX is instant).
  const mode = from || JafCheck.resumeSourceOf(st);
  if (mode === 'pdf' && st.pdfBase64) {
    return { pdfBase64: st.pdfBase64, pdfName: st.pdfName || pdfName, source: 'uploaded', mode: 'pdf' };
  }
  if (tex) {
    const key = latexHash(tex);
    if (st.baseResumePdf?.key === key && st.baseResumePdf.pdfBase64) {
      return { pdfBase64: st.baseResumePdf.pdfBase64, pdfName, source: 'tex', cached: true };
    }
    try {
      const { pdfBase64 } = await handleCompileLatex(tex);
      await chrome.storage.local.set({ baseResumePdf: { key, pdfBase64, at: Date.now() } });
      return { pdfBase64, pdfName, source: 'tex' };
    } catch (e) {
      // The switch says LaTeX, so never swap in the uploaded PDF silently.
      throw new Error('Could not build your resume PDF from the LaTeX source: ' + e.message +
        (st.pdfBase64 ? ' Or switch the resume source to Uploaded PDF.' : ''));
    }
  }
  if (st.pdfBase64) return { pdfBase64: st.pdfBase64, pdfName: st.pdfName || pdfName, source: 'uploaded', mode: 'pdf' };
  throw new Error('No resume PDF: save your LaTeX source (or upload a PDF) in Settings.');
}
