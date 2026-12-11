// fill.js — one Fill of the page in front of the candidate.
//
//   const report = await JafFill.run(host, profile, options)
//
// host (the extension's side panel or JobBrowser's main process) does the
// page work; this file decides what to do:
//   host.collect()                 → [{ frame, url, fields }]  every frame
//   host.apply(field, value, hint) → { ok, value, note }       one field
//   host.read(field)               → current value
//   host.ai(system, user)          → reply text   (optional; no AI without it)
//   host.peek(field)               → a dropdown's choices, read by opening it (optional)
//   host.unlock()                  → scroll disclosures that lock agreements (optional; Agree & sign)
//   host.page(field, method, ...args) → JafPage[method](id, ...args) in the field's frame   } both optional: a host with
//   host.trustedClick(field, rect) → true when a real mouse click was made at rect          } real input (JobBrowser) opens
//                                    Workday-style dropdown buttons, which ignore script clicks
//   host.trustedType(field, text) → true when the text was typed key by key as real input (typeahead lists)
//   host.log(event)                               (optional)
//   host.control()                 → 'run' | 'pause' | 'stop' (optional)
//
// Steps: collect → plan (adapters, rules) → AI for leftovers → apply one
// field at a time, paced → collect again (answers can reveal new fields) →
// read every filled field back at the end (pages that reset values).
// Fields that already hold a value are left alone.
//
// report: { filled, needsYou, failed, rounds, aiError, undo }
//   filled[i].written: an answer the AI wrote (an essay): read it before submitting.
//   filled[i].agreed: an acknowledgement ticked or a signature typed (opts.autoAgree).
//   undo: [{ field, before }] to put the page back as it was.
// Values of sensitive fields never appear in log events or the report.
//
// When a page refuses Next and says why, the same engine repairs it:
//   JafFill.repair(host, profile, opts)   read the page's errors (host.errors()),
//       map each to a field, and re-fill only those: required-empty from the
//       profile, then the AI (the error text goes with the field as context);
//       invalid-format values corrected (LinkedIn URL, phone, date, number).
//       Passwords, SSNs, bank details, signatures and CAPTCHAs are never touched.
//   JafFill.advance(host, profile, opts)  repair, then opts.clickNext(), at most
//       opts.maxRounds (2) times; reports what is still failing, verbatim.
//   host.errors() → { lines: [text] }     the page's visible error messages

