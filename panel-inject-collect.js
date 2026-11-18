// panel-inject-collect.js — functions injected into each frame of the job page: accessibility-tree labels and field collection (self-contained: chrome.scripting serializes them)
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

// ── Injected into each frame: collect fields ──────────────────────────────────
// ── Accessibility-tree enrichment (Chrome DevTools Protocol) ─────────────────
// Attaches the accessible NAME/role/required that a screen reader computes for
// each control — the cleanest, most authoritative description of what a field
// asks. Best-effort: silently skips if DevTools is open or debugger is denied.
async function enrichFieldsWithAX(tabId, fields) {
  let attached = false, enriched = 0;
  try {
    const gate = await chrome.storage.local.get('axTreeEnabled');
    if (gate.axTreeEnabled === false) { return { enriched: 0, skipped: true }; }
    // debugger is an optional permission, granted in Settings → Site access.
    if (!chrome.debugger || !(await chrome.permissions.contains({ permissions: ['debugger'] }))) {
      return { enriched: 0, skipped: true };
    }
    await chrome.debugger.attach({ tabId }, '1.3');
    attached = true;
    try { await chrome.debugger.sendCommand({ tabId }, 'DOM.enable'); } catch (_) {}
    try { await chrome.debugger.sendCommand({ tabId }, 'Accessibility.enable'); } catch (_) {}
    const dom = await chrome.debugger.sendCommand({ tabId }, 'DOM.getDocument', { depth: -1, pierce: true });
    const ax  = await chrome.debugger.sendCommand({ tabId }, 'Accessibility.getFullAXTree');
    // Walk the DOM to map backendNodeId -> our data-jaf-uid marker.
    const uidByBackend = {};
    (function walk(n) {
      if (!n) return;
      const a = n.attributes;
      if (a) for (let i = 0; i < a.length; i += 2) if (a[i] === 'data-jaf-uid') uidByBackend[n.backendNodeId] = a[i + 1];
      if (n.children) n.children.forEach(walk);
      if (n.contentDocument) walk(n.contentDocument);
      if (n.shadowRoots) n.shadowRoots.forEach(walk);
    })(dom.root);
    const byUid = {};
    for (const f of fields) if (f.uid) byUid[f.uid] = f;
    for (const node of (ax.nodes || [])) {
      const bid = node.backendDOMNodeId;
      if (bid == null) continue;
      const uid = uidByBackend[bid];
      if (!uid) continue;
      const f = byUid[uid];
      if (!f) continue;
      const name = node.name && node.name.value;
      const desc = node.description && node.description.value;
      const role = node.role && node.role.value;
      if (name && String(name).trim()) { f.axLabel = String(name).trim(); enriched++; }
      if (desc && String(desc).trim()) f.axDescription = String(desc).trim();
      if (role) f.axRole = role;
      for (const pr of (node.properties || [])) {
        if (pr.name === 'required' && pr.value && pr.value.value) f.axRequired = true;
        if (pr.name === 'invalid'  && pr.value && pr.value.value && pr.value.value !== 'false') f.axInvalid = true;
      }
    }
  } catch (e) {
    console.warn('[AX] enrichment skipped:', e && e.message);
  } finally {
    if (attached) { try { await chrome.debugger.detach({ tabId }); } catch (_) {} }
    for (const f of fields) delete f.uid; // never ship the marker to the AI
  }
  return { enriched };
}

