// match.js — text normalising and strict option matching.
//
// Shared by the mapping layers wherever they run (node, the extension's side
// panel, JobBrowser's main process). page-apply.js carries a copy of
// pickOption for comboboxes, whose options only exist once the menu is open.
//
// Strict means: a value maps to an option only when they say the same thing
// (same words, a known synonym, or the option begins with the value's words
// and no other option does). Never "closest option wins".

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JafCore = Object.assign(root.JafCore || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const norm = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
  const tokens = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter(Boolean);

  const US_STATES = {
    AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
    DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
    IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
    MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
    NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
    NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
    RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
    VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico'
  };
  const STATE_BY_NAME = Object.fromEntries(Object.entries(US_STATES).map(([a, n]) => [norm(n), a]));

  // Each group lists ways of writing the same answer.
  const SYNONYMS = [
    ['United States', 'United States of America', 'USA', 'US', 'U.S.', 'U.S.A.', 'America'],
    ['Yes', 'Y', 'True'],
    ['No', 'N', 'False'],
    ["Bachelor's", 'Bachelors', 'Bachelor', "Bachelor's Degree", 'Bachelor of Science', 'Bachelor of Arts', 'BS', 'BA', 'B.S.', 'B.A.'],
    ["Master's", 'Masters', 'Master', "Master's Degree", 'Master of Science', 'Master of Arts', 'MS', 'MA', 'M.S.', 'M.A.'],
    ["Associate's", 'Associates', 'Associate', "Associate's Degree", 'AA', 'AS'],
    ['Doctorate', 'PhD', 'Ph.D.', 'Doctor of Philosophy'],
    ['High School', 'High School Diploma', 'GED', 'High School or equivalent'],
    ['I am not a protected veteran', 'I am not a veteran', 'Not a veteran', 'Not a protected veteran', 'I am not a protected veteran or a veteran'],
    ['Male', 'Man'],
    ['Female', 'Woman']
  ];
  const SYN_INDEX = new Map();
  SYNONYMS.forEach((g, i) => g.forEach(w => SYN_INDEX.set(norm(w), i)));

  // The value and every way of writing it.
  function variants(value) {
    const out = new Set([String(value)]);
    const g = SYN_INDEX.get(norm(value));
    if (g !== undefined) SYNONYMS[g].forEach(w => out.add(w));
    // "City, ST" ↔ "City, State"
    const m = String(value).match(/^\s*([^,]+),\s*([^,]+?)\s*(?:,\s*(.+))?$/);
    if (m) {
      const st = m[2].trim();
      const full = US_STATES[st.toUpperCase()] || null;
      const abbr = STATE_BY_NAME[norm(st)] || null;
      if (full) out.add(`${m[1].trim()}, ${full}`);
      if (abbr) out.add(`${m[1].trim()}, ${abbr}`);
    }
    if (US_STATES[String(value).trim().toUpperCase()]) out.add(US_STATES[String(value).trim().toUpperCase()]);
    if (STATE_BY_NAME[norm(value)]) out.add(STATE_BY_NAME[norm(value)]);
    return [...out];
  }

  const startsWithTokens = (opt, val) => val.length > 0 && val.length <= opt.length && val.every((t, i) => opt[i] === t);

  // options: array of strings. Returns the index of the option meaning
  // `value`, or -1.
  function pickOption(options, value) {
    if (value == null || value === '') return -1;
    const opts = (options || []).map(o => String(o == null ? '' : o));
    const vs = variants(value);
    const vn = vs.map(norm);
    // 1. same text, or a synonym
    const exact = opts.findIndex(o => vn.includes(norm(o)));
    if (exact >= 0) return exact;
    // 2. yes/no answers to options such as "Yes, I consent" / "No - I do not"
    const g = SYN_INDEX.get(norm(value));
    if (g === 1 || g === 2) {
      const word = g === 1 ? 'yes' : 'no';
      const hits = opts.map((o, i) => (tokens(o)[0] === word ? i : -1)).filter(i => i >= 0);
      return hits.length === 1 ? hits[0] : -1;
    }
    // 3. the option begins with the value's words; when several do, the
    //    shortest one, if it is the only shortest.
    const hits = [];
    opts.forEach((o, i) => { const ot = tokens(o); if (vs.some(v => startsWithTokens(ot, tokens(v)))) hits.push({ i, n: ot.length }); });
    if (!hits.length) return -1;
    if (hits.length === 1) return hits[0].i;
    hits.sort((a, b) => a.n - b.n);
    return hits[0].n < hits[1].n ? hits[0].i : -1;
  }

  // Same answer? (used when reading a value back after it was set)
  function sameValue(actual, expected) {
    if (Array.isArray(expected)) {
      const a = [].concat(actual || []).map(norm).sort().join('|');
      return a === expected.map(norm).sort().join('|');
    }
    if (typeof expected === 'boolean') return actual === expected;
    const dA = String(actual).replace(/\D/g, ''), dE = String(expected).replace(/\D/g, '');
    if (dE.length >= 7 && dA === dE) return true;
    return variants(expected).some(v => norm(v) === norm(actual));
  }


  // ── page errors ────────────────────────────────────────────────────────
  // What a site says when Next is refused, and which field it is about.
  //   parseErrors(lines)          → [{ text, label, kind: 'required'|'invalid', range? }]
  //   mapErrors(errors, fields)   → { targets: [{ field, errors }], unmapped, never }
  //   fixFormat(field, value, err) → the value in the shape the page asked for
  // Passwords, SSNs, bank details, signatures and CAPTCHAs are never targets.
  const NEVER = /password|passcode|\bssn\b|social security|bank\b|routing number|account number|\biban\b|signature|sign here|captcha|not a robot|verification code|security code|card number/i;
  const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'you', 'your', 'please', 'enter', 'valid', 'select', 'field', 'required', 'is', 'are', 'and', 'or', 'for', 'in', 'on', 'this', 'must', 'have', 'value', 'error', 'invalid']);
  const sig = (s) => tokens(s).filter(t => !STOP.has(t));
  const clip = (s, n = 140) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const GENERIC_LABEL = /^(answer|value|response|entry|input|selection|option|one|number|text|date|format)$/i;

  function parseErrors(lines) {
    const out = [], seen = new Set();
    for (const raw of lines || []) {
      let t = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 200 || /^errors?( found)?\.?$/i.test(t) || /^errors? found\b/i.test(t) && t.length < 40) continue;
      const prefixed = /^errors?\s*[-:–—]\s*/i.test(t);
      t = t.replace(/^errors?\s*[-:–—]\s*/i, '').trim();
      if (!t) continue;
      let m, e = null;
      const range = (t.match(/between\s+(-?\d+(?:\.\d+)?)\s+and\s+(-?\d+(?:\.\d+)?)/i) || [])[0];
      if ((m = t.match(/^the field (.+?) is required(?: and must have a value)?\.?$/i))) e = { label: m[1], kind: 'required' };
      else if ((m = t.match(/^(.+?) (?:is|are) (?:a )?required(?: field)?\.?$/i)) && !/^(this|the) field$/i.test(m[1])) e = { label: m[1], kind: 'required' };
      else if (/^(this|the) field is required\.?$|^(this is )?required( field)?\.?$|^missing entry\.?$|^please (fill|complete)\b.*\bfield|^(please )?(select|choose) (an? )?(option|value|one)\b|^answer (is )?required|^required entry/i.test(t)) e = { label: '', kind: 'required' };
      else if (range || /whole number|must be (a )?(valid )?number|enter a number/i.test(t)) e = { label: '', kind: 'invalid', range: range ? range.match(/-?\d+(?:\.\d+)?/g).map(Number) : null };
      else if ((m = t.match(/^(?:please )?enter (?:a |an )?valid (.+?)\.?$/i))) e = { label: GENERIC_LABEL.test(m[1]) ? '' : m[1], kind: 'invalid' };
      else if ((m = t.match(/^please enter (.+?)\.?$/i))) e = { label: m[1], kind: 'invalid' };
      else if ((m = t.match(/^invalid (.+?)\.?$/i))) e = { label: GENERIC_LABEL.test(m[1]) ? '' : m[1], kind: 'invalid' };
      else if ((m = t.match(/^(.+?) (?:is|are) (?:not valid|invalid|incorrectly formatted|not in the correct format)\b/i))) e = { label: m[1], kind: 'invalid' };
      else if (/^(?:the )?(?:value|entry|input|format) (?:is )?(?:invalid|not valid)|must be in the format|incorrect format|not a valid/i.test(t)) e = { label: '', kind: 'invalid' };
      else if (prefixed && t.length >= 4 && !/[.!]$/.test(t) || prefixed && /\?$/.test(t)) e = { label: t.replace(/\*+$/, ''), kind: 'required' };   // Workday: "Error-<question>"
      if (!e) continue;
      const key = e.label ? e.kind + '|' + norm(e.label) : norm(t);   // two lines about one question are one error
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ text: clip(t), label: e.label.replace(/[*:]+\s*$/, '').trim(), kind: e.kind, ...(e.range ? { range: e.range } : {}) });
    }
    return out;
  }

  // 0 = no match; exact 3; one contains the other 2; token overlap 1 + share.
  function labelScore(a, b) {
    const na = norm(a), nb = norm(b);
    if (!na || !nb) return 0;
    if (na === nb) return 3;
    if (Math.min(na.length, nb.length) >= 4 && (na.includes(nb) || nb.includes(na))) return 2;
    const ta = sig(a), tb = sig(b);
    if (!ta.length || !tb.length) return 0;
    const hit = ta.filter(t => tb.includes(t)).length;
    const share = hit / Math.min(ta.length, tb.length);
    return hit >= 1 && share >= 0.6 ? 1 + share / 2 : 0;
  }

  // The one field whose label best matches; a tie is no match.
  function matchLabel(label, fields) {
    let best = null, top = 0, tie = false;
    for (const f of fields) {
      const sc = Math.max(labelScore(label, f.label), labelScore(label, f.section ? f.section + ' ' + f.label : ''));
      if (sc > top) { top = sc; best = f; tie = false; } else if (sc === top && sc > 0) tie = true;
    }
    return top > 0 && !tie ? best : null;
  }

  // Workday's segmented date reports "Date", "Month is invalid", "Day is invalid" and
  // "Year is invalid": all four belong to the one MM / DD / YYYY field.
  const DATE_PART = /^(month|day|year)$/i;
  function dateSegsFor(label, fields) {
    if (!/^date$/i.test(label) && !DATE_PART.test(label)) return null;
    const segs = fields.filter(f => /\|datesegs$/.test(String(f.id)));
    if (segs.length === 1) return segs[0];
    const flagged = segs.filter(f => f.invalid || f.errorText || !f.value);
    return flagged.length === 1 ? flagged[0] : null;
  }

  function mapErrors(errors, fields) {
    const targets = new Map(), unmapped = [], never = [];
    const aim = (f, e) => { if (!targets.has(f.id)) targets.set(f.id, { field: f, errors: [] }); targets.get(f.id).errors.push(e); };
    const blocked = (f) => f.kind === 'password' || NEVER.test(f.label || '');
    for (const e of errors) {
      let f = e.label ? (DATE_PART.test(e.label) ? dateSegsFor(e.label, fields) : matchLabel(e.label, fields)) : null;
      if (!f && e.label) f = dateSegsFor(e.label, fields);
      if (!f && !e.label) {
        const near = fields.filter(x => x.errorText && (norm(x.errorText) === norm(e.text) || norm(x.errorText).includes(norm(e.text)) || norm(e.text).includes(norm(x.errorText))));
        if (near.length === 1) f = near[0];
      }
      if (NEVER.test(e.text) || (f && blocked(f))) { never.push({ label: f ? f.label : e.label, text: e.text }); continue; }
      if (f) aim(f, e); else unmapped.push(e);
    }
    // Fields the page flagged itself (aria-invalid, an error beside them).
    for (const f of fields) {
      if (targets.has(f.id) || (!f.invalid && !f.errorText)) continue;
      const own = f.errorText ? parseErrors([f.errorText])[0] : null;
      const e = own || { text: clip(f.errorText || 'marked invalid by the page'), label: f.label, kind: f.value ? 'invalid' : 'required' };
      if (blocked(f)) { never.push({ label: f.label, text: e.text }); continue; }
      aim(f, e);
      const i = unmapped.findIndex(u => !u.label && u.kind === e.kind && norm(u.text) === norm(e.text));
      if (i >= 0) unmapped.splice(i, 1);
    }
    return { targets: [...targets.values()], unmapped, never };
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  function parseDate(v) {
    const s = String(v).trim();
    let m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) return [+m[1], +m[2], +m[3]];
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/))) return [m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1], +m[2]];
    if ((m = s.match(/^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/)) && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) return [+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2]];
    return null;
  }

  function fixFormat(field, value, errText) {
    if (typeof value !== 'string' && typeof value !== 'number') return value;
    const v = String(value).trim();
    const ph = String((field.hint && field.hint.placeholder) || '');
    const err = String(errText || '');
    const hay = [field.label, field.hint && field.hint.name, field.hint && field.hint.elId, err].join(' ');
    if (/linkedin/i.test(hay) && !/company|school/i.test(v)) {
      const m = v.match(/linkedin\.com\/(?:in|pub)\/([^/?#\s]+)/i);
      if (m) return 'https://www.linkedin.com/in/' + m[1];
      if (/^@?[\w-]{3,100}$/.test(v)) return 'https://www.linkedin.com/in/' + v.replace(/^@/, '');
      return value;
    }
    if (field.kind === 'tel' || /phone|mobile|\bcell\b/i.test(hay)) {
      let d = v.replace(/\D/g, '');
      if (d.length === 11 && d[0] === '1') d = d.slice(1);
      if (d.length !== 10) return value;
      if (/digits only|only digits|numbers only|numeric only|no (spaces|dashes|special)/i.test(err)) return d;
      const holes = ph.replace(/[\dxX#_]/g, '#');
      if ((holes.match(/#/g) || []).length === 10) { let i = 0; return holes.replace(/#/g, () => d[i++]); }
      if (/^\+/.test(ph)) return '+1' + d;
      if (ph.includes('(')) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
      if (ph.includes('.')) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
      if (ph.includes('-')) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
      return d;
    }
    if (field.kind === 'date' || /\bdate\b|dob|birth/i.test(hay)) {
      const p = parseDate(v);
      if (!p) return value;
      const [y, mo, d] = p;
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return value;
      if (/yyyy-mm-dd/i.test(ph + ' ' + err)) return `${y}-${pad2(mo)}-${pad2(d)}`;
      if (/dd\/mm\/yyyy/i.test(ph + ' ' + err)) return `${pad2(d)}/${pad2(mo)}/${y}`;
      return `${pad2(mo)}/${pad2(d)}/${y}`;
    }
    const r = err.match(/between\s+(-?\d+(?:\.\d+)?)\s+and\s+(-?\d+(?:\.\d+)?)/i);
    if (r || field.kind === 'number') {
      const n = parseFloat(v.replace(/[^\d.-]/g, ''));
      if (!isFinite(n)) return value;
      let x = /whole number|integer/i.test(err) || (r && !/\./.test(r[0])) ? Math.round(n) : n;
      if (r) x = Math.min(Math.max(x, Math.min(+r[1], +r[2])), Math.max(+r[1], +r[2]));
      return String(x);
    }
    return value;
  }

  return { JafMatch: { norm, tokens, variants, pickOption, sameValue, US_STATES, parseErrors, matchLabel, mapErrors, fixFormat, NEVER } };
});
