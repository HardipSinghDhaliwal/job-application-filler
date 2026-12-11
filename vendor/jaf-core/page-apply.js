// page-apply.js — runs inside each frame, after page-collect.js. Sets one
// field the way a person would, then reads it back.
//
//   await JafPage.apply(id, value, { variants }) → { ok, before, value, unconfirmed?, note? }
//   JafPage.read(id)                → current value ('' / false / [] when empty)
//   await JafPage.restore(id, before)  (Undo)
//   JafPage.locate(id, option?)     → viewport rect, for hosts with real input
//   JafPage.focusForTyping(id) / JafPage.commit(id)   (host types between them)
//   JafPage.options(id)             → open list's options [{ text, rect }]
//   JafPage.trustedPlan(id) / openChoice(id, variants, ms) / closeList(id)   (host clicks between them)
//   JafPage.clickButton(btnId)
//
// How each kind is set:
//   text, textarea   focus, the element's native value setter, an
//                    insertText InputEvent, change, blur (React, Angular and
//                    Vue all read that path)
//   richtext         focus, select all, execCommand('insertText')
//   select           native setter to the option, input + change
//   radio, checkbox  click(): the browser flips the state and fires the
//                    events frameworks listen to. Never set .checked first.
//   combobox         open it, type, wait for the list, click the option that
//                    means the value. No matching option: cleared and
//                    reported. The first option is never picked by default.
//   yesno            click the Yes or No button
// Nothing is retried blindly: when the read-back differs, the result says so.

