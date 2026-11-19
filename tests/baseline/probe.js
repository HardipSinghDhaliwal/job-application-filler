// tests/baseline/probe.js — runs inside the fixture page. Lists every form
// control a person could answer, keyed independently of the extension's own
// field ids, and reads back its current value. The baseline scores these
// readings against tests/baseline/expected/<fixture>.json.
//
// Keys:
//   radio:<name>        one radio group; value = label of the checked option
//   cbgroup:<name>      checkboxes sharing a name; value = labels checked
//   cb:<id|name>        a lone checkbox; value = true/false
//   #<id> | name:<name> | pos:<type>:<n>   everything else; value = text
// A repeated key gets ~2, ~3 … in document order.

window.__jafProbe = (function () {
  const SKIP = new Set(['hidden', 'submit', 'button', 'image', 'reset', 'file']);
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  function deepAll(root, sel, out = []) {
    root.querySelectorAll(sel).forEach(e => out.push(e));
    root.querySelectorAll('*').forEach(e => { if (e.shadowRoot) deepAll(e.shadowRoot, sel, out); });
    return out;
  }

  // Seen by a person: rendered, no hidden ancestor, not transparent, on the page.
  function shown(el) {
    const rects = el.getClientRects();
    if (!rects.length) return false;
    const r = rects[0];
    if (r.width < 2 || r.height < 2 || r.right + scrollX < 0 || r.bottom + scrollY < 0) return false;   // page, not viewport, coordinates
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    }
    return true;
  }

  function byIds(ids) {
    return clean(String(ids || '').split(/\s+/).map(id => (document.getElementById(id) || {}).textContent || '').join(' '));
  }

  // A best-effort label, only to help a person write the expected file.
  function labelOf(el) {
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l && clean(l.textContent)) return clean(l.textContent);
    }
    const wrap = el.closest('label');
    if (wrap && clean(wrap.textContent)) return clean(wrap.textContent);
    if (el.getAttribute('aria-labelledby')) { const t = byIds(el.getAttribute('aria-labelledby')); if (t) return t; }
    if (el.getAttribute('aria-label')) return clean(el.getAttribute('aria-label'));
    return '';
  }

  function questionOf(el, optionText = '') {
    const fs = el.closest('fieldset');
    if (fs) { const lg = fs.querySelector('legend'); if (lg && clean(lg.textContent)) return clean(lg.textContent); }
    const group = el.closest('[role=radiogroup],[role=group]');
    if (group) {
      const t = byIds(group.getAttribute('aria-labelledby')) || clean(group.getAttribute('aria-label'));
      if (t) return t;
    }
    // nearest ancestor whose own text is more than the options
    for (let n = el.parentElement, i = 0; n && i < 6; n = n.parentElement, i++) {
      const t = clean(n.textContent);
      if (t.length > optionText.length + 3) return t.slice(0, 160);
    }
    return '';
  }

  function typeOf(el) {
    if (el.tagName === 'SELECT') return 'select';
    if (el.tagName === 'TEXTAREA') return 'textarea';
    if (el.tagName !== 'INPUT') return 'richtext';
    return (el.type || 'text').toLowerCase();
  }

  function items() {
    const els = deepAll(document, 'input,select,textarea,[contenteditable="true"],[contenteditable=""]')
      .filter(e => !(e.tagName === 'INPUT' && SKIP.has((e.type || '').toLowerCase())))
      .filter(e => !e.closest('[data-jaf-probe-skip]'));
    const sameName = (el) => els.filter(o => o.type === el.type && o.name === el.name && o.getRootNode() === el.getRootNode());
    const seen = {};
    const keyed = (base) => { seen[base] = (seen[base] || 0) + 1; return seen[base] > 1 ? `${base}~${seen[base]}` : base; };
    const done = new Set();
    const out = [];
    els.forEach((el, i) => {
      if (done.has(el)) return;
      const type = typeOf(el);
      const required = el.required || el.getAttribute('aria-required') === 'true';
      if ((type === 'radio' || type === 'checkbox') && el.name && sameName(el).length > 1) {
        const group = sameName(el);
        group.forEach(g => done.add(g));
        const opts = group.map(g => labelOf(g) || g.value);
        const checked = group.filter(g => g.checked).map(g => labelOf(g) || g.value);
        out.push({
          key: keyed((type === 'radio' ? 'radio:' : 'cbgroup:') + el.name), type: type === 'radio' ? 'radio' : 'cbgroup',
          question: questionOf(el, clean(group.map(g => g.closest('label') ? g.closest('label').textContent : '').join(' '))), options: opts, required: group.some(g => g.required || g.getAttribute('aria-required') === 'true'),
          visible: group.some(shown), value: type === 'radio' ? (checked[0] || '') : checked
        });
        return;
      }
      done.add(el);
      if (type === 'checkbox' || type === 'radio') {
        out.push({ key: keyed('cb:' + (el.id || el.name || i)), type: 'checkbox', question: questionOf(el, clean(el.closest('label') ? el.closest('label').textContent : '')), label: labelOf(el), required, visible: shown(el), value: !!el.checked });
        return;
      }
      let value;
      if (type === 'select') value = el.value ? clean((el.selectedOptions[0] || {}).text) : '';
      else if (type === 'richtext') value = clean(el.textContent);
      else value = String(el.value || '');
      out.push({
        key: keyed(el.id ? '#' + el.id : el.name ? 'name:' + el.name : `pos:${type}:${i}`), type,
        label: labelOf(el), placeholder: el.getAttribute('placeholder') || '', role: el.getAttribute('role') || '',
        options: type === 'select' ? [...el.options].map(o => clean(o.text)).slice(0, 12) : undefined,
        required, visible: shown(el), value
      });
    });
    return out;
  }

  return { items };
})();