function collectFormFields() {
  const fields = [];
  const seen   = new Set();

  // ── Helper: get best label for an element ──
  function getLabel(el, idx) {
    let label = '';
    // Search within the element's OWN root (shadow root or document) for label[for]
    const root = (el.getRootNode && el.getRootNode()) || document;
    if (el.id) {
      const lbl = (root.querySelector ? root.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null)
               || document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) label = lbl.innerText.trim();
    }
    if (!label) label = el.getAttribute('aria-label') || '';
    if (!label && el.getAttribute('aria-labelledby')) {
      const lid = el.getAttribute('aria-labelledby');
      const lbl = (root.getElementById && root.getElementById(lid)) || document.getElementById(lid);
      if (lbl) label = lbl.innerText?.trim() || '';
    }
    if (!label) label = el.getAttribute('placeholder') || '';
    if (!label) label = el.name || '';
    // Custom / shadow-DOM fields (SmartRecruiters, Paylocity, etc.) put the question
    // in a sibling or ancestor — often OUTSIDE the field's own shadow root. Walk up,
    // CROSSING shadow boundaries via the host, checking preceding siblings first.
    if (!label) {
      const own = (el.value || el.textContent || '').replace(/\s+/g, ' ').trim();
      const clean = t => { let s = (t || '').replace(/\s+/g, ' ').trim(); if (own) s = s.replace(own, '').trim(); return s; };
      let node = el;
      for (let hop = 0; hop < 8 && node && !label; hop++) {
        let parent = node.parentElement;
        if (!parent) { const r = node.getRootNode && node.getRootNode(); parent = (r && r.host) ? r.host : null; }
        node = parent;
        if (!node) break;
        const cands = [];
        let sib = node.previousElementSibling;
        for (let i = 0; i < 3 && sib; i++) { cands.push(sib); sib = sib.previousElementSibling; }
        cands.push(node);
        for (const c of cands) {
          const text = clean(c.innerText || c.textContent);
          if (text && text.length >= 2 && text.length <= 200) { label = text; break; }
        }
      }
    }
    return label || `field_${idx}`;
  }

  // ── Helper: get option label for a radio/checkbox ──
  function getOptionLabel(el) {
    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) return lbl.innerText.trim();
    }
    const parentLabel = el.closest('label');
    if (parentLabel) {
      const clone = parentLabel.cloneNode(true);
      clone.querySelectorAll('input').forEach(n => n.remove());
      const t = clone.innerText.trim();
      if (t) return t;
    }
    return el.value || el.id || '';
  }

  // Traverse shadow DOM too — component-based ATS (SmartRecruiters, etc.) render
  // their native inputs inside custom-element shadow roots that querySelectorAll
  // can't see. Returns identical results to querySelectorAll on normal pages.
  function deepQueryAll(sel, root) {
    const r = root || document; const out = []; const seen = new Set();
    const visit = (node) => {
      let m; try { m = node.querySelectorAll(sel); } catch (_) { m = []; }
      for (const el of m) if (!seen.has(el)) { seen.add(el); out.push(el); }
      let all; try { all = node.querySelectorAll('*'); } catch (_) { all = []; }
      for (const el of all) if (el.shadowRoot) visit(el.shadowRoot);
    };
    visit(r); return out;
  }

  // ── Helper: sanitized raw HTML around a field, attached as field.htmlContext
  // so the AI can read the exact question wording/format/units instead of just
  // the (sometimes garbled) extracted label. ──
  const HTML_CTX_KEEP_ATTRS = ['id','name','type','placeholder','required','aria-label','aria-labelledby','aria-required','aria-describedby','role','for','value','maxlength','min','max','pattern'];
  function sanitizeHtmlContext(container, cap) {
    try {
      const clone = container.cloneNode(true);
      clone.querySelectorAll('script,style,svg,noscript,img,link,iframe').forEach(n => n.remove());
      [clone, ...clone.querySelectorAll('*')].forEach(n => {
        for (const a of Array.from(n.attributes)) { if (!HTML_CTX_KEEP_ATTRS.includes(a.name.toLowerCase())) n.removeAttribute(a.name); }
      });
      let html = clone.outerHTML.replace(/\s+/g, ' ').trim();
      if (html.length > cap) html = html.slice(0, cap) + '…';
      return html;
    } catch (_) { return ''; }
  }
  // Smallest ancestor (max 4 hops) that holds <=3 form controls and has at
  // least as much text as the label — a "compact container" around the field.
  function pickHtmlContainer(el, labelLen) {
    let node = el.parentElement;
    for (let hop = 0; hop < 4 && node; hop++) {
      let ctrlCount = 0;
      try { ctrlCount = node.querySelectorAll('input,select,textarea,[contenteditable],[role="checkbox"]').length; } catch (_) { ctrlCount = 99; }
      const textLen = (node.innerText || '').length;
      if (ctrlCount <= 3 && textLen >= labelLen) return node;
      node = node.parentElement;
    }
    return el.closest('div,fieldset,li,section,tr,dd') || el.parentElement;
  }
  function attachHtmlContext(field, el, labelText, cap) {
    try {
      const container = pickHtmlContainer(el, labelText.length);
      const html = sanitizeHtmlContext(container, cap || 700);
      if (html && html.length >= labelText.length + 20) field.htmlContext = html;
      // Tag the element with a globally-unique id so the accessibility-tree
      // pass (enrichFieldsWithAX) can join the AX node back to THIS field,
      // even across iframes where the numeric idx would collide.
      try { const uid = 'jaf-' + Math.random().toString(36).slice(2, 10); el.setAttribute('data-jaf-uid', uid); field.uid = uid; } catch (_) {}
    } catch (_) {}
  }

  // ── Text / select inputs ──
  const inputs = deepQueryAll(
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"])' +
    ':not([type="file"]):not([type="image"]):not([type="reset"])' +
    ':not([type="checkbox"]):not([type="radio"]), textarea, select'
  );

  inputs.forEach((el, idx) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    // Skip fields that already have a value — never overwrite entered data
    if (el.tagName === 'SELECT') {
      const curText = (el.options[el.selectedIndex]?.text || '').trim();
      if (el.selectedIndex > 0 && (el.value || '').trim() &&
          !/^(select|choose|please|pick|none|--)/i.test(curText)) return;
    } else if ((el.value || '').trim()) {
      return;
    }
    const label = getLabel(el, idx);
    const key = label + '|' + el.tagName + '|' + (el.name || el.id || idx);
    if (seen.has(key)) return;
    seen.add(key);
    // Searchable dropdowns (react-select/select2 — Greenhouse etc.) are text
    // inputs in the DOM; tag them so the AI answers with option text, not free text
    const isCombo = el.tagName === 'INPUT' && (
      el.getAttribute('role') === 'combobox' ||
      el.getAttribute('aria-autocomplete') === 'list' ||
      /combobox|select__input|select2/i.test(el.className || ''));
    const field = { idx, label: label.slice(0, 120), type: isCombo ? 'combobox' : (el.type || el.tagName.toLowerCase()), name: el.name || el.id || '', required: el.required, currentValue: el.value || '' };
    if (el.tagName === 'SELECT') field.options = Array.from(el.options).map(o => o.text).slice(0, 20);
    // Length limits: the maxlength attribute + any "max N words/characters" text near the field
    const mlAttr = parseInt(el.getAttribute('maxlength'));
    if (!isNaN(mlAttr) && mlAttr > 0) field.maxChars = mlAttr;
    let limCtx = label + ' ';
    let ln = el.closest('div, fieldset, li, section') || el.parentElement;
    for (let i = 0; i < 3 && ln; i++) { limCtx += ' ' + (ln.innerText || ''); ln = ln.parentElement; }
    limCtx = limCtx.replace(/\s+/g, ' ');
    const wMatch = limCtx.match(/(?:max(?:imum)?\s*(?:of\s*)?|up to|no more than|within)\s*(\d{2,4})\s*words?/i)
                || limCtx.match(/(\d{2,4})\s*words?\s*(?:max|maximum|or less|or fewer|limit)/i);
    if (wMatch) field.wordLimit = parseInt(wMatch[1]);
    const cMatch = limCtx.match(/(?:max(?:imum)?\s*(?:of\s*)?|up to|no more than|within)\s*(\d{2,5})\s*(?:characters?|chars?)/i)
                || limCtx.match(/(\d{2,5})\s*(?:characters?|chars?)\s*(?:max|maximum|or less|limit)/i);
    if (cMatch) field.charLimit = parseInt(cMatch[1]);
    // Placeholder is a strong format hint (phone masks, date formats, etc.)
    const ph = (el.getAttribute('placeholder') || '').trim();
    if (ph && ph !== field.label) field.placeholder = ph.slice(0, 60);
    attachHtmlContext(field, el, label);
    fields.push(field);
  });

  // ── Radio button groups ──
  const radioGroupMap = {};
  deepQueryAll('input[type="radio"]').forEach(el => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    const name = el.name || el.id || 'radio_anon';
    if (!radioGroupMap[name]) radioGroupMap[name] = { firstEl: el, els: [], options: [], checked: null, required: el.required };
    const optLabel = getOptionLabel(el);
    radioGroupMap[name].options.push(optLabel);
    radioGroupMap[name].els.push(el);
    if (el.checked) radioGroupMap[name].checked = optLabel;
  });

  Object.entries(radioGroupMap).forEach(([name, group]) => {
    if (group.checked) return; // already answered — skip
    const key = 'radio|' + name;
    if (seen.has(key)) return;
    seen.add(key);

    // Find question text
    let question = '';
    const el = group.firstEl;
    const fieldset = el.closest('fieldset');
    if (fieldset) { const legend = fieldset.querySelector('legend'); if (legend) question = legend.innerText.trim(); }
    if (!question && el.getAttribute('aria-labelledby')) {
      const lbl = document.getElementById(el.getAttribute('aria-labelledby'));
      if (lbl) question = lbl.innerText.trim();
    }
    if (!question) {
      const optTexts = group.options.map(o => o.toLowerCase());
      let node = el.parentElement;
      for (let i = 0; i < 7 && node; i++) {
        let text = node.innerText?.replace(/\s+/g, ' ').trim();
        if (text && text.length > 5 && text.length < 300) {
          optTexts.forEach(o => { text = text.replace(new RegExp('\\b' + o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi'), ''); });
          text = text.replace(/\s+/g, ' ').trim();
          if (text.length > 8) { question = text.slice(0, 150); break; }
        }
        node = node.parentElement;
      }
    }
    if (!question) question = name;

    const radioField = {
      idx: 'r:' + name,
      label: question,
      type: 'radio',
      name,
      required: group.required,
      options: group.options,
      currentValue: group.checked || ''
    };
    // Group htmlContext: sanitized common ancestor of every radio in the group.
    try {
      let anc = group.els[0];
      for (let i = 1; i < group.els.length; i++) { while (anc && !anc.contains(group.els[i])) anc = anc.parentElement; }
      if (anc) {
        const html = sanitizeHtmlContext(anc, 900);
        if (html && html.length >= question.length + 20) radioField.htmlContext = html;
      }
    } catch (_) {}
    fields.push(radioField);
  });

  // ── Standalone checkboxes ──
  deepQueryAll('input[type="checkbox"]').forEach((el, idx) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    if (el.checked) return; // already checked — leave it alone
    const label = getOptionLabel(el) || getLabel(el, idx);
    const key = 'checkbox|' + label + '|' + (el.name || el.id || idx);
    if (seen.has(key)) return;
    seen.add(key);
    const cbField = {
      idx: 'cb:' + (el.name || el.id || idx),
      label: label.slice(0, 120),
      type: 'checkbox',
      name: el.name || el.id || '',
      required: el.required,
      currentValue: el.checked ? 'checked' : 'unchecked'
    };
    attachHtmlContext(cbField, el, label);
    fields.push(cbField);
  });

  // ── Custom checkboxes (role="checkbox" divs/spans — Paycom & other SPAs) ──
  deepQueryAll('[role="checkbox"]:not(input)').forEach((el, i) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    if (el.getAttribute('aria-checked') === 'true') return; // already checked
    let label = (el.getAttribute('aria-label') || '').trim();
    if (!label && el.getAttribute('aria-labelledby')) {
      label = document.getElementById(el.getAttribute('aria-labelledby'))?.innerText?.trim() || '';
    }
    if (!label) label = (el.closest('label')?.innerText || el.parentElement?.innerText || '').replace(/\s+/g, ' ').trim();
    if (!label) return;
    const key = 'cbx|' + label;
    if (seen.has(key)) return;
    seen.add(key);
    const cbxField = {
      idx: 'cbx:' + i,
      label: label.slice(0, 120),
      type: 'checkbox',
      name: '',
      required: el.getAttribute('aria-required') === 'true',
      currentValue: 'unchecked'
    };
    attachHtmlContext(cbxField, el, label);
    fields.push(cbxField);
  });

  // ── Rich-text / contenteditable fields (Paycom "Job Duties" etc.) ──
  deepQueryAll('[contenteditable="true"], [contenteditable=""]').forEach((el, i) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    if ((el.innerText || '').trim()) return; // already has content
    let label = (el.getAttribute('aria-label') || '').trim();
    if (!label && el.getAttribute('aria-labelledby')) {
      label = document.getElementById(el.getAttribute('aria-labelledby'))?.innerText?.trim() || '';
    }
    if (!label) label = el.getAttribute('placeholder') || el.dataset?.placeholder || '';
    if (!label) {
      let node = el.parentElement;
      for (let k = 0; k < 4 && node; k++) {
        const t = node.innerText?.replace(/\s+/g, ' ').trim();
        if (t && t.length < 80) { label = t; break; }
        node = node.parentElement;
      }
    }
    if (!label) return;
    const key = 'ce|' + label + '|' + i;
    if (seen.has(key)) return;
    seen.add(key);
    const ceField = {
      idx: 'ce:' + i,
      label: label.slice(0, 120),
      type: 'textarea',
      name: '',
      required: el.getAttribute('aria-required') === 'true',
      currentValue: ''
    };
    attachHtmlContext(ceField, el, label);
    fields.push(ceField);
  });

  // ── Workday-style button dropdowns ("Select One" → opens a listbox) ──
  // These are <button>/<div> controls with aria-haspopup="listbox", NOT <select>,
  // so nothing above catches them. Index as "wd:<position>" (applyFills re-queries
  // the same selector in the same order).
  deepQueryAll('[aria-haspopup="listbox"]').forEach((el, i) => {
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return;
    const cur = (el.innerText || el.textContent || '').trim();
    // Skip if it already holds a real selection (don't overwrite the user).
    if (cur && !/^\s*select(\s+one)?\s*\.{0,3}\s*$/i.test(cur)) return;
    const ff = el.closest('[data-automation-id^="formField"]') || el.closest('div,fieldset,li,section');
    let label = '';
    if (ff) { const lb = ff.querySelector('label,legend,h1,h2,h3,h4'); if (lb) label = (lb.innerText || '').trim(); }
    if (!label) label = el.getAttribute('aria-label') || cur || '';
    const required = /\*|\brequired\b/i.test((ff && ff.innerText) || '') || el.getAttribute('aria-required') === 'true';
    const field = { idx: 'wd:' + i, type: 'wdselect', label: label, required: required };
    attachHtmlContext(field, el, label);
    fields.push(field);
  });

  // ── Repeated sections (multiple employer/education/reference blocks) ──
  // Help the AI fill DIFFERENT history entries per section instead of duplicating
  // one: (a) number repeated empty labels; (b) surface already-filled siblings as
  // read-only context (idx "ctx:" is never applied) so a used value isn't reused.
  const _normLbl = s => (s || '').toLowerCase().replace(/\(?\s*\d+\s*\)?/g, ' ').replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const _tot = {}, _seen = {};
  fields.forEach(f => { const k = (f.type || '') + '|' + _normLbl(f.label); _tot[k] = (_tot[k] || 0) + 1; });
  fields.forEach(f => { const k = (f.type || '') + '|' + _normLbl(f.label); if (_tot[k] > 1) { _seen[k] = (_seen[k] || 0) + 1; f.occurrence = _seen[k]; f.occurrenceTotal = _tot[k]; } });
  try {
    const _emptyLabels = new Set(fields.map(f => _normLbl(f.label)));
    let _cn = 0;
    for (const el of deepQueryAll('input:not([type="hidden"]):not([type="file"]):not([type="submit"]):not([type="button"]), textarea, select')) {
      if (_cn >= 30) break;
      const st = window.getComputedStyle(el); if (st.display === 'none' || st.visibility === 'hidden') continue;
      let val = '';
      if (el.tagName === 'SELECT') { const t = (el.options[el.selectedIndex] && el.options[el.selectedIndex].text || '').trim(); if (el.selectedIndex > 0 && !/^(select|choose|please|pick|none|--)/i.test(t)) val = t; }
      else val = (el.value || '').trim();
      if (!val) continue;
      const lbl = getLabel(el, 0);
      if (_emptyLabels.has(_normLbl(lbl))) {
        fields.push({ idx: 'ctx:' + (_cn++), label: lbl.slice(0, 120), type: 'filled-context', filled: true, value: val.slice(0, 80) });
      }
    }
  } catch (_) {}

  return fields;
}
