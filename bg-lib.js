// bg-lib.js — shared document generators + page injectors
// Loaded by background.js via importScripts so Smart Apply can run entirely
// in the service worker (it must survive the popup closing). These are
// copies of the popup.js functions of the same names — keep them in sync.

function coverToPdf(text) {
  const W = 612, H = 792, M = 72, fs = 11, lh = fs * 1.45;
  const maxCh = Math.floor((W - 2 * M) / (fs * 0.54));
  const lines = [];
  for (const para of text.split('\n')) {
    if (!para.trim()) { lines.push(''); continue; }
    const words = para.split(' '); let cur = '';
    for (const w of words) {
      if ((cur ? cur + ' ' + w : w).length <= maxCh) { cur = cur ? cur + ' ' + w : w; }
      else { if (cur) lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
  }
  const lpp = Math.floor((H - 2 * M) / lh);
  const pages = [];
  for (let i = 0; i < lines.length; i += lpp) pages.push(lines.slice(i, i + lpp));
  if (!pages.length) pages.push([]);
  let n = 1;
  const catId = n++, pgId = n++, fId = n++;
  const pIds = pages.map(() => n++), sIds = pages.map(() => n++);
  let pdf = '%PDF-1.4\n'; const off = {};
  const obj = (id, b) => { off[id] = pdf.length; pdf += `${id} 0 obj\n${b}\nendobj\n`; };
  obj(catId, `<< /Type /Catalog /Pages ${pgId} 0 R >>`);
  obj(pgId,  `<< /Type /Pages /Kids [${pIds.map(i=>`${i} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  obj(fId,   `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`);
  pages.forEach((pl, pi) => {
    let s = `BT\n/F1 ${fs} Tf\n${lh} TL\n${M} ${H-M-fs} Td\n`;
    for (const ln of pl) { const e = ln.replace(/\\/g,'\\\\').replace(/\(/g,'\\(').replace(/\)/g,'\\)'); s += `(${e}) Tj T*\n`; }
    s += 'ET\n';
    obj(sIds[pi], `<< /Length ${s.length} >>\nstream\n${s}endstream`);
    obj(pIds[pi], `<< /Type /Page /Parent ${pgId} 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${sIds[pi]} 0 R /Resources << /Font << /F1 ${fId} 0 R >> >> >>`);
  });
  const xref = pdf.length, tot = n - 1;
  pdf += `xref\n0 ${tot+1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= tot; i++) pdf += (off[i]||0).toString().padStart(10,'0') + ' 00000 n \n';
  pdf += `trailer\n<< /Size ${tot+1} /Root ${catId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

// ── Formatted resume PDF generator ────────────────────────────────────────────
// Produces a professionally formatted PDF from the plain-text tailored resume:
// centered bold name, contact line, ruled section headers, hanging-indent bullets.
// Uses only PDF base-14 fonts (Helvetica / Helvetica-Bold) — no libraries needed.
function resumeToPdf(text) {
  const W = 612, H = 792, ML = 54, MR = 54, MT = 56, MB = 56;
  const contentW = W - ML - MR;

  const clean = text
    .replace(/\r/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[•●·]/g, '-')
    .replace(/ /g, ' ')
    .replace(/[^\x0A\x20-\x7E]/g, '');

  const chW  = (fs, bold) => fs * (bold ? 0.545 : 0.5);
  const est  = (s, fs, bold) => s.length * chW(fs, bold);
  const wrap = (s, fs, bold, width) => {
    const maxCh = Math.max(8, Math.floor(width / chW(fs, bold)));
    const out = [];
    let cur = '';
    for (const w of s.split(/\s+/)) {
      if (!w) continue;
      if ((cur ? cur + ' ' + w : w).length <= maxCh) cur = cur ? cur + ' ' + w : w;
      else { if (cur) out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return out.length ? out : [''];
  };

  // ── Parse plain text into typed rows ──
  const isSection = t => t.length >= 3 && t.length <= 30 && /^[A-Z][A-Z &\/]+$/.test(t);
  const hasDate   = t => /(19|20)\d{2}|present|current/i.test(t);

  const rows = []; // { text, fs, bold, x, center, bullet, rule, gapBefore, gapAfter }
  let nameDone = false, contactDone = false, lastType = 'start';

  for (const raw of clean.split('\n')) {
    const t = raw.trim();
    if (!t) { lastType = 'gap'; continue; }

    if (!nameDone) {
      for (const ln of wrap(t, 19, true, contentW))
        rows.push({ text: ln, fs: 19, bold: true, center: true, gapAfter: 3 });
      nameDone = true; lastType = 'name'; continue;
    }
    if (!contactDone && (t.includes('|') || t.includes('@'))) {
      for (const ln of wrap(t, 9, false, contentW))
        rows.push({ text: ln, fs: 9, bold: false, center: true, gapAfter: 2 });
      rows.push({ rule: true, gapBefore: 4, gapAfter: 8 });
      contactDone = true; lastType = 'contact'; continue;
    }
    contactDone = true;

    if (isSection(t)) {
      rows.push({ text: t, fs: 11.5, bold: true, gapBefore: 9, gapAfter: 1.5 });
      rows.push({ rule: true, gapAfter: 5 });
      lastType = 'section'; continue;
    }
    if (/^[-*]\s+/.test(t)) {
      const body = t.replace(/^[-*]\s+/, '');
      wrap(body, 10, false, contentW - 13).forEach((ln, i) =>
        rows.push({ text: ln, fs: 10, bold: false, x: 13, bullet: i === 0, gapAfter: 2 }));
      lastType = 'bullet'; continue;
    }
    // Role/degree line right after a section header or blank line → bold subheading
    if ((lastType === 'section' || lastType === 'gap') && (hasDate(t) || t.includes('|'))) {
      wrap(t, 10, true, contentW).forEach(ln =>
        rows.push({ text: ln, fs: 10, bold: true, gapBefore: 4, gapAfter: 2 }));
      lastType = 'subhead'; continue;
    }
    wrap(t, 10, false, contentW).forEach(ln =>
      rows.push({ text: ln, fs: 10, bold: false, gapAfter: 2 }));
    lastType = 'body';
  }

  // ── Paginate and emit content streams ──
  const esc = s => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const pageStreams = [];
  let ops = '', y = H - MT;
  const newPage = () => { pageStreams.push(ops); ops = ''; y = H - MT; };

  for (const r of rows) {
    if (r.gapBefore) y -= r.gapBefore;
    if (r.rule) {
      if (y < MB + 4) newPage();
      ops += `0.65 0.65 0.65 RG 0.7 w ${ML} ${y.toFixed(1)} m ${W - MR} ${y.toFixed(1)} l S\n`;
      y -= (r.gapAfter || 0);
      continue;
    }
    const rowH = r.fs * 1.18;
    if (y - rowH < MB) newPage();
    y -= rowH;
    const font = r.bold ? 'F2' : 'F1';
    let x = ML + (r.x || 0);
    if (r.center) x = Math.max(ML, ML + (contentW - est(r.text, r.fs, r.bold)) / 2);
    if (r.bullet) ops += `BT /F1 ${r.fs} Tf ${ML + 3} ${y.toFixed(1)} Td (\\225) Tj ET\n`;
    if (r.text) ops += `BT /${font} ${r.fs} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td (${esc(r.text)}) Tj ET\n`;
    y -= (r.gapAfter || 0);
  }
  pageStreams.push(ops);

  // ── Assemble the PDF ──
  let n = 1;
  const catId = n++, pgId = n++, f1Id = n++, f2Id = n++;
  const pIds = pageStreams.map(() => n++), sIds = pageStreams.map(() => n++);
  let pdf = '%PDF-1.4\n'; const off = {};
  const obj = (id, b) => { off[id] = pdf.length; pdf += `${id} 0 obj\n${b}\nendobj\n`; };
  obj(catId, `<< /Type /Catalog /Pages ${pgId} 0 R >>`);
  obj(pgId,  `<< /Type /Pages /Kids [${pIds.map(i => `${i} 0 R`).join(' ')}] /Count ${pageStreams.length} >>`);
  obj(f1Id,  `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`);
  obj(f2Id,  `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`);
  pageStreams.forEach((s, i) => {
    obj(sIds[i], `<< /Length ${s.length} >>\nstream\n${s}endstream`);
    obj(pIds[i], `<< /Type /Page /Parent ${pgId} 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${sIds[i]} 0 R /Resources << /Font << /F1 ${f1Id} 0 R /F2 ${f2Id} 0 R >> >> >>`);
  });
  const xref = pdf.length, tot = n - 1;
  pdf += `xref\n0 ${tot + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= tot; i++) pdf += (off[i] || 0).toString().padStart(10, '0') + ' 00000 n \n';
  pdf += `trailer\n<< /Size ${tot + 1} /Root ${catId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

// Wrap a plain-text cover letter in a clean LaTeX letter so it compiles in the
// same typography family as the LaTeX resume
function clToLatex(text, profile) {
  // Shared with the resume path via latex-guard.js, which additionally maps
  // Unicode the model emits constantly. Smart quotes and em dashes compile
  // fine, but characters like the greater-or-equal sign abort the compile with
  // "Unicode character not set up for use with LaTeX", so they are mapped to
  // real commands here rather than handed to pdflatex.
  const esc = s => (globalThis.JafLatex
    ? JafLatex.escapeText(s)
    : String(s == null ? '' : s)
        .replace(/\\/g, '\\textbackslash{}')
        .replace(/([&%$#_{}])/g, '\\$1')
        .replace(/~/g, '\\textasciitilde{}')
        .replace(/\^/g, '\\textasciicircum{}'));
  const contact = [profile.location, profile.phone, profile.email].filter(Boolean).join(' | ');
  const header = profile.fullName
    ? `{\\Large \\textbf{${esc(profile.fullName)}}}\\\\[2pt]\n${esc(contact)}\\\\[16pt]\n\n`
    : '';
  const body = text.split(/\n{2,}/).map(p => esc(p.trim()).replace(/\n/g, '\\\\ ')).join('\n\n');
  return `\\documentclass[11pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage[T1]{fontenc}
\\usepackage{parskip}
\\pagestyle{empty}
\\begin{document}
${header}${body}
\\end{document}`;
}

// ── Injected into each frame: set PDF on file inputs ──────────────────────────
function injectPdfIntoFileInput(pdfBase64, pdfName) {
  const byteString = atob(pdfBase64);
  const bytes = new Uint8Array(byteString.length);
  for (let i = 0; i < byteString.length; i++) bytes[i] = byteString.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const file = new File([blob], pdfName || 'resume.pdf', { type: 'application/pdf' });

  const deep = sel => { const o = []; const v = n => { try { n.querySelectorAll(sel).forEach(e => o.push(e)); } catch (_) {} try { n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) v(e.shadowRoot); }); } catch (_) {} }; v(document); return o; };
  const resumeKeywords = ['resume', 'cv', 'curriculum', 'document', 'upload', 'attach', 'file'];
  const allFileInputs = deep('input[type="file"]');
  const target =
    allFileInputs.find(el => { const hint = (el.name + el.id + (el.getAttribute('aria-label') || '') + (el.getAttribute('accept') || '')).toLowerCase(); return resumeKeywords.some(k => hint.includes(k)); }) ||
    allFileInputs.find(el => (el.getAttribute('accept') || '').includes('pdf')) ||
    allFileInputs[0];

  let ok = false;
  if (target) {
    try {
      const dt = new DataTransfer(); dt.items.add(file);
      target.files = dt.files;
      try { target.dispatchEvent(new Event('focus', { bubbles: true })); } catch (_) {}
      target.dispatchEvent(new Event('input',  { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      try { target.style.outline = '2px solid #16a34a'; } catch (_) {}
      ok = true;
    } catch (_) {}
  }

  // Fallback for widget-based uploaders (PCRecruiter AttachmentJabber, plupload,
  // Dropzone.js, jQuery File Upload): simulate a drag-drop of the file onto the
  // upload container. Many read the drop's dataTransfer instead of a file input.
  if (!ok) {
    const zone = deep('[class*="upload"],[class*="attach"],[class*="drop"],[class*="jabber"],[id*="upload"],[id*="attach"],[id*="resume"]')
      .filter(z => z && z.offsetParent !== null && !/^(html|body)$/i.test(z.tagName))[0];
    if (zone) {
      try {
        const dt = new DataTransfer(); dt.items.add(file);
        ['dragenter', 'dragover', 'drop'].forEach(t => {
          let ev;
          try { ev = new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt }); }
          catch (_) { ev = new Event(t, { bubbles: true, cancelable: true }); try { Object.defineProperty(ev, 'dataTransfer', { value: dt }); } catch (__) {} }
          zone.dispatchEvent(ev);
        });
        try { zone.style.outline = '2px solid #f59e0b'; } catch (_) {}
        ok = true;
      } catch (_) {}
    }
  }
  return ok;
}

// Injected: place a compiled cover-letter PDF into a cover-letter file input
function injectCoverPdfIntoFileInput(b64, filename) {
  const byteStr = atob(b64);
  const bytes = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
  const file = new File([new Blob([bytes], { type: 'application/pdf' })], filename, { type: 'application/pdf' });
  const kw = ['cover', 'letter', 'motivation', 'statement'];
  const resumeKw = ['resume', 'cv', 'curriculum'];
  const all = (()=>{const o=[];const v=n=>{try{n.querySelectorAll('input[type="file"]').forEach(e=>o.push(e))}catch(_){}try{n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)v(e.shadowRoot)})}catch(_){}};v(document);return o;})();
  const hint = el => (el.name + ' ' + el.id + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase();
  // Only place the cover letter in an input that is EXPLICITLY a cover-letter
  // field. No generic fallback — that used to dump the CL into an unrelated file
  // input (e.g. on Workday). Workday's shared Resume/CV area is handled by
  // injectCoverPdfIntoDocArea instead.
  const target = all.find(el => kw.some(k => hint(el).includes(k)) && !resumeKw.some(k => hint(el).includes(k)));
  if (!target) return false;
  try {
    const dt = new DataTransfer();
    dt.items.add(file);
    target.files = dt.files;
    target.dispatchEvent(new Event('change', { bubbles: true }));
    target.style.outline = '2px solid #16a34a';
    return true;
  } catch (_) { return false; }
}


// ── Cover-letter target detection + textarea filler (Smart Apply) ─────────────
// Returns 'file' if the form has a cover-letter FILE input, 'textarea' if it has
// an explicit cover-letter TEXTAREA, else null. Lets Smart Apply skip generating
// a cover letter (and its compile) when there's nowhere to put one.
function scanCoverLetterTarget() {
  const clRe = /cover\s*-?\s*letter|motivation letter|covering letter/i;
  const resumeRe = /resume|\bcv\b|curriculum/i;
  const gather = (sel) => { const o=[]; const v=n=>{ try{n.querySelectorAll(sel).forEach(e=>o.push(e));}catch(_){} try{n.querySelectorAll('*').forEach(e=>{ if(e.shadowRoot) v(e.shadowRoot); });}catch(_){} }; v(document); return o; };
  const labelText = (el) => {
    let t = (el.name||'') + ' ' + (el.id||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('placeholder')||'');
    try { if (el.id) { const esc = (window.CSS && CSS.escape) ? CSS.escape(el.id) : el.id; const l = document.querySelector('label[for="'+esc+'"]'); if (l) t += ' ' + (l.innerText||''); } } catch(_){}
    const lab = el.closest && el.closest('label'); if (lab) t += ' ' + (lab.innerText||'');
    const box = el.closest && el.closest('div,fieldset,li,section'); if (box) { const h = box.querySelector('label,legend,h1,h2,h3,h4'); if (h) t += ' ' + (h.innerText||''); }
    return t.toLowerCase();
  };
  for (const el of gather('input[type="file"]')) { const t = labelText(el); if (clRe.test(t) && !resumeRe.test(t)) return 'file'; }
  for (const el of gather('textarea')) { const t = labelText(el); if (clRe.test(t)) return 'textarea'; }
  // Workday-style single dropzone that accepts MULTIPLE documents (Resume/CV):
  // the cover letter can be added there as an extra file alongside the resume.
  const docRe = /resume|\bcv\b|curriculum|document|attach|upload|file/i;
  for (const el of gather('input[type="file"]')) { if (el.multiple && docRe.test(labelText(el))) return 'doc-multi'; }
  return null;
}

// Types the cover-letter TEXT into an explicit cover-letter textarea (no compile
// needed). Skips if the box already has substantial content.
function injectCoverTextIntoTextarea(text) {
  const clRe = /cover\s*-?\s*letter|motivation letter|covering letter/i;
  const gather = (sel) => { const o=[]; const v=n=>{ try{n.querySelectorAll(sel).forEach(e=>o.push(e));}catch(_){} try{n.querySelectorAll('*').forEach(e=>{ if(e.shadowRoot) v(e.shadowRoot); });}catch(_){} }; v(document); return o; };
  const labelText = (el) => {
    let t = (el.name||'') + ' ' + (el.id||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('placeholder')||'');
    try { if (el.id) { const esc = (window.CSS && CSS.escape) ? CSS.escape(el.id) : el.id; const l = document.querySelector('label[for="'+esc+'"]'); if (l) t += ' ' + (l.innerText||''); } } catch(_){}
    const lab = el.closest && el.closest('label'); if (lab) t += ' ' + (lab.innerText||'');
    const box = el.closest && el.closest('div,fieldset,li,section'); if (box) { const h = box.querySelector('label,legend,h1,h2,h3,h4'); if (h) t += ' ' + (h.innerText||''); }
    return t.toLowerCase();
  };
  for (const el of gather('textarea')) {
    if (!clRe.test(labelText(el))) continue;
    if (el.value && el.value.trim().length > 40) return true; // already filled
    try {
      el.focus();
      const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      set.call(el, text);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.blur();
      try { el.style.outline = '2px solid #16a34a'; } catch(_){}
      return true;
    } catch (_) {
      try { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); return true; } catch(__){}
    }
  }
  return false;
}


// Adds the cover-letter PDF to a MULTIPLE-file document dropzone (Workday's
// "Resume/CV" area). Workday keeps already-uploaded files in its own state, so
// setting a new file on the input adds the CL rather than replacing the resume.
function injectCoverPdfIntoDocArea(b64, filename) {
  const byteStr = atob(b64);
  const bytes = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
  const file = new File([new Blob([bytes], { type: 'application/pdf' })], filename, { type: 'application/pdf' });
  const docRe = /resume|cv|curriculum|document|attach|upload|file/i;
  const all = (()=>{const o=[];const v=n=>{try{n.querySelectorAll('input[type="file"]').forEach(e=>o.push(e))}catch(_){}try{n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)v(e.shadowRoot)})}catch(_){}};v(document);return o;})();
  const hint = el => (el.name + ' ' + el.id + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('accept')||'')).toLowerCase();
  const target = all.find(el => el.multiple && docRe.test(hint(el))) || all.find(el => el.multiple);
  if (!target) return false;
  try {
    const dt = new DataTransfer();
    dt.items.add(file);
    target.files = dt.files;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    try { target.style.outline = '2px solid #16a34a'; } catch(_){}
    return true;
  } catch (_) { return false; }
}


// Wrap an SOQ narrative in a clean 12pt LaTeX document (sibling of clToLatex).
function soqToLatex(text, fullName, jobTitle) {
  // Shared with the resume path via latex-guard.js, which additionally maps
  // Unicode the model emits constantly. Smart quotes and em dashes compile
  // fine, but characters like the greater-or-equal sign abort the compile with
  // "Unicode character not set up for use with LaTeX", so they are mapped to
  // real commands here rather than handed to pdflatex.
  const esc = s => (globalThis.JafLatex
    ? JafLatex.escapeText(s)
    : String(s == null ? '' : s)
        .replace(/\\/g, '\\textbackslash{}')
        .replace(/([&%$#_{}])/g, '\\$1')
        .replace(/~/g, '\\textasciitilde{}')
        .replace(/\^/g, '\\textasciicircum{}'));
  const nameLine  = fullName ? `{\\Large \\textbf{${esc(fullName)}}}\\\\[2pt]\n` : '';
  const titleLine = `{\\large Statement of Qualifications}` + (jobTitle ? `\\\\[2pt]\n${esc(jobTitle)}` : '');
  const header = `\\begin{center}\n${nameLine}${titleLine}\\\\[16pt]\n\\end{center}\n\n`;
  const body = text.split(/\n{2,}/).map(p => esc(p.trim()).replace(/\n/g, '\\\\ ')).join('\n\n');
  return `\\documentclass[12pt]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage[T1]{fontenc}
\\usepackage{parskip}
\\pagestyle{empty}
\\pagenumbering{gobble}
\\begin{document}
${header}${body}
\\end{document}`;
}

// Injected: place a compiled SOQ PDF into a matching file input.
function injectSoqPdfIntoFileInput(b64, filename) {
  const byteStr = atob(b64);
  const bytes = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
  const file = new File([new Blob([bytes], { type: 'application/pdf' })], filename, { type: 'application/pdf' });
  const kwRe = /soq|statement.{0,20}qualif|qualif|supplemental|additional.{0,15}(doc|attach)/i;
  const resumeKw = ['resume', 'cv', 'curriculum', 'cover', 'letter', 'motivation'];
  const all = (()=>{const o=[];const v=n=>{try{n.querySelectorAll('input[type="file"]').forEach(e=>o.push(e))}catch(_){}try{n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)v(e.shadowRoot)})}catch(_){}};v(document);return o;})();
  const labelText = el => {
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return l.innerText || ''; }
    const cl = el.closest('label');
    return cl ? (cl.innerText || '') : '';
  };
  const hint = el => (el.name + ' ' + el.id + ' ' + (el.getAttribute('aria-label') || '') + ' ' + labelText(el)).toLowerCase();
  let target = all.find(el => kwRe.test(hint(el)));
  if (!target && all.length > 1) {
    target = all.find(el => !resumeKw.some(k => hint(el).includes(k)) && !(el.files && el.files.length));
  }
  if (!target) return false;
  try {
    const dt = new DataTransfer();
    dt.items.add(file);
    target.files = dt.files;
    target.dispatchEvent(new Event('change', { bubbles: true }));
    target.style.outline = '2px solid #16a34a';
    return true;
  } catch (_) { return false; }
}
