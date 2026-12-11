// plan.js — decide every field's answer before anything touches the page.
//
//   plan(fields, facts, { url }) → {
//     fills:  [{ field, value, source, confidence }]   ready to apply
//     forAI:  [field]                                  layer 3 (ai.js)
//     needs:  [{ field, reason }]                      left for the candidate
//   }
//
// Order per field: skip auxiliary inputs → hold consents, attestations and
// bot checks → layer 1 (ATS adapter) → layer 2 (label rules) → layer 3.
// A field a rule recognises but the profile has no fact for is NOT sent to
// the AI: the answer is not in the profile, so it stays empty and is listed.

(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JafCore = Object.assign(root.JafCore || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const node = typeof module === 'object' && module.exports;
  const { JafMatch } = node ? require('./match') : root.JafCore;
  const { JafRules } = node ? require('./rules') : root.JafCore;
  const { JafFacts } = node ? require('./facts') : root.JafCore;

  const CHOICE = new Set(['select', 'radio', 'multi', 'yesno']);
  const SKIP_KINDS = new Set(['file', 'password', 'search', 'hidden']);
  const TEXTISH = new Set(['text', 'textarea']);
  const EEO = /\b(gender|sex|sexual orientation|lgbt\w*|transgender|race|ethnic\w*|hispanic|latin[oa]x?|veteran|disabilit\w*|pronouns?)\b/;

  const optionLabels = (field) => (field.options || []).map(o => (typeof o === 'string' ? o : o.label));

  // A fact's value in the shape the field takes, or { error }.
  function shape(field, raw, factName) {
    const opts = optionLabels(field);
    if (field.kind === 'checkbox') {
      const yes = JafMatch.pickOption(['Yes', 'No'], Array.isArray(raw) ? '' : raw);
      if (yes < 0) return { error: 'the profile answer is not a yes or no' };
      return { value: yes === 0 };
    }
    if (field.kind === 'multi') {
      const wanted = [].concat(raw);
      const picked = [];
      for (const w of wanted) { const i = JafMatch.pickOption(opts, w); if (i >= 0) picked.push(opts[i]); }
      if (!picked.length) return { error: 'none of the options match the profile' };
      return { value: picked };
    }
    const value = Array.isArray(raw) ? raw.join(', ') : String(raw);
    if (CHOICE.has(field.kind) || (field.kind === 'combobox' && opts.length)) {
      const i = JafMatch.pickOption(opts, value);
      if (i < 0) return { error: `no option matches "${factName === 'ssn' ? 'the saved value' : value}"` };
      return { value: opts[i] };
    }
    if (field.maxLength && value.length > field.maxLength) return { error: 'the profile answer is longer than the field allows' };
    return { value };
  }

  // A name typed under a certification ("I certify … Legal Name: ____") is an
  // e-signature: the candidate's to give, like the certification itself.
  const SIGN_NAME = /^(legal |full |your )?(name|signature)\b|signature|sign(ed)? here|e-?sign/i;
  const NAME_FACTS = new Set(['fullName', 'firstName', 'lastName']);

  const AGREE_OPTION = /^(yes\b|i (have read|agree|accept|acknowledge|consent|certify|understand)|agree|accept|acknowledge|consent|certif)/i;
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  // ctx.autoAgree (the candidate's "Agree & sign for me" setting): tick
  // acknowledgements, certifications, privacy and arbitration agreements and
  // type the legal name as the signature. Opt-ins and bot checks never.
  function agreeValue(field) {
    if (field.kind === 'checkbox') return true;
    const opts = optionLabels(field);
    if (opts.length) {
      const i = opts.findIndex(o => AGREE_OPTION.test(o.trim()) && !/\b(not|don'?t|do not|decline|disagree)\b/i.test(o));
      return i >= 0 ? opts[i] : null;
    }
    return null;
  }

  function plan(fields, facts, ctx = {}) {
    const fills = [], forAI = [], needs = [];
    let afterAttestation = false;
    const selfId = fields.some(JafRules.isDisabilityGroup);   // Workday's Self Identify page
    for (const field of fields) {
      // The paragraph above the disability boxes can read like a consent; the boxes are the question.
      const holdNow = JafRules.isDisabilityGroup(field) ? null : JafRules.holdReason(field, facts);
      if (holdNow && /attestation|signature/.test(holdNow)) afterAttestation = true;
      const label = String(field.label || '').trim();
      if (afterAttestation && !holdNow && (SIGN_NAME.test(label) || /^(signature )?date|^today/i.test(label))
          && (NAME_FACTS.has(JafRules.adapterFact(field, ctx.url)) || NAME_FACTS.has((JafRules.ruleFact(field) || {}).fact) || /signature|sign|date|today/i.test(label))) {
        if (ctx.autoAgree && /date|today/i.test(label) && !/birth/i.test(label)) { fills.push({ field, value: today(), source: 'signed', fact: 'today', confidence: 1, agreed: true }); continue; }
        if (ctx.autoAgree && facts.legalName && !/date/i.test(label)) { fills.push({ field, value: facts.legalName, source: 'signed', fact: 'legalName', confidence: 1, agreed: true }); continue; }
        needs.push({ field, reason: 'your signature (a name under a certification): yours to give' });
        continue;
      }
      if (holdNow && ctx.autoAgree) {
        const kind = JafRules.holdKind(field);
        if (kind === 'attest' && TEXTISH.has(field.kind) && facts.legalName) {   // "type your full name to sign"
          fills.push({ field, value: facts.legalName, source: 'signed', fact: 'legalName', confidence: 1, agreed: true });
          continue;
        }
        if (kind === 'attest' || kind === 'consent' || kind === 'career') {
          const v = agreeValue(field);
          if (v != null) { fills.push({ field, value: v, source: 'agreed', confidence: 1, agreed: true }); continue; }
        }
      }
      if (SKIP_KINDS.has(field.kind) || JafRules.isAuxiliary(field)) continue;
      // The date beside the disability choices is when the form is filled in: today, but only
      // together with the candidate's own answer.
      if (selfId && field.kind === 'date' && /^date$/i.test(label)) {
        if (facts.disabilityStatus) fills.push({ field, value: today(), source: 'today', fact: 'today', confidence: 1 });
        else needs.push({ field, reason: 'goes with the disability answer, which is not in your profile' });
        continue;
      }
      const hold = JafRules.isDisabilityGroup(field) ? null : JafRules.holdReason(field, facts);
      if (hold) { needs.push({ field, reason: hold }); continue; }

      let factName = JafRules.adapterFact(field, ctx.url);
      let source = factName ? 'ats' : null;
      if (!factName) {
        const ruleHit = JafRules.ruleFact(field);
        if (ruleHit && ruleHit.fact) { factName = ruleHit.fact; source = 'rule'; }
        else if (ruleHit && ruleHit.reason) { needs.push({ field, reason: ruleHit.reason }); continue; }
      }

      if (factName) {
        const raw = facts[factName];
        if (raw == null || raw === '') {
          needs.push({ field, reason: 'not in your profile', fact: factName });
          continue;
        }
        let s = shape(field, raw, factName);
        // A "location" list of countries or states: the candidate's own
        // country or state is the same answer at a coarser grain.
        // Referral sources are picked by the page step, which walks the real list (categories included).
        if (s.error && factName === 'referralSource' && field.kind === 'combobox') s = { value: String(raw) };
        if (s.error && factName === 'location' && optionLabels(field).length) {
          for (const alt of [facts.country, facts.stateFull]) { if (!alt) continue; const t = shape(field, alt, factName); if (!t.error) { s = t; break; } }
        }
        // The profile has the fact but not in this form's words ("Yes" vs "I am
        // authorized to work … for any employer"): the AI, with the real
        // choices and the candidate's own words, picks the option. Never for
        // sensitive facts, which do not go to the AI.
        const yesNo = !Array.isArray(raw) && JafMatch.pickOption(['Yes', 'No'], String(raw)) >= 0;
        if (s.error && yesNo && optionLabels(field).length && !JafFacts.isSensitive(factName) && field.kind !== 'checkbox') { forAI.push(field); continue; }
        if (s.error) { needs.push({ field, reason: s.error, fact: factName }); continue; }
        fills.push({ field, value: s.value, source, fact: factName, confidence: 1, local: JafFacts.isLocal(factName), sensitive: JafFacts.isSensitive(factName) });
        continue;
      }
      // Voluntary self-identification never goes to an AI: the answer is the
      // candidate's saved one (handled above) or none.
      if (EEO.test(String(field.label || '').toLowerCase())) { needs.push({ field, reason: 'voluntary self-identification: not in your profile' }); continue; }
      forAI.push(field);
    }
    return { fills, forAI, needs };
  }

  return { JafPlan: { plan, shape, optionLabels } };
});
