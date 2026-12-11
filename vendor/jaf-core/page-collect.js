// page-collect.js — runs inside each frame of a job page (a classic script:
// no imports, no network). Lists what a person would answer on this frame.
//
//   JafPage.collect() → { url, title, fields: [Field] }
//   JafPage.scan()    → { buttons, signals }   (Next/Submit, CAPTCHA, login…)
//
// Field: { id, kind, label, labelFrom, section, options, required, value,
//          maxLength, accept, multiple, hint: { name, elId, placeholder,
//          autocomplete, automationId, fieldPath } }
//   kind: text email tel url number date textarea richtext select combobox
//         radio checkbox multi yesno file
//
// Only fields a person can see are listed: rendered, no hidden ancestor, not
// transparent, not off-screen, not aria-hidden. Honeypots fail that test or
// say what they are ("leave this field empty").
//
// Label order: label[for] → wrapping <label> → aria-labelledby (every id) →
// aria-label → <legend> → the nearest preceding text inside the field's own
// block. Placeholder and name are hints, never labels.
//
// Ids are stable for the page's life: a DOM path from the nearest ancestor
// with an id, plus the control's name. Each control is stamped with
// data-jaf-id so the apply step finds the same element even after the page
// inserts fields above it.

(function () {
  const VERSION = 3;
  const G = globalThis;
  if (G.JafPage && G.JafPage.collectVersion === VERSION) return;
  const P = G.JafPage = Object.assign(G.JafPage || {}, { collectVersion: VERSION });

  const clean = (s) => String(s == null ? '' : s).replace(/[\u00a0\u200b\s]+/g, ' ').trim();
  const REQ_MARK = /\s*(\*|✱|\(required\))\s*/g;
  const tidy = (s) => clean(String(s || '').replace(REQ_MARK, ' ')).replace(/[:：]\s*$/, '').trim();
  const CONTROL = 'input,select,textarea,[contenteditable="true"],[contenteditable=""],[role=combobox],[role=radio],[role=checkbox],button[aria-haspopup=listbox]';
  const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'image', 'reset']);

  function deepAll(root, sel, out = []) {
    root.querySelectorAll(sel).forEach(e => out.push(e));
    root.querySelectorAll('*').forEach(e => { if (e.shadowRoot) deepAll(e.shadowRoot, sel, out); });
    return out;
  }
  const byId = (el, id) => { const r = el.getRootNode(); return (r.getElementById ? r.getElementById(id) : null) || document.getElementById(id); };

  function shown(el) {
    const rects = el.getClientRects();
    if (!rects.length) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const sx = G.scrollX || 0, sy = G.scrollY || 0;
    if (r.right + sx < 0 || r.bottom + sy < 0) return false;
    for (let n = el; n; n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null) {
      if (n.nodeType !== 1) break;
      const s = getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      if (n.getAttribute('aria-hidden') === 'true' && n !== el) return false;
      if (n.hasAttribute('inert')) return false;
    }
    return true;
  }
  // Native radios and checkboxes are often visually replaced by a styled label.
  function shownOrLabel(el) {
    if (shown(el)) return true;
    const lab = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest('label');
    return !!(lab && shown(lab));
  }

  // File inputs are usually hidden behind a styled drop zone or button: the
  // field counts as visible when its label or that zone is.
  function dropZoneShown(el) {
    const lab = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest('label');
    if (lab && shown(lab)) return true;
    let n = el.parentElement;
    for (let i = 0; i < 3 && n; i++, n = n.parentElement) {
      if (n.querySelectorAll('input[type=file]').length > 1) return false;
      if (shown(n) && /upload|drop|attach|resume|cv\b|browse|choose file/i.test(n.textContent || '')) return true;
    }
    return false;
  }

  const HONEYPOT = /honey ?pot|leave (this |it )?(field |box )?(blank|empty)|do not (fill|enter|type|complete)|don'?t fill/i;

  // Text of a node without the controls' own text (option lists, buttons).
  function textOf(node) {
    if (!node) return '';
    if (node.nodeType === 3) return clean(node.textContent);
    if (node.nodeType !== 1) return '';            // comments and the like say nothing
    const c = node.cloneNode(true);
    c.querySelectorAll('input,select,textarea,button,[role=listbox],[role=option],script,style,svg,noscript,template').forEach(x => x.remove());
    return clean(c.textContent);
  }
  const ownText = (el) => clean([...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' '));

  function labelledBy(el) {
    const ids = clean(el.getAttribute('aria-labelledby')).split(' ').filter(Boolean);
    return clean(ids.map(id => textOf(byId(el, id))).join(' '));
  }

  // The nearest text before the control, staying inside its own block: stop at
  // anything that holds another question's control.
  function precedingText(el, members) {
    const mine = new Set(members || [el]);
    const holdsOther = (n) => n.nodeType === 1 && (n.matches(CONTROL) ? !mine.has(n) : [...n.querySelectorAll(CONTROL)].some(c => !mine.has(c)));
    let node = el;
    for (let depth = 0; depth < 6 && node && node !== document.body; depth++) {
      for (let sib = node.previousSibling; sib; sib = sib.previousSibling) {
        if (sib.nodeType === 1 && holdsOther(sib)) return '';
        if (sib.nodeType === 1 && (sib.tagName === 'BUTTON' || sib.getAttribute('role') === 'button')) continue;   // an action, not a question
        if (sib.nodeType !== 1 && sib.nodeType !== 3) continue;   // an HTML comment
        const t = sib.nodeType === 3 ? clean(sib.textContent) : textOf(sib);
        if (t && t.length >= 2) return t.length > 400 ? t.slice(0, 400) : t;
      }
      node = node.parentElement;
      if (node && holdsOther(node) && depth > 0) {
        // the parent also holds other questions: its own text is not ours
        return '';
      }
    }
    return '';
  }

  // A label that only names the action ("Attach", "Upload a file") is not the
  // question; the question is the group heading (Greenhouse: "Resume/CV").
  const ACTION_ONLY = /^(attach|upload|browse|choose|select|add|drop)( an?| your)?( files?| documents?| here| or drag and drop here)?$/i;
  // A name that is only the empty value (Workday: "Select One Required") names no question.
  const PLACEHOLDER = /^(select one|please select|select|choose( one)?|select an option|none selected|-+)( required)?$/i;
  const named = (t) => t && !PLACEHOLDER.test(tidy(t));
  function groupLabel(el) {
    const g = el.closest('[role=group][aria-labelledby],[role=group][aria-label],fieldset');
    if (!g) return '';
    if (g.tagName === 'FIELDSET') { const lg = g.querySelector(':scope > legend'); return lg ? textOf(lg) : ''; }
    return labelledBy(g) || clean(g.getAttribute('aria-label'));
  }

  function labelFor(el, members) {
    let actionOnly = false;
    if (el.id) {
      const root = el.getRootNode();
      const lab = (root.querySelector ? root.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
      const t = lab && textOf(lab);
      if (t && !ACTION_ONLY.test(t)) return [t, 'label-for'];
      if (t) actionOnly = true;
    }
    const wrap = el.closest('label');
    if (wrap) { const t = textOf(wrap); if (t && !ACTION_ONLY.test(t)) return [t, 'label-wrap']; }
    if (actionOnly || el.type === 'file') { const g = groupLabel(el); if (g) return [g, 'group']; }
    if (el.getAttribute('aria-labelledby')) { const t = labelledBy(el); if (named(t)) return [t, 'aria-labelledby']; }
    if (el.getAttribute('aria-label')) { const t = clean(el.getAttribute('aria-label')); if (named(t)) return [t, 'aria-label']; }
    const fs = el.closest('fieldset');
    if (fs) { const lg = fs.querySelector(':scope > legend'); const t = lg && textOf(lg); if (t) return [t, 'legend']; }
    const t = precedingText(el, members);
    if (t) return [t, 'text'];
    return ['', 'none'];
  }

  // The question for a group of radios/checkboxes/buttons.
  function groupQuestion(members, container) {
    const fs = container.closest('fieldset');
    if (fs && members.every(m => fs.contains(m))) { const lg = fs.querySelector(':scope > legend'); const t = lg && textOf(lg); if (t) return [t, 'legend']; }
    const grp = members[0].closest('[role=radiogroup],[role=group]');
    if (grp && members.every(m => grp.contains(m))) {
      const t = (grp.getAttribute('aria-labelledby') && labelledBy(grp)) || clean(grp.getAttribute('aria-label'));
      if (t) return [t, 'aria-labelledby'];
    }
    const lab = container.querySelector(':scope > label, :scope > legend, :scope > [class*="label" i], :scope > [class*="question" i]');
    if (lab && !lab.querySelector(CONTROL)) { const t = textOf(lab); if (t) return [t, 'text']; }
    const own = ownText(container);
    if (own && own.length > 2) return [own, 'text'];
    const t = precedingText(container, members);
    return t ? [t, 'text'] : ['', 'none'];
  }

  function optionLabel(el) {
    const [t] = labelFor(el, [el]);
    if (t) return t;
    const next = el.nextSibling && clean(el.nextSibling.textContent);
    return next || clean(el.value) || '';
  }

  function section(el) {
    for (let n = el, depth = 0; n && n !== document.body && depth < 12; n = n.parentElement, depth++) {
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
        if (/^H[1-4]$/.test(s.tagName) || s.getAttribute('role') === 'heading') return clean(s.textContent).slice(0, 120);
        const h = s.querySelector && s.querySelector('h1,h2,h3,h4,[role=heading]');
        if (h && !s.querySelector(CONTROL)) return clean(h.textContent).slice(0, 120);
      }
    }
    return '';
  }

  const commonAncestor = (els) => {
    let a = els[0].parentElement;
    while (a && !els.every(e => a.contains(e))) a = a.parentElement;
    return a || document.body;
  };

  // Stable id: path from the nearest ancestor with a usable id.
  const GENERATED_ID = /^(:r[0-9a-z]+:|react-select-|ember\d|ext-gen|mui-|headlessui-|radix-)/i;
  function domPath(el) {
    const parts = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.id && !GENERATED_ID.test(n.id) && n !== el) { parts.unshift('#' + n.id); break; }
      if (n.id && !GENERATED_ID.test(n.id) && n === el) { parts.unshift('#' + n.id); break; }
      const same = n.parentElement ? [...n.parentElement.children].filter(c => c.tagName === n.tagName) : [n];
      parts.unshift(n.tagName.toLowerCase() + (same.length > 1 ? ':' + (same.indexOf(n) + 1) : ''));
      if (parts.length > 12) break;
    }
    return parts.join('>');
  }

  function isRequired(el, labelRaw) {
    return !!(el.required || el.getAttribute('aria-required') === 'true' || /[*✱]\s*$|\(required\)/i.test(labelRaw || ''));
  }

  function hint(el) {
    const fp = el.closest('[data-field-path]');
    const auto = el.closest('[data-automation-id]');
    return {
      name: el.getAttribute('name') || '', elId: el.id || '', placeholder: el.getAttribute('placeholder') || '',
      autocomplete: el.getAttribute('autocomplete') || '',
      automationId: (el.getAttribute('data-automation-id') || (auto && auto.getAttribute('data-automation-id')) || ''),
      fieldPath: (fp && fp.getAttribute('data-field-path')) || ''
    };
  }

  function kindOf(el) {
    const tag = el.tagName;
    if (tag === 'SELECT') return 'select';
    if (tag === 'TEXTAREA') return 'textarea';
    if (tag === 'BUTTON') return 'combobox';
    const role = el.getAttribute('role');
    if (tag !== 'INPUT') return role === 'combobox' ? 'combobox' : role === 'radio' ? 'radio' : role === 'checkbox' ? 'checkbox' : 'richtext';
    const t = (el.type || 'text').toLowerCase();
    if (t === 'radio' || t === 'checkbox' || t === 'file' || t === 'password') return t;
    if (t === 'search') return 'search';
    if (role === 'combobox' || /^(list|both)$/.test(el.getAttribute('aria-autocomplete') || '') || /select__input|autocomplete/i.test(el.className || '')) return 'combobox';
    if (el.closest('[data-automation-id="multiSelectContainer"]')) return 'combobox';     // Workday's "prompt": a list, not free text
    if (['email', 'tel', 'url', 'number', 'date', 'month'].includes(t)) return t === 'month' ? 'date' : t;
    return 'text';
  }

  // Ashby-style yes/no: a pair of Yes/No buttons, sometimes over a checkbox.
  function yesNoPairs(root) {
    const out = [];
    const btns = deepAll(root, 'button').filter(b => /^(yes|no)$/i.test(clean(b.textContent)));
    const seen = new Set();
    for (const b of btns) {
      const box = b.parentElement;
      if (!box || seen.has(box)) continue;
      const pair = [...box.querySelectorAll('button')].filter(x => /^(yes|no)$/i.test(clean(x.textContent)));
      if (pair.length !== 2) continue;
      seen.add(box);
      out.push({ box, buttons: pair });
    }
    return out;
  }

  // MM / DD / YYYY typed in three boxes (Workday) is one date: "MM/DD/YYYY" once all are filled.
  const DATE_SEG = /^(month|day|year|mm|dd|yyyy)$/i;
  const isDateSeg = (e) => e.tagName === 'INPUT' && e.getAttribute('role') === 'spinbutton' && DATE_SEG.test(clean(e.getAttribute('aria-label') || e.getAttribute('placeholder')));
  function segValue(segs) {
    const part = (re) => { const s = segs.find(x => re.test(clean(x.getAttribute('aria-label') || x.getAttribute('placeholder')))); return s ? clean(s.value) : ''; };
    const [m, d, y] = [part(/^(month|mm)$/i), part(/^(day|dd)$/i), part(/^(year|yyyy)$/i)];
    return m && d && y ? `${m}/${d}/${y}` : '';
  }

  function readValue(kind, el, members) {
    if (kind === 'radio') { const c = members.find(m => m.checked || m.getAttribute('aria-checked') === 'true'); return c ? optionLabel(c) : ''; }
    if (kind === 'multi') return members.filter(m => m.checked || m.getAttribute('aria-checked') === 'true').map(optionLabel);
    if (kind === 'checkbox') return !!(el.checked || el.getAttribute('aria-checked') === 'true');
    if (kind === 'yesno') {
      const on = members.find(b => b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-checked') === 'true' || /\b(selected|active|_active|checked)\b/i.test(b.className || ''));
      if (on) return clean(on.textContent);
      const cb = el && el.type === 'checkbox' ? el : null;
      return cb && cb.checked ? 'Yes' : '';
    }
    if (kind === 'select') return el.value ? clean((el.selectedOptions[0] || {}).text) : '';
    if (kind === 'richtext') return clean(el.textContent);
    if (kind === 'combobox' && el.tagName !== 'INPUT') { const t = clean(el.textContent); return /^(select|choose)\b/i.test(t) ? '' : t; }
    if (kind === 'combobox' && !el.value) {
      // react-select shows the chosen option next to an empty input
      // (Greenhouse's phone country: "+1").
      let box = el;
      for (let i = 0; i < 5 && box.parentElement; i++) {
        box = box.parentElement;
        const sv = box.querySelector('[class*="singleValue"],[class*="single-value"],[class*="multi-value__label"],[data-automation-id="selectedItem"]');
        if (sv) return clean(sv.textContent);
      }
      return '';
    }
    if (kind === 'file') return el.files && el.files.length ? [...el.files].map(f => f.name).join(', ') : '';
    return String(el.value || '');
  }

  // Button text → what it does in a form.
  function buttonKind(text) {
    if (/^(sign in|log in|login|create account|sign up|register)\b/i.test(text)) return 'account';
    if (/\b(submit|send application|finish|complete application)\b|^apply( now)?$|^review and submit/i.test(text)) return 'submit';
    if (/^(next|continue|save (and|&) continue|next step|proceed|continue to next step|save and next|review( your application)?$)\b/i.test(text)) return 'next';
    return 'other';
  }
  const btnText = (b) => clean(b.value && b.tagName === 'INPUT' ? b.value : (b.getAttribute('aria-label') || b.textContent)).slice(0, 80);
  const BUTTONS = 'button,input[type=submit],input[type=button],a[role=button],[role=button]';

  // An open modal that holds a form (LinkedIn Easy Apply, most "Apply"
  // pop-ups) is the whole application: the page behind it (search box, job
  // list, its results "Next") is neither read nor clicked. It counts when it
  // has a field (styled radios hide their inputs, so hidden ones count too)
  // or a Next / Submit (a review step has no fields). A cookie banner with a
  // checkbox and "Accept" does not.
  const FORM_INPUT = 'input:not([type=hidden]):not([type=checkbox]):not([type=submit]):not([type=button]),select,textarea,[role=radio],[role=combobox]';
  function activeRoot() {
    const open = deepAll(document, '[role=dialog][aria-modal=true],[role=alertdialog][aria-modal=true],dialog[open]')
      .filter(d => shown(d) && (deepAll(d, FORM_INPUT).length
        || deepAll(d, BUTTONS).some(b => shown(b) && /next|submit/.test(buttonKind(btnText(b))))));
    return open.length ? open[open.length - 1] : document;
  }

  // Results paging ("Previous · Page 12 · Page 13 · Next"): never a form step.
  // Page numbers beside it decide; a form's own Back / Previous does not.
  function isPager(b) {
    if (b.closest('nav,[role=navigation],[class*="pagination" i],[aria-label*="pagination" i]')) return true;
    for (let n = b.parentElement, i = 0; n && i < 3 && n !== document.body && !n.matches('dialog,[role=dialog],form'); n = n.parentElement, i++) {
      const near = [...n.querySelectorAll('button,a')];
      if (near.length > 15) break;
      if (near.some(x => x !== b && /^(page \d+|\d+)$/i.test(clean(x.getAttribute('aria-label') || x.textContent)))) return true;
    }
    return false;
  }

  // A frame nobody can see (LinkedIn's opacity:0 "preload" copy of the
  // site) is not part of the form: nothing in it is read or clicked.
  function frameHidden() {
    if (G.top === G) return false;
    try { if (G.frameElement) return !shown(G.frameElement); } catch (_) { /* cross-origin parent */ }
    return (G.innerWidth || 0) < 2 || (G.innerHeight || 0) < 2;
  }

  // What the page says about a field: aria-invalid, and the error text it
  // points at (aria-errormessage / aria-describedby) or shows beside it. The
  // search climbs only while the block holds no other control.
  const ERR_SEL = '[role=alert],[data-automation-id*=error i],[class*=error i],[class*=invalid i],[class*=feedback i],[id*=error i]';
  function invalidInfo(els) {
    const bad = els.find(e => e.getAttribute('aria-invalid') === 'true');
    const lead = bad || els[0];
    const ref = (lead.getAttribute('aria-errormessage') || (bad ? lead.getAttribute('aria-describedby') : '') || '').split(/\s+/).filter(Boolean);
    let text = ref.map(i => clean((byId(lead, i) || {}).textContent)).filter(Boolean).join(' ');
    for (let n = lead, d = 0; !text && n && n.parentElement && d < 3; d++) {
      n = n.parentElement;
      if (deepAll(n, CONTROL).some(c => !els.includes(c) && shown(c))) break;
      const e = deepAll(n, ERR_SEL).find(x => shown(x) && !x.contains(lead) && !x.querySelector(CONTROL) && clean(x.textContent));
      if (e) text = clean(e.textContent);
    }
    if (!bad && !text) return null;
    return { invalid: !!bad, text: text.slice(0, 160) };
  }

  function collect() {
    if (frameHidden()) return { url: location.href, title: document.title, fields: [] };
    const els = deepAll(activeRoot(), CONTROL)
      .filter(e => !(e.tagName === 'INPUT' && SKIP_TYPES.has((e.type || '').toLowerCase())))
      .filter(e => !e.disabled && !e.readOnly);
    const used = new Set();
    const fields = [];
    const ids = {};
    const add = (f, stampEls) => {
      let id = f.id; ids[id] = (ids[id] || 0) + 1; if (ids[id] > 1) id += '~' + ids[id];
      f.id = id;
      const bad = invalidInfo(stampEls);
      if (bad) { if (bad.invalid) f.invalid = true; if (bad.text) f.errorText = bad.text; }
      stampEls.forEach((e, i) => { e.setAttribute('data-jaf-id', id); e.setAttribute('data-jaf-opt', String(i)); });
      fields.push(f);
    };

    for (const { box, buttons } of yesNoPairs(document)) {
      if (!buttons.some(shown)) continue;
      let container = box, cb = null;
      for (let i = 0; i < 3 && container.parentElement; i++) {
        container = container.parentElement;
        cb = container.querySelector('input[type=checkbox]');
        if (cb || container.querySelector('label,legend')) break;
      }
      if (cb) used.add(cb);
      const [labelRaw, from] = groupQuestion(buttons, container);
      add({ id: domPath(container) + '|yesno', kind: 'yesno', label: tidy(labelRaw), labelFrom: from, section: section(container),
        options: ['Yes', 'No'], required: !!(cb && isRequired(cb, labelRaw)) || /[*✱]\s*$/.test(labelRaw), value: readValue('yesno', cb, buttons),
        hint: hint(cb || buttons[0]) }, buttons);
    }

    const segs = els.filter(isDateSeg);
    for (const s of segs) {
      if (used.has(s)) continue;
      let box = s.parentElement;
      while (box && box !== document.body && segs.filter(x => box.contains(x)).length < 3) box = box.parentElement;
      const group = box ? segs.filter(x => box.contains(x)) : [];
      if (group.length !== 3 || group.some(x => used.has(x))) continue;
      group.forEach(x => used.add(x));
      if (!group.every(shown)) continue;
      let [q, from] = groupQuestion(group, box);
      if (!q && box.parentElement) [q, from] = groupQuestion(group, box.parentElement);
      add({ id: domPath(box) + '|datesegs', kind: 'date', label: tidy(q), labelFrom: from, section: section(box),
        required: /[*✱]\s*$/.test(q || '') || group.some(x => isRequired(x)), value: segValue(group), hint: hint(group[0]) }, group);
    }

    for (const el of els) {
      if (used.has(el)) continue;
      const kind = kindOf(el);
      if (kind === 'radio' || kind === 'checkbox') {
        const name = el.getAttribute('name');
        let members;
        if (kind === 'radio') {
          members = name ? els.filter(o => kindOf(o) === 'radio' && o.getAttribute('name') === name && o.getRootNode() === el.getRootNode())
            : (el.closest('[role=radiogroup]') ? [...el.closest('[role=radiogroup]').querySelectorAll('[role=radio],input[type=radio]')] : [el]);
        } else {
          members = name ? els.filter(o => kindOf(o) === 'checkbox' && o.getAttribute('name') === name && o.getRootNode() === el.getRootNode()) : [el];
          if (members.length === 1) {
            // unnamed or uniquely named boxes side by side under one question
            const run = [el];
            for (let i = els.indexOf(el) + 1; i < els.length; i++) {
              const o = els[i];
              if (kindOf(o) !== 'checkbox' || used.has(o)) break;
              const lca = commonAncestor([...run, o]);
              if ([...lca.querySelectorAll(CONTROL)].some(c => kindOf(c) !== 'checkbox')) break;
              run.push(o);
            }
            members = run;
          }
        }
        members.forEach(m => used.add(m));
        const visible = members.filter(shownOrLabel);
        if (!visible.length) continue;
        const container = commonAncestor(members.length > 1 ? members : [el]);
        if (members.length === 1 && kind === 'checkbox') {
          const [optRaw] = labelFor(el, [el]);
          const [qRaw] = groupQuestion([el], container.parentElement || container);
          const label = tidy(optRaw && qRaw && !qRaw.includes(optRaw) ? qRaw + ' — ' + optRaw : optRaw || qRaw);
          if (HONEYPOT.test(label + ' ' + (el.name || '') + ' ' + (el.id || ''))) continue;
          add({ id: domPath(el) + '|' + (name || ''), kind: 'checkbox', label, labelFrom: optRaw ? 'label' : 'text', section: section(el),
            required: isRequired(el, optRaw), value: readValue('checkbox', el), hint: hint(el) }, [el]);
          continue;
        }
        const [qRaw, from] = groupQuestion(members, container);
        const gk = kind === 'radio' ? 'radio' : 'multi';
        add({ id: domPath(container) + '|' + gk + ':' + (name || ''), kind: gk, label: tidy(qRaw), labelFrom: from, section: section(container),
          options: members.map(optionLabel), required: members.some(m => isRequired(m)) || /[*✱]\s*$/.test(qRaw || ''),
          value: readValue(gk, el, members), hint: hint(el) }, members);
        continue;
      }
      if (!shown(el) && !(kind === 'file' && dropZoneShown(el))) continue;
      used.add(el);
      const [labelRaw, from] = labelFor(el, [el]);
      const label = tidy(labelRaw);
      const h = hint(el);
      if (HONEYPOT.test(label + ' ' + h.name + ' ' + h.elId)) continue;
      const f = { id: domPath(el) + '|' + (h.name || h.elId), kind, label, labelFrom: from, section: section(el),
        required: isRequired(el, labelRaw), value: readValue(kind, el), hint: h };
      if (kind === 'select') f.options = [...el.options].filter(o => o.value !== '' || o.index > 0).map(o => clean(o.text)).filter(Boolean);
      if (el.maxLength > 0 && el.maxLength < 100000) f.maxLength = el.maxLength;
      if (kind === 'file') { f.accept = el.accept || ''; f.multiple = !!el.multiple; }
      add(f, [el]);
    }
    return { url: location.href, title: document.title, fields };
  }

  // What the page offers next and what must stop an automatic run.
  function scan() {
    if (frameHidden()) return { url: location.href, buttons: [], signals: { captcha: false, password: false, signaturePad: false, signature: false, errors: [] } };
    const root = activeRoot();
    const btnEls = deepAll(root, BUTTONS).filter(shown);
    const buttons = btnEls.map((b) => {
      const text = btnText(b);
      const id = 'btn:' + domPath(b);
      b.setAttribute('data-jaf-btn', id);
      let kind = buttonKind(text);
      if (kind === 'next' && isPager(b)) kind = 'other';
      return { id, text, kind, disabled: !!(b.disabled || b.getAttribute('aria-disabled') === 'true') };
    }).filter(b => b.text);
    const has = (sel) => deepAll(document, sel).some(shown);
    const pageText = clean(document.body ? document.body.innerText : '').slice(0, 20000).toLowerCase();
    // Only a challenge a person can see stops a run. Invisible reCAPTCHA (the
    // corner badge, size=invisible) and invisible hCaptcha check in the
    // background when the person's own Continue is pressed; if they escalate,
    // the visible challenge shows up on the next scan and stops the run there.
    const invisibleCaptcha = (el) => /[?&]size=invisible\b/.test(el.src || '') || el.getAttribute('data-size') === 'invisible'
      || !!el.closest('.grecaptcha-badge,[data-size="invisible"]');
    const captchaShown = deepAll(document, 'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],iframe[src*="captcha"],.g-recaptcha,.h-captcha,[data-sitekey],.cf-turnstile')
      .some(el => shown(el) && !invisibleCaptcha(el));
    const signals = {
      captcha: captchaShown,
      password: has('input[type=password]'),
      // A pad you draw on: no host can sign it. The words alone (a typed-name
      // signature) are signature, but signaturePad stays false.
      signaturePad: has('canvas[class*="sign" i],[class*="signature" i] canvas,[data-automation-id*="signature" i] canvas'),
      signature: has('canvas[class*="sign" i],[class*="signature" i] canvas,[data-automation-id*="signature" i]') || /\belectronic signature\b|\be-?signature\b/.test(pageText),
      errors: deepAll(root, '[aria-invalid=true],[role=alert],.error,.errors,[class*="error-message" i]').filter(shown).map(e => clean(e.textContent).slice(0, 120)).filter(Boolean).slice(0, 8)
    };
    return { url: location.href, buttons, signals };
  }

  P.collect = collect;
  P.scan = scan;
  P.activeRoot = activeRoot;
  P._u = { clean, deepAll, shown, shownOrLabel, optionLabel, kindOf, readValue, textOf, segValue };
})();
