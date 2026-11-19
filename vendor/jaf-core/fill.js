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
    let aiError = null, rounds, stopped = false;

    for (rounds = 1; rounds <= MAX_ROUNDS && !stopped; rounds++) {
      // Agree & sign: agreements locked behind a disclosure to scroll through.
      if (opts.autoAgree && host.unlock) { try { await host.unlock(); } catch (_) {} }
      const frames = await host.collect();
      const all = [];
      for (const fr of frames) for (const f of fr.fields || []) all.push({ ...f, frame: fr.frame, url: fr.url });
      const fresh = all.filter(f => !seen.has(f.id));
      fresh.forEach(f => seen.add(f.id));
      const todo = fresh.filter(f => isEmpty(f.value));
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
      const p = JafPlan.plan(todo, facts, { url, autoAgree: !!opts.autoAgree });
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
        const c = await waitForTurn(host);
        if (c === 'stop') { stopped = true; break; }
        const { field, value } = fill;
        const hint = { variants: typeof value === 'string' ? JafMatch.variants(value) : null };
        let res;
        try { res = await host.apply(field, value, hint); } catch (e) { res = { ok: false, note: String((e && e.message) || e).slice(0, 120) }; }
        const shown = fill.sensitive ? '(private)' : value;
        if (res && res.ok) {
          undo.push({ field, before: res.before === undefined ? '' : res.before });
          fieldOf.set(field.id, field);
          filled.set(field.id, { ...brief(field), value: shown, source: fill.source, confidence: fill.confidence, unconfirmed: !!res.unconfirmed, written: !!fill.written, agreed: !!fill.agreed });
          needs.delete(field.id);
          log({ type: 'filled', field: field.label, value: shown, source: fill.source, unconfirmed: !!res.unconfirmed, written: !!fill.written, agreed: !!fill.agreed });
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

  return { JafFill: { run, PACE_MS } };
});
