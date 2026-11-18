// panel-inject-apply.js — functions injected into each frame: report required fields still empty, apply fills (self-contained)
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

// ── Injected into each frame: report required fields still empty ─────────────
function reportEmptyRequired() {
  const out = [];
  const seen = new Set();
  const labelFor = (el) => {
    let t = '';
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l) t = l.innerText.trim();
    }
    if (!t) t = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || '';
    return t.replace(/\s+/g, ' ').slice(0, 60);
  };
  document.querySelectorAll('input[required], textarea[required], select[required]').forEach(el => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    let empty;
    if (el.type === 'checkbox') empty = !el.checked;
    else if (el.type === 'radio') empty = !document.querySelector(`input[type="radio"][name="${CSS.escape(el.name)}"]:checked`);
    else empty = !(el.value || '').trim();
    if (!empty) return;
    const label = labelFor(el) || (el.type || 'field');
    if (seen.has(label)) return;
    seen.add(label);
    out.push(label);
  });
  deepQueryAll('[role="checkbox"][aria-required="true"]:not(input)').forEach(el => {
    if (el.getAttribute('aria-checked') === 'true') return;
    const label = (el.getAttribute('aria-label') || el.parentElement?.innerText || 'checkbox').replace(/\s+/g, ' ').slice(0, 60);
    if (!seen.has(label)) { seen.add(label); out.push(label); }
  });
  deepQueryAll('[contenteditable="true"][aria-required="true"], [contenteditable=""][aria-required="true"]').forEach(el => {
    if ((el.innerText || '').trim()) return;
    const label = (el.getAttribute('aria-label') || el.parentElement?.innerText || 'text area').replace(/\s+/g, ' ').slice(0, 60);
    if (!seen.has(label)) { seen.add(label); out.push(label); }
  });
  return out;
}

