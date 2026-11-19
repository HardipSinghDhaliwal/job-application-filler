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
    ['High School', 'High School Diploma', 'GED', 'High School or equivalent']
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

  return { JafMatch: { norm, tokens, variants, pickOption, sameValue, US_STATES } };
});