(function () {
  const VERSION = 4;
  const G = globalThis;
  if (!G.JafPage || !G.JafPage._u) throw new Error('page-collect.js must load first');
  if (G.JafPage.applyVersion === VERSION) return;
  const P = G.JafPage;
  P.applyVersion = VERSION;
  const { clean, deepAll, shown, optionLabel, kindOf, readValue, segValue } = P._u;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  // ── pickOption: same rules as match.js (kept in step by tests) ──────────
  const norm = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
  const tokens = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter(Boolean);
  function pickOption(options, variants) {
    const vs = variants.filter(v => v != null && v !== '');
    if (!vs.length) return -1;
    const vn = vs.map(norm);
    const exact = options.findIndex(o => vn.includes(norm(o)));
    if (exact >= 0) return exact;
    const w = vn[0];
    if (w === 'yes' || w === 'no') {
      const hits = options.map((o, i) => (tokens(o)[0] === w ? i : -1)).filter(i => i >= 0);
      return hits.length === 1 ? hits[0] : -1;
    }
    const hits = [];
    options.forEach((o, i) => {
      const ot = tokens(o);
      if (vs.some(v => { const t = tokens(v); return t.length && t.length <= ot.length && t.every((x, j) => ot[j] === x); })) hits.push({ i, n: ot.length });
    });
    if (!hits.length) return -1;
    if (hits.length === 1) return hits[0].i;
    hits.sort((a, b) => a.n - b.n);
    return hits[0].n < hits[1].n ? hits[0].i : -1;
  }
  P.pickOption = pickOption;

  // ── finding the field again ──────────────────────────────────────────────
  function members(id) {
    const els = deepAll(document, '[data-jaf-id]').filter(e => e.getAttribute('data-jaf-id') === id);
    if (els.length) return els.sort((a, b) => Number(a.getAttribute('data-jaf-opt')) - Number(b.getAttribute('data-jaf-opt')));
    P.collect();          // re-stamp (the page re-rendered)
    return deepAll(document, '[data-jaf-id]').filter(e => e.getAttribute('data-jaf-id') === id);
  }
  function kindFor(id, els) {
    const tail = id.slice(id.lastIndexOf('|') + 1);
    if (tail === 'yesno') return 'yesno';
    if (tail === 'datesegs') return 'datesegs';
    if (tail.startsWith('radio:')) return 'radio';
    if (tail.startsWith('multi:')) return 'multi';
    return kindOf(els[0]);
  }

  // ── events ───────────────────────────────────────────────────────────────
  function nativeSet(el, value) {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
  }
  const fire = (el, type, Ctor = Event, init = {}) => el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, composed: true, ...init }));
  function pointerClick(el) {
    const r = el.getBoundingClientRect();
    const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, view: G };
    const PE = G.PointerEvent || MouseEvent;
    const pe = { pointerId: 1, isPrimary: true, pointerType: 'mouse' };
    fire(el, 'pointerover', PE, { ...at, ...pe });
    fire(el, 'pointerenter', PE, { ...at, ...pe, bubbles: false });
    fire(el, 'mouseover', MouseEvent, at);
    fire(el, 'pointerdown', PE, { ...at, ...pe, buttons: 1 });
    fire(el, 'mousedown', MouseEvent, { ...at, buttons: 1 });
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    fire(el, 'pointerup', PE, { ...at, ...pe, buttons: 0 });
    fire(el, 'mouseup', MouseEvent, { ...at, buttons: 0 });
    el.click();
  }
  const key = (el, k) => { fire(el, 'keydown', KeyboardEvent, { key: k, code: k }); fire(el, 'keyup', KeyboardEvent, { key: k, code: k }); };
  // el.blur() fires nothing while the page itself lacks focus (the side panel
  // has it during a Fill), so Angular never marks a field touched and blur
  // validators (appcast's email check) never run. Then the events are sent here.
  function leave(el) {
    if (!el || !el.blur) return;
    const synth = !document.hasFocus();
    el.blur();
    if (synth) { fire(el, 'blur', FocusEvent, { bubbles: false, cancelable: false }); fire(el, 'focusout', FocusEvent, { cancelable: false }); }
  }

  function typeInto(el, value) {
    el.focus({ preventScroll: true });
    nativeSet(el, '');
    fire(el, 'input', InputEvent, { inputType: 'deleteContentBackward' });
    nativeSet(el, value);
    fire(el, 'input', InputEvent, { inputType: 'insertText', data: value });
  }

  function dateFor(el, value) {
    const s = String(value).trim();
    let y, m, d;
    let x = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (x) [y, m, d] = [x[1], x[2], x[3]];
    else if ((x = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) [m, d, y] = [x[1], x[2], x[3]];
    else return s;
    const pad = (n) => String(n).padStart(2, '0');
    if (el.type === 'date') return `${y}-${pad(m)}-${pad(d)}`;
    const ph = (el.getAttribute('placeholder') || '').toUpperCase();
    if (/DD[/.-]MM/.test(ph)) return `${pad(d)}/${pad(m)}/${y}`;
    if (/YYYY-MM-DD/.test(ph)) return `${y}-${pad(m)}-${pad(d)}`;
    return `${pad(m)}/${pad(d)}/${y}`;
  }

  // ── combobox lists ───────────────────────────────────────────────────────
  // The list this control opened: its aria-controls/aria-owns listbox, else
  // options that were not on screen before it was opened (never another
  // widget's list that happens to be visible).
  const ANY_OPTION = '[role=option],[class*="select__option"],[data-automation-id="promptOption"]';
  const visibleOptions = () => deepAll(document, ANY_OPTION).filter(shown);
  function listOptions(el, already) {
    const ids = [el.getAttribute('aria-controls'), el.getAttribute('aria-owns')].filter(Boolean).join(' ').split(/\s+/).filter(Boolean);
    let opts = [];
    for (const lid of ids) { const lb = el.getRootNode().getElementById ? el.getRootNode().getElementById(lid) : document.getElementById(lid); if (lb) opts.push(...lb.querySelectorAll('[role=option]')); }
    if (!opts.length) opts = visibleOptions().filter(o => !(already && already.has(o)));
    return opts.filter(shown).filter(o => o.getAttribute('aria-disabled') !== 'true');
  }
  async function waitOptions(el, already, ms = 1800) {
    const t0 = Date.now();
    let last = [];
    while (Date.now() - t0 < ms) {
      last = listOptions(el, already);
      if (last.length && !last.every(o => /loading|searching/i.test(clean(o.textContent)))) return last;
      await sleep(120);
    }
    return last;
  }
  function comboValue(el) {
    if (el.tagName !== 'INPUT') { const t = clean(el.textContent); return /^(select|choose|select one)\b/i.test(t) ? '' : t; }
    if (el.value) return String(el.value);
    let box = el;
    for (let i = 0; i < 5 && box.parentElement; i++) {
      box = box.parentElement;
      const sv = box.querySelector('[class*="singleValue"],[class*="single-value"],[class*="multi-value__label"],[data-automation-id="selectedItem"]');
      if (sv) return clean(sv.textContent);
    }
    return '';
  }

  // ── referral source ("How did you hear about us?") ─────────────────────
  // A list of "Name not checked" options: LinkedIn itself, else the category
  // that holds it, else the company's own site. Choices that lead to a
  // person-specific follow-up are never taken.
  const SRC_STATE = /\s+(not checked|checked)\s*$/i;
  const SRC_CATEGORY = /job board|job site|career website|social|online|internet|website/i;
  const SRC_COMPANY = /company career site|corporate website|career page|company website/i;
  const SRC_PERSONAL = /personal|feed|referr|know someone|friend|employee|recruiter|agency|event|fair|^ads?$|advert/i;
  // Categories are tried in this order; the first pattern a name matches ranks it.
  const SRC_ORDER = [/job site/i, /job board/i, /career website/i, /online/i, /internet/i, /social media|social/i, /website/i];
  const srcRank = (t) => { const i = SRC_ORDER.findIndex(re => re.test(t)); return i < 0 ? SRC_ORDER.length : i; };
  const BACK_LABEL = /^(back|go back|previous|<|‹|←|‹ back|< back)$/i;
  // The back arrow Workday shows inside a sub-list, next to the options.
  function promptBack(optionEl) {
    let box = optionEl;
    for (let i = 0; i < 6 && box.parentElement; i++) {
      box = box.parentElement;
      const b = [...box.querySelectorAll('button,[role=button]')].find(x => shown(x)
        && (BACK_LABEL.test(clean(x.getAttribute('aria-label') || x.textContent)) || /back/i.test(x.getAttribute('data-automation-id') || '')));
      if (b) return b;
    }
    return null;
  }
  async function pickSource(el, variants, before, preopened) {
    const already = preopened && preSet ? preSet : new Set(visibleOptions());
    let pre = !!preopened;
    const choices = () => listOptions(el, already).map(o => ({ o, t: clean(o.textContent).replace(SRC_STATE, '') })).filter(c => c.t && !/press delete/i.test(c.t));
    const open = async () => { if (!pre) pointerClick(el); pre = false; await sleep(150); await waitOptions(el, already, 1200); return choices(); };
    const safe = (c) => !SRC_PERSONAL.test(c.t);
    const best = (list) => {
      const vn = variants.map(norm);
      const exact = list.find(c => vn.includes(norm(c.t)));
      if (exact) return exact;
      const ok = list.filter(safe);
      const i = pickOption(ok.map(c => c.t), variants);   // a prefix such as "LinkedIn corporate page"
      return i >= 0 ? ok[i] : null;
    };
    const sig = (l) => l.map(c => c.t).join('|');
    let list = await open();
    if (!list.length) return null;            // a list that appears only when typed into: the usual path
    const top = list;
    let hit = best(list);
    // Every plausible category in turn: open it, look for LinkedIn, then go back (the prompt's
    // back arrow, else close and reopen the list) before the next one.
    const cats = top.filter(c => safe(c) && SRC_CATEGORY.test(c.t)).sort((a, b) => srcRank(a.t) - srcRank(b.t));
    // `list` is the top level whenever a category is picked: re-found by name, since a reopened list is new elements.
    const toTop = async () => {
      if (sig(list) === sig(top)) return;
      key(el, 'Escape'); await sleep(120); list = await open();
    };
    for (const cat of cats) {
      if (hit) break;
      const here = list.find(c => c.t === cat.t);
      if (!here) continue;
      const was = sig(list);
      pointerClick(here.o);
      for (let i = 0; i < 10; i++) {          // the list is replaced by the category's own
        await sleep(120);
        list = choices();
        if (list.length && sig(list) !== was) break;
      }
      hit = best(list);
      if (hit) break;
      const back = list.length && sig(list) !== was ? promptBack(list[0].o) : null;
      if (back) { pointerClick(back); await sleep(250); await waitOptions(el, already, 800); list = choices(); }
      await toTop();
    }
    if (!hit) {
      await toTop();
      hit = list.find(c => safe(c) && SRC_COMPANY.test(c.t)) || null;
    }
    if (!hit) {
      key(el, 'Escape'); leave(el);
      return { ok: false, before, note: `no "${variants[0].slice(0, 40)}" or company career site choice: left for you` };
    }
    pointerClick(hit.o);
    await sleep(250);
    key(el, 'Escape');
    await sleep(150);
    const after = comboValue(el);
    return { ok: !!after && norm(after).includes(norm(hit.t)), before, value: after, note: after ? undefined : 'the choice did not show' };
  }

  // MM / DD / YYYY boxes: typed in; a picker's Today button when the page
  // refuses typed digits and the date wanted is today.
  async function applyDateSegs(id, els, value, before) {
    const x = String(value).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/) || String(value).match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (!x) return { ok: false, before, note: 'not a date' };
    const iso = x[1].length === 4;
    const [y, m, d] = iso ? [x[1], x[2], x[3]] : [x[3], x[1], x[2]];
    const pad = (n) => String(n).padStart(2, '0');
    const want = `${pad(m)}/${pad(d)}/${y}`;
    const seg = (re) => els.find(s => re.test(clean(s.getAttribute('aria-label') || s.getAttribute('placeholder'))));
    for (const [re, v] of [[/^(month|mm)$/i, pad(m)], [/^(day|dd)$/i, pad(d)], [/^(year|yyyy)$/i, y]]) {
      const s = seg(re);
      if (!s) continue;
      typeInto(s, v); fire(s, 'change'); leave(s);
    }
    await sleep(80);
    let after = read(id);
    const now = new Date();
    if (!same(after, want) && want === `${pad(now.getMonth() + 1)}/${pad(now.getDate())}/${now.getFullYear()}`) {
      let box = els[0].parentElement, cal = null;
      for (let i = 0; i < 4 && box && !cal; i++, box = box.parentElement) cal = [...box.querySelectorAll('button,[role=button]')].find(b => /calendar/i.test(b.getAttribute('aria-label') || b.textContent));
      if (cal) {
        pointerClick(cal);
        await sleep(300);
        const td = deepAll(document, 'button,[role=button]').find(b => shown(b) && /\btoday\b/i.test(clean(b.getAttribute('aria-label') || b.textContent)));
        if (td) { pointerClick(td); await sleep(200); }
      }
      after = read(id);
    }
    return { ok: same(after, want), before, value: after };
  }

  function read(id) {
    const els = members(id);
    if (!els.length) return undefined;
    const kind = kindFor(id, els);
    if (kind === 'combobox') return comboValue(els[0]);
    if (kind === 'datesegs') return segValue(els);
    if (kind === 'yesno') {
      let box = els[0].parentElement, cb = null;
      for (let i = 0; i < 4 && box && !cb; i++) { cb = box.querySelector('input[type=checkbox]'); box = box.parentElement; }
      return readValue('yesno', cb, els);
    }
    return readValue(kind, els[0], els);
  }

  const same = (a, b) => {
    if (Array.isArray(b)) return [].concat(a || []).map(norm).sort().join('|') === b.map(norm).sort().join('|');
    if (typeof b === 'boolean') return a === b;
    const da = String(a).replace(/\D/g, ''), db = String(b).replace(/\D/g, '');
    if (db.length >= 7 && da === db) return true;
    return norm(a) === norm(b);
  };

  async function apply(id, value, opts = {}) {
    const els = members(id);
    if (!els.length) return { ok: false, note: 'field no longer on the page' };
    const kind = kindFor(id, els);
    const el = els[0];
    const before = read(id);
    const variants = (opts.variants && opts.variants.length ? opts.variants : [value]).map(String);
    el.scrollIntoView({ block: 'center', inline: 'nearest' });

    if (kind === 'datesegs') return applyDateSegs(id, els, value, before);

    if (kind === 'radio' || kind === 'multi' || kind === 'yesno') {
      const labels = kind === 'yesno' ? els.map(b => clean(b.textContent)) : els.map(optionLabel);
      const want = kind === 'multi' ? [].concat(value) : [value];
      const targets = want.map(w => pickOption(labels, [String(w)])).filter(i => i >= 0);
      if (targets.length !== want.length) return { ok: false, before, note: 'no option matches' };
      for (let i = 0; i < els.length; i++) {
        const m = els[i];
        const on = kind === 'yesno' ? false : !!(m.checked || m.getAttribute('aria-checked') === 'true');
        const should = targets.includes(i);
        if (kind === 'yesno') { if (should) pointerClick(m); continue; }
        if (on !== should && (should || kind === 'multi')) {
          m.click();
          await sleep(60);
          const now = !!(m.checked || m.getAttribute('aria-checked') === 'true');
          if (now !== should) {            // a styled control: its label takes the click
            const lab = (m.id && document.querySelector(`label[for="${CSS.escape(m.id)}"]`)) || m.closest('label');
            if (lab) { lab.click(); await sleep(60); }
          }
        }
      }
      await sleep(80);
      const after = read(id);
      const expected = kind === 'multi' ? targets.map(i => labels[i]) : labels[targets[0]];
      return { ok: kind === 'yesno' ? true : same(after, expected), before, value: after, unconfirmed: kind === 'yesno' && !same(after, expected) };
    }

    if (kind === 'checkbox') {
      const want = value === true || /^(true|yes|1|on)$/i.test(String(value));
      if (!!el.checked !== want && el.getAttribute('aria-checked') !== String(want)) {
        el.click();
        await sleep(60);
        if (!!el.checked !== want) { const lab = el.closest('label'); if (lab) { lab.click(); await sleep(60); } }
      }
      const after = read(id);
      return { ok: after === want, before, value: after };
    }

    if (kind === 'select') {
      const texts = [...el.options].map(o => clean(o.text));
      const i = pickOption(texts, variants);
      if (i < 0) return { ok: false, before, note: 'no option matches' };
      el.focus({ preventScroll: true });
      nativeSet(el, el.options[i].value);
      fire(el, 'input'); fire(el, 'change');
      leave(el);
      const after = read(id);
      return { ok: same(after, texts[i]), before, value: after };
    }

    if (kind === 'combobox') {
      if (opts.fact === 'referralSource') { const r = await pickSource(el, variants, before, opts.preopened); if (r) return r; }
      const isInput = el.tagName === 'INPUT';
      const already = opts.preopened && preSet ? preSet : new Set(visibleOptions());
      if (!opts.preopened) { pointerClick(el); await sleep(150); }
      if (isInput) { typeInto(el, String(value)); key(el, 'ArrowDown'); }
      let listed = await waitOptions(el, already, opts.preopened ? 600 : 1500);
      // A button that ignored the synthetic click: keyboard, as a person would.
      if (!listed.length && !isInput && !opts.preopened) {
        el.focus({ preventScroll: true });
        for (const k of ['Enter', ' ', 'ArrowDown']) {
          key(el, k);
          listed = await waitOptions(el, already, 500);
          if (listed.length) break;
        }
      }
      if (!listed.length) {
        if (!isInput) { key(el, 'Escape'); return { ok: false, before, note: 'the list did not open' }; }
        fire(el, 'change'); leave(el);
        await sleep(150);
        const kept = read(id);
        // A dropdown that only takes its own choices drops typed text on blur.
        if (!kept) return { ok: false, before, note: `the dropdown has no choice matching "${String(value).slice(0, 40)}"` };
        return { ok: true, before, value: kept, unconfirmed: true, note: 'typed; no list appeared to confirm it' };
      }
      const texts = listed.map(o => clean(o.textContent));
      const i = pickOption(texts, variants);
      if (i < 0) {
        if (isInput) { typeInto(el, ''); }
        key(el, 'Escape'); leave(el);
        return { ok: false, before, note: `no option matches "${String(value).slice(0, 40)}"` };
      }
      pointerClick(listed[i]);
      await sleep(200);
      const after = read(id);
      // Some dropdowns show a short form of the choice ("+1" for "United States +1").
      return { ok: !!after && (same(after, texts[i]) || same(after, value) || norm(after).includes(norm(texts[i]).slice(0, 12)) || norm(texts[i]).includes(norm(after))), before, value: after };
    }

    if (kind === 'richtext') {
      el.focus();
      const sel = G.getSelection(); const range = document.createRange();
      range.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(range);
      const okExec = document.execCommand && document.execCommand('insertText', false, String(value));
      if (!okExec || !clean(el.textContent)) { el.textContent = String(value); fire(el, 'input', InputEvent, { inputType: 'insertText', data: String(value) }); }
      leave(el);
      const after = read(id);
      return { ok: same(after, value), before, value: after };
    }

    if (kind === 'file') return { ok: false, before, note: 'file inputs are set by the upload step' };

    // text, email, tel, url, number, date, textarea
    const v = kind === 'date' || /date/i.test(el.getAttribute('placeholder') || '') ? dateFor(el, value) : String(value);
    typeInto(el, v);
    fire(el, 'change');
    fire(el, 'keyup', KeyboardEvent, { key: 'Unidentified' });
    leave(el);
    await sleep(30);
    const after = read(id);
    return { ok: same(after, v) || same(after, value), before, value: after, note: same(after, v) ? undefined : 'the page changed the value after it was typed' };
  }

  async function restore(id, before) {
    const els = members(id);
    if (!els.length) return { ok: false };
    const kind = kindFor(id, els);
    if (kind === 'radio' && !before) {
      els.forEach(m => { if (m.checked) { m.checked = false; fire(m, 'input'); fire(m, 'change'); } });
      return { ok: true };
    }
    if ((kind === 'text' || kind === 'textarea' || kind === 'email' || kind === 'tel' || kind === 'url' || kind === 'number' || kind === 'date' || kind === 'combobox') && !before) {
      if (els[0].tagName === 'INPUT' || els[0].tagName === 'TEXTAREA') { typeInto(els[0], ''); fire(els[0], 'change'); leave(els[0]); }
      return { ok: true };
    }
    if (kind === 'select' && !before) { nativeSet(els[0], ''); fire(els[0], 'change'); return { ok: true }; }
    return apply(id, before, {});
  }

  function rectOf(el) {
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }
  function locate(id, option) {
    const els = members(id);
    if (!els.length) return null;
    if (option == null) return rectOf(els[0]);
    const labels = els.map(m => (m.tagName === 'BUTTON' ? clean(m.textContent) : optionLabel(m)));
    const i = pickOption(labels, [String(option)]);
    return i < 0 ? null : rectOf(els[i]);
  }
  // ── trusted-click support ────────────────────────────────────────────────
  // Workday's dropdown buttons ignore script-made clicks. A host with real
  // input (JobBrowser) asks trustedPlan for the button's rect, clicks it for
  // real, then asks openChoice for the rect of the wanted option and clicks
  // that too. All three are plain reads; nothing here clicks.
  let preSet = null;
  function trustedPlan(id) {
    const el = members(id)[0];
    if (!el || (el.tagName !== 'BUTTON' && el.tagName !== 'INPUT') || kindOf(el) !== 'combobox') return null;
    preSet = new Set(visibleOptions());
    return { rect: rectOf(el), before: read(id), input: el.tagName === 'INPUT' };
  }
  async function openChoice(id, variants, wait) {
    const el = members(id)[0];
    if (!el) return { state: 'none' };
    const listed = await waitOptions(el, preSet, wait || 1500);
    if (!listed.length) return { state: 'none' };
    const texts = listed.map(o => clean(o.textContent));
    const i = pickOption(texts, (variants || []).map(String));
    if (i < 0) return { state: 'nomatch', texts };
    return { state: 'found', text: texts[i], rect: rectOf(listed[i]) };
  }
  async function closeList(id) {
    const el = members(id)[0];
    if (el) { key(el, 'Escape'); leave(el); }
    await sleep(80);
    return true;
  }

  // Segmented date (Workday MM / DD / YYYY): the Calendar button's rect, and a
  // segment to focus for typing. Reads only; the host clicks and types.
  const segOf = (els, re) => els.find(x => re.test(clean(x.getAttribute('aria-label') || x.getAttribute('placeholder'))));
  function datePlan(id) {
    const els = members(id);
    if (!els.length || kindFor(id, els) !== 'datesegs') return null;
    let box = els[0].parentElement, cal = null;
    for (let i = 0; i < 4 && box && !cal; i++, box = box.parentElement) cal = [...box.querySelectorAll('button,[role=button]')].find(b => /calendar/i.test(b.getAttribute('aria-label') || b.textContent));
    return { before: read(id), calendar: cal ? rectOf(cal) : null, month: rectOf(segOf(els, /^(month|mm)$/i) || els[0]) };
  }
  async function todayChoice(wait) {
    const t0 = Date.now();
    while (Date.now() - t0 < (wait || 1500)) {
      const td = deepAll(document, 'button,[role=button]').find(b => shown(b) && /\btoday\b/i.test(clean(b.getAttribute('aria-label') || b.textContent)));
      if (td) return rectOf(td);
      await sleep(120);
    }
    return null;
  }
  function focusSegment(id, which) {
    const s = segOf(members(id), which === 'month' ? /^(month|mm)$/i : which === 'day' ? /^(day|dd)$/i : /^(year|yyyy)$/i);
    if (!s) return false;
    s.focus(); if (s.select) s.select();
    return true;
  }

  function focusForTyping(id) {
    const el = members(id)[0];
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.focus();
    if (el.select) el.select();
    return true;
  }
  function commit(id) {
    const el = members(id)[0];
    if (!el) return false;
    fire(el, 'change'); leave(el);
    return true;
  }
  function options(id) {
    const el = members(id)[0];
    if (!el) return [];
    return listOptions(el, null).map(o => ({ text: clean(o.textContent), rect: rectOf(o) }));
  }
  // Open a dropdown, read its choices, close it again. Nothing is chosen.
  // Greenhouse/react-select lists exist only while open, so this is how the
  // AI gets the real options to pick from.
  async function peekOptions(id) {
    const el = members(id)[0];
    if (!el || kindOf(el) !== 'combobox') return [];
    const already = new Set(visibleOptions());
    el.scrollIntoView({ block: 'center' });
    pointerClick(el);
    if (el.tagName === 'INPUT') key(el, 'ArrowDown');
    const opts = await waitOptions(el, already, 1200);
    const texts = [...new Set(opts.map(o => clean(o.textContent).replace(SRC_STATE, '')).filter(t => t && !/^(no options|loading|type to search)|press delete/i.test(t)))].slice(0, 300);
    key(el, 'Escape');
    leave(el);
    await sleep(80);
    return texts;
  }

  // Agreements some sites lock until the text above them is scrolled to the
  // end (Tesla's self-identification disclosure): scroll those boxes, as a
  // reader would, so the checkbox unlocks. Returns how many were scrolled.
  const AGREE_LABEL = /acknowledg|i have read|read and understood|i agree|agree to|i certify|i accept|consent/i;
  async function unlockAgreements() {
    const locked = deepAll(document, 'input[type=checkbox]:disabled,[role=checkbox][aria-disabled="true"]')
      .filter(cb => AGREE_LABEL.test(optionLabel(cb) || ''));
    let n = 0;
    for (const cb of locked) {
      const scope = cb.closest('fieldset,section,form,[role=group]') || document.body;
      const boxes = [...scope.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(e).overflowY));
      for (const b of boxes) {
        for (let y = b.scrollTop; y < b.scrollHeight; y += Math.max(200, b.clientHeight)) {
          b.scrollTop = y;
          b.dispatchEvent(new Event('scroll'));
          await sleep(40);
        }
        b.scrollTop = b.scrollHeight;
        b.dispatchEvent(new Event('scroll'));
        n++;
      }
    }
    if (n) await sleep(300);
    return n;
  }

  function clickButton(btnId) {
    const b = deepAll(document, '[data-jaf-btn]').find(x => x.getAttribute('data-jaf-btn') === btnId);
    if (!b) return false;
    pointerClick(b);
    return true;
  }
  function buttonRect(btnId) {
    const b = deepAll(document, '[data-jaf-btn]').find(x => x.getAttribute('data-jaf-btn') === btnId);
    return b ? rectOf(b) : null;
  }

  Object.assign(P, { datePlan, todayChoice, focusSegment, trustedPlan, openChoice, closeList, apply, read, restore, locate, focusForTyping, commit, options, peekOptions, unlockAgreements, clickButton, buttonRect });
})();
