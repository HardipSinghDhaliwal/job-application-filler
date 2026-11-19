// panel-docs.js — grab a posting from the page, certificates, resume history, file names and downloads, cover-letter / SOQ file helpers
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

// ── Cover Letter Toggle ───────────────────────────────────────────────────────
// ── Grab job listing from current page ───────────────────────────────────────
// The posting on the tab: title and description joined, '' when nothing
// readable was found. Throws when the page cannot be read.
async function jafGrabPosting(tabId) {
  let result;
  {
    // Run in ALL frames — sites like iCIMS embed the job description in an iframe
    const frameResults = await jafExecuteScript({
      target: { tabId, allFrames: true },
      func: () => {
        // Elements whose text is never human-readable page content. Removed
        // BEFORE any length comparison, so a script payload is never a
        // candidate no matter how long it is.
        const NON_CONTENT = 'script,style,noscript,template,iframe,object,embed,svg,canvas,link,meta';
        // Signatures of script / consent / analytics payloads, for the case
        // where one still reaches text extraction by another route.
        const JUNK_RE = /recaptcha|grecaptcha|\.Main\.init\(|googletagmanager|gtag\(|dataLayer|OptanonWrapper|__NEXT_DATA__|window\.__|_satellite|adobedtm|hotjar/i;

        const isRendered = el => Boolean(el && el.getClientRects && el.getClientRects().length);

        // innerText on a RENDERED element already omits <script> and hidden
        // nodes. On a NON-rendered one it silently degrades to textContent,
        // which includes raw script source — that is how a display:none iframe
        // (an invisible reCAPTCHA badge, an analytics beacon frame) leaks an
        // obfuscated payload in as "the longest text block". Strip explicitly
        // on a clone in that path.
        function readText(el) {
          if (!el) return '';
          let raw;
          if (isRendered(el)) {
            raw = el.innerText || '';
          } else {
            const clone = el.cloneNode(true);
            clone.querySelectorAll(NON_CONTENT).forEach(node => node.remove());
            raw = clone.textContent || '';
          }
          return raw.replace(/\s+/g, ' ').trim();
        }

        // Does this read like prose a person wrote? Thresholds measured against
        // real postings (letter ratio ~0.82, mean token ~5.9 chars, longest
        // token 35) versus base64 payloads (no real words, enormous tokens).
        function looksLikeProse(text) {
          if (!text || text.length < 120) return false;
          if (JUNK_RE.test(text)) return false;
          const tokens = text.split(/\s+/);
          const wordish = tokens.filter(t => /^[A-Za-z][A-Za-z'’.,;:()\-\/&]*$/.test(t)).length;
          if (wordish < 25) return false;
          if ((text.match(/[A-Za-z]/g) || []).length / text.length < 0.55) return false;
          if (text.replace(/\s+/g, '').length / tokens.length > 14) return false;
          if (tokens.reduce((max, t) => Math.max(max, t.length), 0) > 80) return false;
          return true;
        }

        function isVisuallyHidden(el) {
          const cls = typeof el.className === 'string' ? el.className : '';
          if (/screen-?reader|sr-only|visually-?hidden|a11y-?hidden|hidden-?visually/i.test(cls)) return true;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') return true;
          if (/rect\(0px,\s*0px,\s*0px,\s*0px\)/.test(style.clip || '') || style.clipPath === 'inset(50%)') return true;
          const rect = el.getBoundingClientRect();
          return rect.width <= 1 || rect.height <= 1;
        }

        // A subframe with no layout box holds nothing a human can read, so it
        // cannot hold the job description either. Skipping those removes the
        // whole class of hidden-frame payloads at the source.
        if (!document.body) return null;
        const isTopFrame = window === window.top;
        if (!isTopFrame && !isRendered(document.body)) return null;

        // ── Tier 1: selectors that name a real description container ────────
        const primarySelectors = [
          // Generic job boards & ATSs
          '[class*="job-description"]', '[id*="job-description"]',
          '[class*="jobDescription"]',  '[id*="jobDescription"]',
          '[class*="job_description"]', '[id*="job_description"]',
          '.jobDescriptionText',        '#jobDescriptionText',
          '[class*="description-body"]','[class*="descriptionBody"]',
          '.job-details__main',         '.job-details',
          '.job-content',               '#job-details',
          // LinkedIn
          '.jobs-description__content', '.jobs-description-content__text',
          '.jobs-box__html-content',
          // Indeed
          '#jobDescriptionText', '.jobsearch-jobDescriptionText',
          // Greenhouse
          '#content', '.content',
          // Lever
          '.section-wrapper',
          // Workday
          '[data-automation-id="jobPostingDescription"]',
          // iCIMS
          '.iCIMS_JobContent',
          // Glassdoor
          '.jobDescriptionContent', '[class*="JobDescription"]'
        ];

        // ── Tier 2: page-shell catch-alls ───────────────────────────────────
        // On a single-page app <main> is the entire shell — nav, sidebar,
        // search results — so it must never outrank a tier-1 match merely by
        // being longer. Only consulted when tier 1 yields nothing usable.
        const fallbackSelectors = ['article', 'main', '.main', '#main'];

        function bestFrom(selectors) {
          const found = [];
          for (const selector of selectors) {
            let nodes;
            try { nodes = document.querySelectorAll(selector); }
            catch (_) { continue; }
            nodes.forEach(el => {
              if (el.closest(NON_CONTENT)) return;
              const text = readText(el);
              if (text.length >= 120) found.push(text.slice(0, 15000));
            });
          }
          found.sort((a, b) => b.length - a.length);
          // Longest block that ALSO reads like prose: a payload that wins on
          // length falls through to the next-best candidate instead of being
          // returned as the description.
          return found.find(looksLikeProse) || '';
        }

        // ── Tier 1b: the section under a description heading ────────────────
        // LinkedIn's job pages have no stable class names any more: the
        // selected job's text sits under its "About the job" heading, next to
        // the list of every other result. Take that heading's own section:
        // climb while the text still starts with the heading.
        function fromHeading() {
          const HEAD = /^(about the job|job description|about the role|the role|position overview|job details|description)$/i;
          for (const h of document.querySelectorAll('h1,h2,h3,h4,[role=heading]')) {
            const label = readText(h);
            if (!HEAD.test(label) || isVisuallyHidden(h)) continue;
            let box = h;
            while (box.parentElement && box.parentElement !== document.body && readText(box.parentElement).startsWith(label)) box = box.parentElement;
            const text = readText(box).slice(label.length).replace(/\s*(?:…|\.\.\.|see|show)\s*more$/i, '').trim().slice(0, 15000);
            if (looksLikeProse(text)) return text;
          }
          return '';
        }

        let description = bestFrom(primarySelectors) || fromHeading() || bestFrom(fallbackSelectors);
        if (!description) {
          const bodyText = readText(document.body).slice(0, 15000);
          if (looksLikeProse(bodyText)) description = bodyText;
        }

        // ── Title ───────────────────────────────────────────────────────────
        // Take the first match that is actually visible. A page whose only
        // <h1> is a screen-reader landmark ("Single Position") would otherwise
        // hand that back as the job title.
        const titleSelectors = [
          'h1', '.job-title', '[class*="job-title"]', '[class*="jobTitle"]',
          '[data-automation-id="jobPostingHeader"]',
          '.jobs-unified-top-card__job-title', '.jobsearch-JobInfoHeader-title',
          '.iCIMS_Header h1', '.posting-headline h2'
        ];
        let title = '';
        for (const selector of titleSelectors) {
          for (const el of document.querySelectorAll(selector)) {
            if (isVisuallyHidden(el)) continue;
            const text = readText(el);
            if (text && text.length <= 200) { title = text; break; }
          }
          if (title) break;
        }
        if (!title && isTopFrame) {
          const og = document.querySelector('meta[property="og:title"]');
          const raw = ((og && og.content) || document.title || '').trim();
          // Drop a trailing " | Site Name" / " - Site Name", but only when what
          // is removed is a real name and enough title survives.
          const trimmed = raw.replace(/\s*[|·–—-]\s*([^|·–—-]{1,60})$/, (match, suffix) => {
            const lettery = (suffix.match(/[A-Za-z]/g) || []).length >= 2;
            return lettery && raw.length - match.length >= 10 ? '' : match;
          });
          title = trimmed.trim();
        }

        return { title, description, ok: looksLikeProse(description) };
      }
    });
    // Pick the frame with the richest description (top page may be just a
    // wrapper). A frame whose text passes the prose check always outranks one
    // that does not, so a hidden frame's payload can never win on length.
    let best = { title: '', description: '', ok: false };
    for (const fr of frameResults || []) {
      const d = fr?.result;
      if (!d) continue;
      const longer = (d.description?.length || 0) > (best.description?.length || 0);
      if (d.description && ((d.ok && !best.ok) || (d.ok === best.ok && longer))) {
        best = { title: d.title || best.title, description: d.description, ok: d.ok };
      }
      if (!best.title && d.title) best.title = d.title;
    }
    result = best;
  }
  const combined = [result.title, result.description].filter(Boolean).join('\n\n').trim();
  return combined.length < 50 ? '' : combined;
}

async function grabJobFromPage(targetTextareaId, btnEl) {
  const originalText = btnEl.textContent;
  btnEl.textContent = '';
  btnEl.disabled = true;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  let combined;
  try {
    combined = await jafGrabPosting(tab.id);
  } catch (e) {
    btnEl.textContent = 'Failed';
    btnEl.disabled = false;
    setTimeout(() => { btnEl.textContent = originalText; }, 2000);
    return;
  }

  if (!combined) {
    btnEl.textContent = 'Nothing found';
    btnEl.disabled = false;
    setTimeout(() => { btnEl.textContent = originalText; }, 2000);
    return;
  }

  document.getElementById(targetTextareaId).value = combined;
  const saveKey = targetTextareaId === 'emailJobDesc'  ? 'savedJobDesc'
                : targetTextareaId === 'tailorJobDesc' ? 'savedTailorDesc'
                : 'savedCoverDesc';
  chrome.storage.local.set({ [saveKey]: combined });
  btnEl.textContent = 'Grabbed!';
  btnEl.disabled = false;
  setTimeout(() => { btnEl.textContent = originalText; }, 2000);
}

function tailorStorageKey() {
  return tailorFormat === 'latex' ? 'lastTailoredLatex' : 'lastTailoredResume';
}

function refreshTailorFormatUI() {
  const isLatex = tailorFormat === 'latex';
  document.getElementById('tailorFmtTextBtn').classList.toggle('active', !isLatex);
  document.getElementById('tailorFmtLatexBtn').classList.toggle('active', isLatex);
  document.getElementById('tailorTxtBtn').style.display      = isLatex ? 'none' : '';
  document.getElementById('tailorPdfBtn').style.display      = isLatex ? 'none' : '';
  document.getElementById('tailorUploadBtn').style.display   = isLatex ? 'none' : '';
  document.getElementById('tailorTexBtn').style.display           = isLatex ? '' : 'none';
  document.getElementById('tailorCompileBtn').style.display       = isLatex ? '' : 'none';
  document.getElementById('tailorCompileUploadBtn').style.display = isLatex ? '' : 'none';
  document.getElementById('tailorOverleafBtn').style.display      = isLatex ? '' : 'none';
  document.getElementById('tailorPanelTitle').textContent    = isLatex
    ? 'Tailored Resume — LaTeX source (editable)'
    : 'Tailored Resume (editable)';
  // Score UI only applies to plain-text mode
  renderTailorScores(isLatex ? null : tailorScores);
  document.getElementById('tailorPreview').placeholder = isLatex
    ? 'Your tailored LaTeX resume will appear here — paste it into Overleaf and compile...'
    : 'Your ATS-tailored resume will appear here...';
  // Show stored content for the active format
  chrome.storage.local.get(tailorStorageKey(), (d) => {
    document.getElementById('tailorPreview').value = d[tailorStorageKey()] || '';
  });
}

function renderPopupCerts() {
  const list = document.getElementById('popupCertList');
  const btn  = document.getElementById('certsUploadBtn');
  const lbl  = document.getElementById('popupCertsLabel');
  if (lbl) lbl.textContent = popupCerts.length ? `(${popupCerts.length} saved)` : '(none saved)';
  if (!popupCerts.length) {
    list.innerHTML = '<p style="font-size:11px;color:var(--ink-secondary);margin: 0;">No certifications saved — add them in Settings.</p>';
    btn.disabled = true;
    return;
  }
  btn.disabled = false;
  list.innerHTML = '';
  popupCerts.forEach((c, i) => {
    const label = document.createElement('label');
    label.style.cssText = 'display:flex;align-items:center;gap: var(--sp-2);font-size:11px;cursor:pointer;background:var(--surface-sunk);border:1px solid var(--hairline);border-radius: var(--r-sm);padding: var(--sp-2) var(--sp-3);';
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = true; cb.dataset.idx = i;
    const span = document.createElement('span');
    span.textContent = '' + c.name;
    span.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    label.appendChild(cb);
    label.appendChild(span);
    list.appendChild(label);
  });
}

// Injected into each frame: place cert PDFs into certification/license file inputs
function injectCertFiles(certArr) {
  const toFile = (c) => {
    const byteStr = atob(c.base64);
    const bytes = new Uint8Array(byteStr.length);
    for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
    return new File([new Blob([bytes], { type: 'application/pdf' })], c.name, { type: 'application/pdf' });
  };
  const all = (()=>{const o=[];const v=n=>{try{n.querySelectorAll('input[type="file"]').forEach(e=>o.push(e))}catch(_){}try{n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)v(e.shadowRoot)})}catch(_){}};v(document);return o;})();
  if (!all.length) return 0;
  const certKw   = ['cert', 'license', 'licence', 'credential', 'qualif', 'transcript', 'diploma'];
  const genericKw = ['additional', 'other', 'attach', 'document', 'upload', 'file'];
  const resumeKw = ['resume', 'cv', 'curriculum', 'cover'];
  const hint = el => (el.name + ' ' + el.id + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase();
  let targets = all.filter(el => certKw.some(k => hint(el).includes(k)));
  if (!targets.length) targets = all.filter(el => genericKw.some(k => hint(el).includes(k)) && !resumeKw.some(k => hint(el).includes(k)));
  if (!targets.length) return 0;
  const files = certArr.map(toFile);
  let placed = 0;
  if (targets[0].multiple) {
    try {
      const dt = new DataTransfer();
      files.forEach(f => dt.items.add(f));
      targets[0].files = dt.files;
      targets[0].dispatchEvent(new Event('change', { bubbles: true }));
      targets[0].style.outline = '2px solid #16a34a';
      placed = files.length;
    } catch (_) {}
  } else {
    files.forEach((f, i) => {
      const t = targets[i];
      if (!t) return;
      try {
        const dt = new DataTransfer();
        dt.items.add(f);
        t.files = dt.files;
        t.dispatchEvent(new Event('change', { bubbles: true }));
        t.style.outline = '2px solid #16a34a';
        placed++;
      } catch (_) {}
    });
  }
  return placed;
}

// ── Resume history: save the exact version used for each application ─────────
// One entry per tailoring run (history.js): Fill, Upload and Email all call
// this, and saving the same run again updates its entry.
async function saveTailoredHistory() {
  const s = await chrome.storage.local.get(['lastTailorScores', 'lastTailoredLatex', 'lastTailoredResume', 'lastTailorCL', 'lastTailorInstructions', 'lastTailorRunId']);
  // The popup is LaTeX-only: the result lives in lastTailoredLatex.
  const resumeText = (s.lastTailoredLatex || s.lastTailoredResume || '').trim();
  const instr = s.lastTailorInstructions || {};
  if (!resumeText) return;
  let runId = s.lastTailorRunId;
  if (!runId) {                         // a result tailored before run ids existed
    runId = JafHistory.newId();
    await chrome.storage.local.set({ lastTailorRunId: runId });
  }
  const info = s.lastTailorScores || {};
  await JafHistory.addHistoryEntry({
    runId,
    company:     info.company  || '',
    jobTitle:    info.jobTitle || '',
    scoreBefore: info.before ?? null,
    scoreAfter:  info.after  ?? null,
    resumeText,
    coverLetter: (s.lastTailorCL || '').trim(),
    instructions: instr.text || '',
    instructionsHash: instr.text ? instr.hash : ''
  });
}

// Professional filename based on the candidate's name (never "tailored")
async function candidateFileName(suffix) {
  const d = await chrome.storage.local.get('fullName');
  const base = (d.fullName || '').trim().replace(/[^A-Za-z0-9 ]/g, '').replace(/\s+/g, '_');
  return (base ? base + '_' : '') + suffix;
}

// Download helper (works in extension popup pages)
function downloadFile(content, filename, mimeType) {
  const bytes = Uint8Array.from(unescape(encodeURIComponent(content)), c => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Binary-safe download from base64 (used for compiled PDFs)
function downloadBase64(b64, filename, mimeType) {
  const byteStr = atob(b64);
  const bytes = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function srcKey(s) { let h = 0; for (let i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; } return 'h' + (h >>> 0).toString(36) + '_' + s.length; }

// ── Cover letter file format generators ──────────────────────────────────────
function coverToRtf(text) {
  const esc = text
    .replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}')
    .replace(/[^\x00-\x7F]/g, c => `\\u${c.charCodeAt(0)}?`)
    .split('\n').join('\\par\n');
  return `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0\\froman\\fcharset0 Times New Roman;}}{\\colortbl;}\\f0\\fs24\\sa160\\sl288\\slmult1\n${esc}\\par}`;
}

// ── Shared file-inject helper ─────────────────────────────────────────────────
async function injectCoverFile(content, filename, mimeType, btnEl) {
  const orig = btnEl.textContent; btnEl.disabled = true;
  const b64 = btoa(unescape(encodeURIComponent(content)));
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const results = await jafExecuteScript({
    target: { tabId: tab.id, allFrames: true },
    func: (b64, filename, mimeType) => {
      const byteStr = atob(b64), bytes = new Uint8Array(byteStr.length);
      for (let i = 0; i < byteStr.length; i++) bytes[i] = byteStr.charCodeAt(i);
      const file = new File([new Blob([bytes], { type: mimeType })], filename, { type: mimeType });
      const kw = ['cover','letter','motivation','statement','message'];
      const all = (()=>{const o=[];const v=n=>{try{n.querySelectorAll('input[type="file"]').forEach(e=>o.push(e))}catch(_){}try{n.querySelectorAll('*').forEach(e=>{if(e.shadowRoot)v(e.shadowRoot)})}catch(_){}};v(document);return o;})();
      const target = all.find(el => { const h=(el.name+el.id+(el.getAttribute('aria-label')||'')).toLowerCase(); return kw.some(k=>h.includes(k)); }) ||
        all.find(el => { const h=(el.name+el.id+(el.getAttribute('aria-label')||'')).toLowerCase(); return !['resume','cv','curriculum'].some(k=>h.includes(k)); }) ||
        all[1] || all[0];
      if (!target) return false;
      try { const dt=new DataTransfer(); dt.items.add(file); target.files=dt.files; target.dispatchEvent(new Event('change',{bubbles:true})); target.style.outline='2px solid #16a34a'; return true; }
      catch (_) { return false; }
    }, args: [b64, filename, mimeType]
  }).catch(() => [{ result: false }]);
  const ok = results.some(r => r.result === true);
  btnEl.textContent = ok ? 'Done!' : 'No file input';
  btnEl.disabled = false;
  setTimeout(() => { btnEl.textContent = orig; }, 2500);
}

// Build the cover-letter PDF — always LaTeX-compiled (matching the resume).
// Returns null if the compile fails; callers must surface the error.
async function clPdfBase64(text) {
  const prof = await chrome.storage.local.get(['fullName', 'location', 'phone', 'email']);
  const comp = await chrome.runtime.sendMessage({ type: 'COMPILE_LATEX', source: clToLatex(text, prof) }).catch(() => null);
  return (comp && !comp.error && comp.pdfBase64) ? comp.pdfBase64 : null;
}

function updateSoqWordCount() {
  const text = document.getElementById('soqPreview').value.trim();
  const n = text ? text.split(/\s+/).length : 0;
  const el = document.getElementById('soqWordCount');
  el.textContent = `≈${n} words (target ≤550)`;
  el.style.color = n > 550 ? '#b91c1c' : 'var(--ink-secondary)';
}

function updateSoqEmailHint(text) {
  const hint = document.getElementById('popupSoqLabel');
  if (hint) hint.textContent = (text || '').trim() ? '(ready ✓)' : '(none yet)';
}

async function soqPdfBase64(text) {
  const prof = await chrome.storage.local.get(['fullName', 'lastTailorScores']);
  const jobTitle = (prof.lastTailorScores && prof.lastTailorScores.jobTitle) || '';
  const comp = await chrome.runtime.sendMessage({ type: 'COMPILE_LATEX', source: soqToLatex(text, prof.fullName, jobTitle) }).catch(() => null);
  return (comp && !comp.error && comp.pdfBase64) ? comp.pdfBase64 : null;
}