(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JafCore = Object.assign(root.JafCore || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const node = typeof module === 'object' && module.exports;
  const { JafMatch } = node ? require('./match') : root.JafCore;
  const { JafFacts } = node ? require('./facts') : root.JafCore;
  const { JafPlan } = node ? require('./plan') : root.JafCore;
  const { JafAI } = node ? require('./ai') : root.JafCore;
  const { JafRules } = node ? require('./rules') : root.JafCore;
  // Facts answered by typing into a search box rather than picking from a list.
  const TYPE_TO_SEARCH = new Set(['location', 'city', 'school', 'degree', 'major', 'country', 'state']);

  const PACE_MS = 300;          // the candidate's rule: actions at least 300 ms apart
  const MAX_ROUNDS = 4;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const isEmpty = (v) => v == null || v === '' || v === false || (Array.isArray(v) && !v.length);


  // Dropdown buttons that ignore script-made clicks (Workday's Select One):
  // open the list and click the choice with real input, when the host has it.
  // null means "not applicable or did not work": the caller uses host.apply.
  async function trustedCombo(host, field, value, hint) {
    if (!host.trustedClick || !host.page || field.kind !== 'combobox') return null;
    const variants = (hint && hint.variants && hint.variants.length ? hint.variants : [value]).map(String);
    try {
      const plan = await host.page(field, 'trustedPlan');
      if (!plan || !plan.rect || plan.rect.width < 1) return null;
      await sleep(120);
      if (!(await host.trustedClick(field, plan.rect))) return null;
      await sleep(250);
      if (hint && hint.fact === 'referralSource') return await host.apply(field, value, { ...hint, preopened: true });
      let wait = 1500;
      if (plan.input) {
        // A typeahead: the list answers only to real keystrokes. Type the city
        // part ("Fremont" of "Fremont, CA"); the option with the state is chosen.
        if (!host.trustedType) return null;
        await host.page(field, 'focusForTyping');      // focus, selection = old text
        const term = String(value).split(',')[0].trim() || String(value);
        if (!(await host.trustedType(field, term))) return null;
        wait = 3000;
      }
      const ch = await host.page(field, 'openChoice', variants, wait);
      if (!ch || ch.state === 'none') return null;
      if (ch.state === 'nomatch') {
        await host.page(field, 'closeList');
        if (plan.input) return null;       // the usual path clears the typed text and reports
        return { ok: false, before: plan.before, note: `no option matches "${String(value).slice(0, 40)}"` };
      }
      if (!(await host.trustedClick(field, ch.rect))) return null;
      await sleep(250);
      const after = await host.page(field, 'read');
      const n = (x) => JafMatch.norm(x);
      if (after && (n(after).includes(n(ch.text)) || n(ch.text).includes(n(after)))) return { ok: true, before: plan.before, value: after, trusted: true };
      return null;
    } catch (_) { return null; }
  }

  // Workday's segmented date ignores script input. With real input: today's date by
  // Calendar then Today (the CC-305 "Self Identify" date); any other date by typing
  // MM, DD, YYYY into the focused segments (Workday moves on by itself). null means
  // "not applicable or did not work": the caller uses host.apply.
  async function trustedDate(host, field, value) {
    if (!host.trustedClick || !host.page || field.kind !== 'date' || !/\|datesegs$/.test(String(field.id))) return null;
    const x = String(value).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/) || String(value).trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (!x) return null;
    const iso = x[1].length === 4, p2 = (n) => String(n).padStart(2, '0');
    const [y, m, d] = iso ? [x[1], x[2], x[3]] : [x[3], x[1], x[2]];
    const want = `${p2(m)}/${p2(d)}/${y}`, now = new Date();
    const isToday = want === `${p2(now.getMonth() + 1)}/${p2(now.getDate())}/${now.getFullYear()}`;
    const done = async (before) => {
      const after = await host.page(field, 'read');
      return after && String(after).replace(/\D/g, '') === want.replace(/\D/g, '') ? { ok: true, before, value: after, trusted: true } : null;
    };
    try {
      const plan = await host.page(field, 'datePlan');
      if (!plan) return null;
      if (isToday && plan.calendar && plan.calendar.width >= 1 && await host.trustedClick(field, plan.calendar)) {
        await sleep(250);
        const td = await host.page(field, 'todayChoice', 1500);
        if (td && await host.trustedClick(field, td)) { await sleep(250); const r = await done(plan.before); if (r) return r; }
      }
      if (!host.trustedType || !plan.month || plan.month.width < 1) return null;
      await host.page(field, 'focusSegment', 'month');
      await sleep(80);
      for (const part of [p2(m), p2(d), y]) {
        if (!(await host.trustedType(field, part))) return null;
        await sleep(120);
      }
      await host.page(field, 'commit');
      await sleep(250);
      return await done(plan.before);
    } catch (_) { return null; }
  }

  function brief(field) { return { id: field.id, label: field.label || '(no label)', kind: field.kind, required: !!field.required }; }

  async function waitForTurn(host) {
    for (;;) {
      const c = host.control ? await host.control() : 'run';
      if (c !== 'pause') return c;
      await sleep(250);
    }
  }

  async function run(host, profile, opts = {}) {
    const facts = JafFacts.buildFacts(profile);
    const pace = opts.paceMs == null ? PACE_MS : Math.max(PACE_MS, opts.paceMs);
    const log = (e) => { try { host.log && host.log(e); } catch (_) {} };
    const filled = new Map(), needs = new Map(), failed = new Map(), undo = [];
    const seen = new Set(), fieldOf = new Map();
    const only = opts.only ? new Set(opts.only) : null;
    const retry = opts.retry || {};       // field id → the error the page showed for it
    let aiError = null, rounds, stopped = false;

    for (rounds = 1; rounds <= MAX_ROUNDS && !stopped; rounds++) {
      // Agree & sign: agreements locked behind a disclosure to scroll through.
      if (opts.autoAgree && host.unlock) { try { await host.unlock(); } catch (_) {} }
      const frames = await host.collect();
      const all = [];
      for (const fr of frames) for (const f of fr.fields || []) all.push({ ...f, frame: fr.frame, url: fr.url });
      const fresh = all.filter(f => !seen.has(f.id) && (!only || only.has(f.id)));
      fresh.forEach(f => seen.add(f.id));
      fresh.forEach(f => { if (retry[f.id]) f.pageError = retry[f.id]; });
      const todo = fresh.filter(f => isEmpty(f.value) || retry[f.id]);
      log({ type: 'collect', round: rounds, frames: frames.length, fields: all.length, fresh: todo.length });
      if (!todo.length) break;

      const url = opts.url || (frames[0] && frames[0].url) || '';
      // Dropdowns with a fixed list show it only when opened: read the
      // choices first, so answers are matched to the real options. Search
      // boxes (location, school …) list nothing until typed into: skipped.
      if (host.peek) {
        for (const f of todo) {
          if (f.kind !== 'combobox' || (f.options && f.options.length)) continue;
          const fact = JafRules.adapterFact(f, url) || ((JafRules.ruleFact(f) || {}).fact);
          if (TYPE_TO_SEARCH.has(fact)) continue;
          if ((await waitForTurn(host)) === 'stop') break;
          try { const o = await host.peek(f); if (o && o.length) f.options = o; } catch (_) {}
          await sleep(pace);
        }
      }
      // A field the page marked invalid keeps the person's own value, corrected.
      const fixes = [];
      for (const f of todo) {
        if (!retry[f.id] || isEmpty(f.value) || typeof f.value !== 'string') continue;
        const v = JafMatch.fixFormat(f, f.value, retry[f.id]);
        if (v !== f.value) fixes.push({ field: f, value: v, source: 'format fixed', confidence: 1, fixed: true });
      }
      const p = JafPlan.plan(todo.filter(f => !fixes.some(x => x.field.id === f.id)), facts, { url, autoAgree: !!opts.autoAgree });
      p.needs.forEach(n => needs.set(n.field.id, { ...brief(n.field), reason: n.reason }));
      let fills = p.fills;

      if (p.forAI.length && host.ai && !opts.noAI) {
        // Dropdowns whose choices only appear when opened: read them first,
        // so the AI picks one of the real options (else nothing matches).
        if (host.peek) {
          for (const f of p.forAI) {
            if (f.kind !== 'combobox' || (f.options && f.options.length)) continue;
            if ((await waitForTurn(host)) === 'stop') break;
            try { const o = await host.peek(f); if (o && o.length) f.options = o; } catch (_) {}
            await sleep(pace);
          }
        }
        const prompt = JafAI.buildPrompt(p.forAI, facts, opts);
        log({ type: 'ai', fields: p.forAI.length });
        try {
          const text = await host.ai(prompt.system, prompt.user);
          const r = JafAI.parseAnswers(text, prompt, { ssn: facts.ssn });
          r.needs.filter(n => !n.quiet).forEach(n => needs.set(n.field.id, { ...brief(n.field), reason: n.reason }));
          // A link the profile already put in another field is not an
          // answer to "Other website": the AI only repeated it.
          const used = new Set([...fills, ...filled.values()].map(f => JafMatch.norm(f.value)).filter(v => v.length > 8));
          for (const f of r.fills) {
            const isLink = typeof f.value === 'string' && /^(https?:\/\/|www\.)|\.(com|io|dev|org|net)\b/i.test(f.value);
            if (isLink && used.has(JafMatch.norm(f.value))) { needs.set(f.field.id, { ...brief(f.field), reason: 'same link as another field; left empty' }); continue; }
            fills.push(f);
          }
        } catch (e) {
          aiError = String((e && e.message) || e).slice(0, 200);
          p.forAI.forEach(f => needs.set(f.id, { ...brief(f), reason: 'AI unavailable' }));
          log({ type: 'ai-error', message: aiError });
        }
      } else {
        p.forAI.forEach(f => needs.set(f.id, { ...brief(f), reason: host.ai && !opts.noAI ? 'not answered' : 'needs the AI step' }));
      }

      for (const fill of fills) {
        const err = retry[fill.field.id];
        if (err && !fill.fixed && !fill.sensitive && typeof fill.value === 'string') {
          const v = JafMatch.fixFormat(fill.field, fill.value, err);
          if (v !== fill.value) { fill.value = v; fill.fixed = true; }
        }
      }
      fills = [...fixes, ...fills];

      for (const fill of fills) {
        const c = await waitForTurn(host);
        if (c === 'stop') { stopped = true; break; }
        const { field, value } = fill;
        const hint = { variants: typeof value === 'string' ? JafMatch.variants(value) : null, fact: fill.fact };
        let res;
        try { res = (await trustedCombo(host, field, value, hint)) || (await trustedDate(host, field, value)) || await host.apply(field, value, hint); } catch (e) { res = { ok: false, note: String((e && e.message) || e).slice(0, 120) }; }
        const shown = fill.sensitive ? '(private)' : value;
        if (res && res.ok) {
          undo.push({ field, before: res.before === undefined ? '' : res.before });
          fieldOf.set(field.id, field);
          filled.set(field.id, { ...brief(field), value: shown, source: fill.source, confidence: fill.confidence, unconfirmed: !!res.unconfirmed, written: !!fill.written, agreed: !!fill.agreed, fixed: !!fill.fixed });
          needs.delete(field.id);
          log({ type: 'filled', field: field.label, value: shown, source: fill.source, unconfirmed: !!res.unconfirmed, written: !!fill.written, agreed: !!fill.agreed, fixed: !!fill.fixed });
        } else {
          failed.set(field.id, { ...brief(field), reason: (res && res.note) || 'could not set the value' });
          log({ type: 'failed', field: field.label, reason: (res && res.note) || '' });
        }
        await sleep(pace);
      }
    }

    // Read back: a page may have cleared or changed a value after it was set.
    if (host.read) {
      for (const [id, rec] of filled) {
        const field = fieldOf.get(id);
        let now;
        try { now = await host.read(field); } catch (_) { now = undefined; }
        if (now === undefined) continue;    // frame gone: nothing to check
        if (isEmpty(now)) {
          filled.delete(id);
          failed.set(id, { ...brief(field), reason: 'the page cleared this value' });
        } else if (rec.unconfirmed === false && rec.value !== '(private)' && !JafMatch.sameValue(now, rec.value) && typeof rec.value !== 'boolean') {
          rec.changed = true;     // the page reformatted it (phone masks): kept, flagged
        }
      }
    }

    return {
      filled: [...filled.values()],
      needsYou: [...needs.values()].filter(n => !filled.has(n.id) && !failed.has(n.id)),
      failed: [...failed.values()],
      rounds: rounds - 1, aiError, stopped, undo
    };
  }

  const shortText = (s, n = 90) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const plainAnswer = (v) => (typeof v === 'string' && /^(yes|no)$/i.test(v) ? v : null);

  // One repair round on the page as it stands. Never throws on a missing
  // host.errors: that is a page with nothing to read.
  async function repair(host, profile, opts = {}) {
    const raw = host.errors ? await host.errors() : { lines: [] };
    const errors = JafMatch.parseErrors((raw && raw.lines) || []);
    const fields = [];
    for (const fr of await host.collect()) for (const f of fr.fields || []) fields.push({ ...f, frame: fr.frame });
    const map = JafMatch.mapErrors(errors, fields);
    const retry = {};
    for (const t of map.targets) retry[t.field.id] = t.errors.map(e => e.text).join(' ');
    let rep = null;
    if (map.targets.length && !opts.readOnly) rep = await run(host, profile, { ...opts, only: Object.keys(retry), retry });
    return { errors, targets: map.targets, unmapped: map.unmapped, never: map.never, rep };
  }

  // Next was refused. Repair and press it again, at most opts.maxRounds times.
  //   opts.clickNext() → true when the page moved on
  //   opts.step(text, level)   the run's step log
  // → { advanced, rounds, errors: [text], needsYou: [{ label, reason }], noErrors }
  async function advance(host, profile, opts = {}) {
    const step = opts.step || (() => {});
    const max = opts.maxRounds == null ? 2 : opts.maxRounds;
    const out = { advanced: false, rounds: 0, errors: [], needsYou: [], noErrors: false, stopped: false };
    for (let round = 1; round <= max + 1; round++) {
      const last = round > max;           // the closing look: read, never fill
      const r = await repair(host, profile, { ...opts, readOnly: last });
      if (r.rep && r.rep.stopped) { out.stopped = true; return out; }
      const all = [...r.errors, ...r.targets.flatMap(t => t.errors), ...r.never].map(e => e.text);
      out.errors = [...new Set(all)];
      out.needsYou = [];
      if (!out.errors.length) { out.noErrors = round === 1; return out; }
      if (!last) step(`Page reported ${out.errors.length} error${out.errors.length === 1 ? '' : 's'}: ${out.errors.slice(0, 3).map(t => shortText(t)).join(' · ')}${out.errors.length > 3 ? ' · …' : ''}`, 'warn');
      for (const n of r.never) { out.needsYou.push({ label: n.label || n.text, reason: 'yours to enter (never filled for you)' }); step(`Needs you: ${n.label || n.text}: passwords, SSN, bank details, signatures and CAPTCHAs are yours`, 'warn'); }
      for (const f of (r.rep ? r.rep.filled : [])) {
        const a = plainAnswer(f.value);
        step(`Fixed: ${f.label}${f.fixed ? ' (format corrected)' : ''}${a ? ' → ' + a : ' ← ' + f.source}`, 'good');
      }
      const left = r.rep ? [...r.rep.failed, ...r.rep.needsYou] : [];
      if (last) for (const t of r.targets) left.push({ label: t.field.label, reason: shortText(t.errors.map(e => e.text).join(' ')) });
      for (const n of left) { out.needsYou.push({ label: n.label, reason: n.reason }); step(`Still failing: ${n.label}: ${n.reason}`, 'warn'); }
      for (const u of r.unmapped) step(`Still failing: ${shortText(u.text)} (no field on the page matches it)`, 'warn');
      const fixed = r.rep ? r.rep.filled.length : 0;
      if (!fixed || last) return out;
      out.rounds = round;
      if (await opts.clickNext()) { out.advanced = true; return out; }
    }
    return out;
  }

  return { JafFill: { run, repair, advance, trustedCombo, trustedDate, PACE_MS } };
});