// ── Injected into each frame: apply fills ────────────────────────────────────
async function applyFills(fillMap) {
  let count = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ── Shared robust option matcher (select, combobox, radio, Workday) ──
  // Punctuation-insensitive; whole-word so "male" never matches "female";
  // negation-aware so a "not ..." answer never lands on an affirmative option;
  // token-overlap fallback for long EEO phrasings.
  function pickBest(answer, items, getText) {
    const canon = s => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const STOP = new Set(['a','an','the','i','am','is','are','to','of','and','as','in','on','for','my','me','one','or','more','do','does','have','has','had','been','was','were']);
    const negOf = s => /\b(?:not|no|never|decline|none|refuse)\b/.test(s) || /do not|does not|don t|doesn t|prefer not|wish not/.test(s);
    const lcc = canon(answer);
    if (!lcc) return null;
    const lcTokens = new Set(lcc.split(' ').filter(t => t && !STOP.has(t)));
    const aNeg = negOf(lcc);
    const score = txt => {
      const n = canon(txt); if (!n) return -1;
      if (n === lcc) return 1000;
      try { if (new RegExp('\\b' + escRe(lcc) + '\\b').test(n)) return 800 - Math.abs(n.length - lcc.length); } catch (_) {}
      if (aNeg !== negOf(n)) return -1;
      if (n.startsWith(lcc) || lcc.startsWith(n)) return 600 - Math.abs(n.length - lcc.length);
      if (n.includes(lcc)) return 500 - n.length;
      if (lcc.includes(n) && n.length > 1) return 450 + n.length;
      const nTokens = n.split(' ').filter(t => t && !STOP.has(t));
      const shared = nTokens.filter(t => lcTokens.has(t)).length;
      if (shared > 0) return 100 + (shared / Math.max(lcTokens.size, nTokens.length, 1)) * 100 + shared * 5;
      return -1;
    };
    let best = null, bestScore = 0;
    for (const it of items) { const s = score(getText(it)); if (s > bestScore) { bestScore = s; best = it; } }
    return best;
  }

  // Helper: get option label text for a radio/checkbox
  function getOptLabel(el) {
    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) return lbl.innerText.trim();
    }
    const pl = el.closest('label');
    if (pl) { const c = pl.cloneNode(true); c.querySelectorAll('input').forEach(n => n.remove()); return c.innerText.trim(); }
    return el.value || '';
  }

  // Shadow-DOM-piercing query (matches collectFormFields so field indexes align).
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

  // ── Text / textarea / select / combobox fills ──
  const inputs = deepQueryAll(
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"])' +
    ':not([type="file"]):not([type="image"]):not([type="reset"])' +
    ':not([type="checkbox"]):not([type="radio"]), textarea, select'
  );
  for (let idx = 0; idx < inputs.length; idx++) {
    const el = inputs[idx];
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const value = fillMap[String(idx)];
    if (!value || value === '__SKIP__') continue;
    // Never overwrite a field the user (or the site) already filled
    if (el.tagName !== 'SELECT' && (el.value || '').trim() && !el.dataset.aiFilled) continue;

    const isCombo = el.tagName === 'INPUT' && (
      el.getAttribute('role') === 'combobox' ||
      el.getAttribute('aria-autocomplete') === 'list' ||
      /combobox|select__input|select2/i.test(el.className || ''));

    if (isCombo) {
      // react-select commits ONLY when an option is clicked (mouse events), and its
      // menu opens from the CONTROL element (not the inner input). So: open on the
      // control, wait for options to actually render, then click the match. For a
      // small list (Yes/No) we click directly without typing — react-select's input
      // is React-controlled, so typing to filter is unreliable.
      const val = String(value).trim();
      const lc = val.toLowerCase();
      const control = el.closest('[class*="control"]') || el.closest('[class*="select__"]') || el.parentElement || el;
      const mev = type => new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, view: window });
      const collect = () => {
        const o = [];
        const grab = n => {
          try { n.querySelectorAll('[role="option"], [id*="-option-"], [class*="__option"]').forEach(e => o.push(e)); } catch (_) {}
          try { n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) grab(e.shadowRoot); }); } catch (_) {}
        };
        grab(document);
        return o.filter(e => e.offsetParent !== null && (e.textContent || '').trim());
      };

      try { el.focus(); } catch (_) {}
      el.dispatchEvent(new Event('focus', { bubbles: true }));
      try { control.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); } catch (_) {}
      control.dispatchEvent(mev('mousedown'));
      control.dispatchEvent(mev('mouseup'));
      el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', keyCode: 40, which: 40 }));

      // Wait (poll) for the menu's options to render
      let vis = [];
      for (let t = 0; t < 10 && !vis.length; t++) { await sleep(180); vis = collect(); }

      // Large list without our answer visible → type to filter, then re-collect
      if (vis.length > 6 && !vis.some(o => o.textContent.trim().toLowerCase() === lc)) {
        const cSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (cSetter) cSetter.call(el, val); else el.value = val;
        try { el.dispatchEvent(new InputEvent('input', { bubbles: true, data: val, inputType: 'insertText' })); }
        catch (_) { el.dispatchEvent(new Event('input', { bubbles: true })); }
        for (let t = 0; t < 8; t++) { await sleep(180); const v = collect(); if (v.length) { vis = v; break; } }
      }

      const match = pickBest(val, vis, o => o.textContent) || (vis.length === 1 ? vis[0] : null);
      if (match) {
        try { match.scrollIntoView({ block: 'center' }); } catch (_) {}
        try { match.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); } catch (_) {}
        match.dispatchEvent(mev('mousedown'));
        match.dispatchEvent(mev('mouseup'));
        match.dispatchEvent(mev('click'));
      } else {
        el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', keyCode: 40, which: 40 }));
        await sleep(120);
        el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', keyCode: 13, which: 13 }));
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.style.backgroundColor = '#f0fdf4';
      el.dataset.aiFilled = '1';
      count++;
      continue;
    }

    // Native <select>: pick the <option> whose TEXT (then value) best matches the
    // answer — many selects have option text != value, which a plain el.value =
    // answer would silently miss.
    if (el.tagName === 'SELECT') {
      const opts = Array.from(el.options).filter(o => o.value !== '' && !o.disabled);
      const best = pickBest(value, opts, o => o.text) || pickBest(value, opts, o => o.value);
      if (best) {
        const sset = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        try { el.focus(); } catch (_) {}
        if (sset) sset.call(el, best.value); else el.value = best.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.style.backgroundColor = '#f0fdf4';
        el.dataset.aiFilled = '1';
        count++;
        continue;
      }
    }

    // intl-tel-input phone widgets re-format on input; setting "+1" + the 10 digits
    // locks them to US so the number formats correctly instead of being mangled
    // (e.g. "05 595740950"). Non-phone fields are unaffected.
    let outValue = value;
    if (el.type === 'tel' && (/iti__tel-input|intl-tel/i.test(el.className || '') || el.hasAttribute('data-intl-tel-input-id'))) {
      const digits = String(value).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
      if (digits.length >= 7) outValue = '+1' + digits;
    }
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    // Full event simulation — SPA frameworks (Paycom, Workday, etc.) only
    // register the value if it arrives like real typing
    try { el.focus(); } catch (_) {}
    el.dispatchEvent(new Event('focus', { bubbles: true }));
    if (setter) setter.call(el, outValue); else el.value = outValue;
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: outValue, inputType: 'insertText' }));
    } catch (_) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur',   { bubbles: true }));
    try { el.blur(); } catch (_) {}
    el.style.backgroundColor = '#f0fdf4';
    el.dataset.aiFilled = '1';
    count++;
  }

  // ── Radio button fills (key format: "r:groupName") — shared matcher ──
  Object.entries(fillMap).forEach(([key, value]) => {
    if (!key.startsWith('r:') || !value || value === '__SKIP__') return;
    const groupName = key.slice(2);
    const radios = deepQueryAll(`input[type="radio"][name="${CSS.escape(groupName)}"]`)
      .filter(r => { const st = window.getComputedStyle(r); return st.display !== 'none' && st.visibility !== 'hidden'; });
    if (!radios.length) return;
    // Whole-word + negation-aware: won't pick "Female" for "Male" or flip a "No"
    // answer to "Yes"; exact option text (incl. year ranges) still wins.
    const best = pickBest(value, radios, r => getOptLabel(r) || r.value) || pickBest(value, radios, r => r.value);
    if (best) {
      best.checked = true;
      best.click();
      best.dispatchEvent(new Event('change', { bubbles: true }));
      best.dispatchEvent(new Event('input',  { bubbles: true }));
      best.style.outline = '2px solid #16a34a';
      best.dataset.aiFilled = '1';
      count++;
    }
  });

  // ── Contenteditable fills (key format: "ce:index") ──
  Object.entries(fillMap).forEach(([key, value]) => {
    if (!key.startsWith('ce:') || !value || value === '__SKIP__') return;
    const i = parseInt(key.slice(3));
    const els = deepQueryAll('[contenteditable="true"], [contenteditable=""]');
    const el = els[i];
    if (!el || (el.innerText || '').trim()) return;
    try { el.focus(); } catch (_) {}
    el.dispatchEvent(new Event('focus', { bubbles: true }));
    el.innerText = value;
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
    } catch (_) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    try { el.blur(); } catch (_) {}
    el.style.outline = '2px solid #16a34a';
    el.dataset.aiFilled = '1';
    count++;
  });

  // ── Custom checkbox fills (key format: "cbx:index" for role="checkbox") ──
  Object.entries(fillMap).forEach(([key, value]) => {
    if (!key.startsWith('cbx:') || !/^(true|yes|checked|1)$/i.test(String(value).trim())) return;
    const i = parseInt(key.slice(4));
    const els = deepQueryAll('[role="checkbox"]:not(input)');
    const el = els[i];
    if (el && el.getAttribute('aria-checked') !== 'true') {
      el.click();
      el.style.outline = '2px solid #16a34a';
      count++;
    }
  });

  // ── Checkbox fills (key format: "cb:nameOrId") ──
  Object.entries(fillMap).forEach(([key, value]) => {
    if (!key.startsWith('cb:') || !value || value === '__SKIP__') return;
    const cbId = key.slice(3);
    const cb = deepQueryAll(`input[type="checkbox"][name="${CSS.escape(cbId)}"], input[type="checkbox"][id="${CSS.escape(cbId)}"]`)[0];
    if (!cb) return;
    const shouldCheck = /^(true|yes|checked|1)$/i.test(value.trim());
    if (cb.checked !== shouldCheck) {
      cb.checked = shouldCheck;
      cb.click();
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      cb.style.outline = '2px solid #16a34a';
      cb.dataset.aiFilled = '1';
      count++;
    }
  });

  // ── Workday-style button dropdowns (idx "wd:") — click to open, click option ──
  {
    const wdSelects = deepQueryAll('[aria-haspopup="listbox"]');
    for (let i = 0; i < wdSelects.length; i++) {
      const value = fillMap['wd:' + i];
      if (!value || value === '__SKIP__') continue;
      const el = wdSelects[i];
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      const val = String(value).trim(); const lc = val.toLowerCase();
      const norm = s => (s || '').trim().toLowerCase();
      const mev = t => new MouseEvent(t, { bubbles: true, cancelable: true, button: 0, view: window });
      const collect = () => {
        const o = [];
        const grab = n => {
          try { n.querySelectorAll('[role="option"], li[role="option"], [data-automation-id*="promptOption"], [data-automation-id="menuItem"], [class*="__option"]').forEach(e => o.push(e)); } catch (_) {}
          try { n.querySelectorAll('*').forEach(e => { if (e.shadowRoot) grab(e.shadowRoot); }); } catch (_) {}
        };
        grab(document);
        return o.filter(e => e.offsetParent !== null && (e.textContent || '').trim());
      };
      try { el.scrollIntoView({ block: 'center' }); } catch (_) {}
      try { el.focus(); } catch (_) {}
      try { el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); } catch (_) {}
      el.dispatchEvent(mev('mousedown')); el.dispatchEvent(mev('mouseup')); el.dispatchEvent(mev('click'));
      try { el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', keyCode: 40, which: 40 })); } catch (_) {}
      let vis = [];
      for (let t = 0; t < 12 && !vis.length; t++) { await sleep(180); vis = collect(); }
      const match = pickBest(val, vis, o => o.textContent);
      if (match) {
        try { match.scrollIntoView({ block: 'center' }); } catch (_) {}
        try { match.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); } catch (_) {}
        match.dispatchEvent(mev('mousedown')); match.dispatchEvent(mev('mouseup')); match.dispatchEvent(mev('click'));
        try { el.style.outline = '2px solid #16a34a'; } catch (_) {}
        count++;
      } else {
        try { el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', keyCode: 27, which: 27 })); } catch (_) {}
      }
      await sleep(150);
    }
  }

  return count;
}
