// page-inject.js — functions injected into job pages with chrome.scripting
// (each is self-contained: it is serialized and runs in the page). Shared by
// the side panel and the worker.
//
// Loadable from both worlds:
//   service worker  →  importScripts('page-inject.js')   (Smart Apply)
//   extension pages →  <script src="page-inject.js"></script>   (side panel)
// Moved verbatim from bg-lib.js in v1.56.0. The side panel used to keep its
// own older injectCoverPdfIntoFileInput, which fell back to ANY empty file
// input; both now use this one, which only fills an explicit cover-letter
// input (the Workday fix).

// ── Injected into each frame: set PDF on file inputs ──────────────────────────
async function injectPdfIntoFileInput(pdfBase64, pdfName) {
  const byteString = atob(pdfBase64);
  const bytes = new Uint8Array(byteString.length);
  for (let i = 0; i < byteString.length; i++) bytes[i] = byteString.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const file = new File([blob], pdfName || 'resume.pdf', { type: 'application/pdf' });

  const deep = sel => { const o = []; const v = n => { try { n.querySelectorAll(sel).forEach(e => o.push(e)); } catch (_) {} try { n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) v(e.shadowRoot); }); } catch (_) {} }; v(document); return o; };
  // What a person reads next to the input, not only its name/id (Ashby and
  // others use random ids): the same reading scanCoverLetterTarget uses.
  const labelText = (el) => {
    let t = (el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('aria-label') || '');
    try { if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) t += ' ' + (l.innerText || ''); } } catch (_) {}
    const lab = el.closest && el.closest('label'); if (lab) t += ' ' + (lab.innerText || '');
    const box = el.closest && el.closest('div,fieldset,li,section'); if (box) { const h = box.querySelector('label,legend,h1,h2,h3,h4'); if (h) t += ' ' + (h.innerText || ''); }
    // Greenhouse: the input's own label says "Attach"; the question is the
    // heading of its group (role=group aria-labelledby → "Portfolio or Cover Letter").
    try { const g = el.closest && el.closest('[role="group"][aria-labelledby]'); if (g) g.getAttribute('aria-labelledby').split(/\s+/).forEach(id => { const n = document.getElementById(id); if (n) t += ' ' + (n.innerText || n.textContent || ''); }); } catch (_) {}
    return t.toLowerCase();
  };
  const clRe = /cover\s*-?\s*letter|motivation letter|covering letter/;
  const resumeRe = /resume|\bcv\b|curriculum/;
  // Never the cover-letter input; a resume/CV label first, then the old hints.
  const allFileInputs = deep('input[type="file"]').filter(el => { const t = labelText(el); return !(clRe.test(t) && !resumeRe.test(t)); });
  const resumeKeywords = ['resume', 'cv', 'curriculum', 'document', 'upload', 'attach', 'file'];
  // An open application pop-up (LinkedIn Easy Apply) is the form: inputs of
  // the page behind it (messaging attachments) are never used. LinkedIn has
  // no input until its "Upload resume" button makes one (on <body>, outside
  // the pop-up) and asks for the file picker; without a user gesture the
  // browser shows no picker, and the new input gets the file instead.
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden'; };
  const modal = [...document.querySelectorAll('dialog[open],[role=dialog][aria-modal="true"]')].filter(visible).pop() || null;
  // Once per pop-up: Smart Apply and Fill's per-step upload both get here,
  // and every upload is one more resume stored on the site.
  if (modal && modal.getAttribute('data-jaf-resume') === '1') return true;
  if (modal) {
    const inside = allFileInputs.filter(el => modal.contains(el));
    allFileInputs.length = 0;
    allFileInputs.push(...inside);
    const uploadBtn = [...modal.querySelectorAll('button,label,[role=button]')].filter(visible)
      .find(b => /^\s*upload (a |your )?(resume|cv)\s*$/i.test(b.innerText || ''));
    if (!inside.length && uploadBtn) {
      const before = new Set(deep('input[type="file"]'));
      uploadBtn.click();
      for (let i = 0; i < 15 && !allFileInputs.length; i++) {
        await new Promise(r => setTimeout(r, 100));
        const made = deep('input[type="file"]').filter(el => (!before.has(el) || !el.files || !el.files.length) && /pdf/i.test(el.accept || 'pdf'));
        if (made.length) allFileInputs.push(made[made.length - 1]);
      }
    }
  }
  const target =
    allFileInputs.find(el => resumeRe.test(labelText(el))) ||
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
      if (modal) modal.setAttribute('data-jaf-resume', '1');
    } catch (_) {}
  }

  // Fallback for widget-based uploaders (PCRecruiter AttachmentJabber, plupload,
  // Dropzone.js, jQuery File Upload): simulate a drag-drop of the file onto the
  // upload container. Many read the drop's dataTransfer instead of a file input.
  if (!ok && !modal) {
    // Not "dropdown" or "drop-down": a menu is not an upload zone.
    const zone = deep('[class*="upload"],[class*="attach"],[class*="drop"],[class*="jabber"],[id*="upload"],[id*="attach"],[id*="resume"]')
      .filter(z => z && z.offsetParent !== null && !/^(html|body)$/i.test(z.tagName) && !/drop-?down|dropup/i.test((z.className && z.className.baseVal != null ? z.className.baseVal : z.className) + ' ' + z.id))[0];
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
  const all = (()=>{const o=[];const v=n=>{try{n.querySelectorAll('input[type="file"]').forEach(e=>o.push(e))}catch(_){}try{n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)v(e.shadowRoot)})}catch(_){}};v(document);return o;})();
  // Same reading as scanCoverLetterTarget: name, id, aria-label AND the label
  // a person sees. (Reading only name/id missed every form with random ids,
  // so Smart Apply wrote a cover letter and then found nowhere to put it.)
  const labelText = (el) => {
    let t = (el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('aria-label') || '');
    try { if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) t += ' ' + (l.innerText || ''); } } catch (_) {}
    const lab = el.closest && el.closest('label'); if (lab) t += ' ' + (lab.innerText || '');
    const box = el.closest && el.closest('div,fieldset,li,section'); if (box) { const h = box.querySelector('label,legend,h1,h2,h3,h4'); if (h) t += ' ' + (h.innerText || ''); }
    // Greenhouse: the input's own label says "Attach"; the question is the
    // heading of its group (role=group aria-labelledby → "Portfolio or Cover Letter").
    try { const g = el.closest && el.closest('[role="group"][aria-labelledby]'); if (g) g.getAttribute('aria-labelledby').split(/\s+/).forEach(id => { const n = document.getElementById(id); if (n) t += ' ' + (n.innerText || n.textContent || ''); }); } catch (_) {}
    return t.toLowerCase();
  };
  const clRe = /cover\s*-?\s*letter|motivation letter|covering letter/;
  const resumeRe = /resume|\bcv\b|curriculum/;
  // Only place the cover letter in an input that is EXPLICITLY a cover-letter
  // field. No generic fallback — that used to dump the CL into an unrelated file
  // input (e.g. on Workday). Workday's shared Resume/CV area is handled by
  // injectCoverPdfIntoDocArea instead.
  const target = all.find(el => { const t = labelText(el); return clRe.test(t) && !resumeRe.test(t); });
  if (!target) return false;
  try {
    const dt = new DataTransfer();
    dt.items.add(file);
    target.files = dt.files;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    try { target.style.outline = '2px solid #16a34a'; } catch (_) {}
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
    // Greenhouse: the input's own label says "Attach"; the question is the
    // heading of its group (role=group aria-labelledby → "Portfolio or Cover Letter").
    try { const g = el.closest && el.closest('[role="group"][aria-labelledby]'); if (g) g.getAttribute('aria-labelledby').split(/\s+/).forEach(id => { const n = document.getElementById(id); if (n) t += ' ' + (n.innerText || n.textContent || ''); }); } catch (_) {}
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
    // Greenhouse: the input's own label says "Attach"; the question is the
    // heading of its group (role=group aria-labelledby → "Portfolio or Cover Letter").
    try { const g = el.closest && el.closest('[role="group"][aria-labelledby]'); if (g) g.getAttribute('aria-labelledby').split(/\s+/).forEach(id => { const n = document.getElementById(id); if (n) t += ' ' + (n.innerText || n.textContent || ''); }); } catch (_) {}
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
