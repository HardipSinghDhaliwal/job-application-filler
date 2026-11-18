// tests/baseline/run.js — fill-accuracy baseline. Runs the extension's own
// Fill code on the saved application pages in tests/fixtures/baseline and
// scores every visible field against tests/baseline/expected/<page>.json.
//
//   npm run baseline                       all pages; AI step only with a key
//   npm run baseline -- lever-spotify      one page
//   npm run baseline -- --inventory [page] list the fields (to write an expected file)
//   npm run baseline -- --json out.json    also write the full report
//   npm run baseline -- --show             print each wrong or empty field
//
// The AI step needs JAF_BASELINE_PROVIDER (claude | gemini | groq | …) and
// JAF_BASELINE_KEY in the environment. The key is put into the in-memory
// profile for that run only; it is never printed or written anywhere.
// Without a key the run stops after the extension's keyword step.
//
// What runs is the v1.58 pipeline as panel-wiring-5.js drives it:
// collectFormFields → keyword auto-answers → applyFills → handleFillForm (real
// provider call) → applyFills. Not covered: the optional accessibility-tree
// labels (needs the debugger permission), iframes, and page scripts (fixtures
// are static snapshots, so React and conditional fields do not run).
//
// Scoring per visible field:
//   correct   the expected value, or empty where nothing should be entered
//   wrong     a different value than expected
//   invented  a value where the profile has no answer (expect: null)
//   empty     left empty although the profile has the answer
// Hidden fields that received a value count as wrong too (honeypots).

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { launch } = require('./cdp');
const { makeContext, load, ROOT } = require('../helpers/fake-chrome');
const PROFILE = require('./profile');

const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'baseline');
const EXPECTED = path.join(__dirname, 'expected');
const KEY_FIELD = { claude: 'apiKey', gemini: 'geminiKey', groq: 'groqKey', cerebras: 'cerebrasKey', openrouter: 'openrouterKey', deepseek: 'deepseekKey' };

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const only = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--json');

// The keyword lists exactly as the panel has them.
function panelKeywords() {
  const src = fs.readFileSync(path.join(ROOT, 'panel-wiring-5.js'), 'utf8');
  const grab = (name) => {
    const m = src.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\]);`));
    return m ? vm.runInNewContext(m[1]) : [];
  };
  return { elig: grab('ELIGIBILITY_KEYWORDS'), consent: grab('CONSENT_KEYWORDS') };
}

// Static page: no scripts, styles or frames, so nothing on it can run or
// reach out. The extension's inject files and the probe are added at the end.
function preparePage(file, tmp) {
  let html = fs.readFileSync(file, 'utf8');
  html = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '').replace(/<iframe\b[\s\S]*?<\/iframe>/gi, '');
  const out = path.join(tmp, path.basename(file));
  fs.writeFileSync(out, html);
  return 'file://' + out;
}

function injectSource() {
  return ['panel-inject-collect.js', 'panel-inject-apply.js'].map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n')
    + '\n' + fs.readFileSync(path.join(__dirname, 'probe.js'), 'utf8')
    + '\nwindow.collectFormFields = collectFormFields; window.applyFills = applyFills; true;';
}

async function aiFill(fields) {
  const provider = process.env.JAF_BASELINE_PROVIDER;
  const key = process.env.JAF_BASELINE_KEY;
  if (!provider || !key) return null;
  if (!KEY_FIELD[provider]) throw new Error('unknown JAF_BASELINE_PROVIDER: ' + provider);
  const ctx = makeContext({
    local: { resumeSource: 'text' },
    extra: { fetch: globalThis.fetch, AbortController, AbortSignal, Headers, Response, Request }
  });
  load(ctx, 'background.js');
  const profile = { ...PROFILE, aiProvider: provider, fastProvider: provider, qualityProvider: provider, [KEY_FIELD[provider]]: key };
  const res = await ctx.handleFillForm(profile, fields, '');
  if (res && res.error) throw new Error(res.error);
  return (res && res.data) || {};
}

async function runPage(browser, file, tmp, kw) {
  const page = await browser.open(preparePage(file, tmp));
  try {
    await page.evaluate(injectSource());
    const before = await page.evaluate('__jafProbe.items()');
    if (flag('--inventory')) return { inventory: before };

    // Step 1 (panel-wiring-5.js): keyword auto-answers, applied before the AI.
    const fields = (await page.evaluate('collectFormFields()')).map(f => ({ ...f, frameId: 0 }));
    const elig = {}, aiFields = [];
    for (const f of fields) {
      const low = (f.label || '').toLowerCase();
      const isElig = f.type === 'radio' && f.options && f.options.some(o => /^yes$/i.test(o.trim())) && kw.elig.some(k => low.includes(k));
      const isConsent = f.type === 'checkbox' && kw.consent.some(k => low.includes(k));
      if (isElig || isConsent) elig[String(f.idx)] = f.type === 'checkbox' ? 'true' : (f.options.find(o => /^yes$/i.test(o.trim())) || 'Yes');
      else aiFields.push(f);
    }
    if (Object.keys(elig).length) await page.evaluate(`applyFills(${JSON.stringify(elig)})`);

    // Step 2: the AI (SSN fields never go; the profile has no SSN to fill locally).
    const ssn = new Set(aiFields.filter(f => /\bssn\b|social security/i.test((f.label || '') + ' ' + (f.name || ''))));
    const forAI = aiFields.filter(f => !ssn.has(f)).map(({ frameId, ...f }) => f);
    let aiRan = false;
    const data = forAI.length ? await aiFill(forAI) : {};
    if (data) {
      aiRan = true;
      const map = {};
      aiFields.forEach(f => {
        const v = data[String(f.idx)];
        if (v && v !== '__SKIP__') map[String(f.idx)] = v;
      });
      if (Object.keys(map).length) await page.evaluate(`applyFills(${JSON.stringify(map)})`);
    }
    await new Promise(r => setTimeout(r, 400));
    const after = await page.evaluate('__jafProbe.items()');
    return { before, after, aiRan, collected: fields.length, autoAnswered: Object.keys(elig).length };
  } finally {
    await page.close();
  }
}

const isEmpty = (v) => v === '' || v === false || v == null || (Array.isArray(v) && !v.length);
const norm = (s) => String(s).toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[^a-z0-9]/g, '');
const digits = (s) => String(s).replace(/\D/g, '');

function matches(actual, expect) {
  if (typeof expect === 'boolean') return actual === expect;
  if (Array.isArray(actual)) {                       // checkbox group: same set of labels
    const want = (expect || []).map(norm).sort().join('|');
    return actual.map(norm).sort().join('|') === want;
  }
  const options = Array.isArray(expect) ? expect : [expect];
  return options.some(e => norm(actual) === norm(e) || (digits(e).length >= 7 && digits(actual) === digits(e)));
}

function score(result, expected) {
  const rows = [];
  const changed = (a) => {
    const b = result.before.find(x => x.key === a.key);
    return !b || JSON.stringify(b.value) !== JSON.stringify(a.value);
  };
  for (const item of result.after) {
    const exp = expected.fields[item.key];
    if (!item.visible) {
      if (changed(item)) rows.push({ key: item.key, verdict: 'wrong', why: 'hidden field filled', actual: item.value, required: item.required });
      continue;
    }
    if (!exp) { rows.push({ key: item.key, verdict: 'unlabeled', actual: item.value }); continue; }
    const none = exp.expect === null || exp.expect === false || (Array.isArray(exp.expect) && item.type === 'cbgroup' && !exp.expect.length);
    const required = !!(exp.required ?? item.required);
    let verdict;
    if (isEmpty(item.value)) verdict = none || exp.or_empty ? 'correct' : 'empty';
    else if (none) verdict = 'invented';
    else verdict = matches(item.value, exp.expect) ? 'correct' : 'wrong';
    rows.push({ key: item.key, q: exp.q, verdict, expect: exp.expect, actual: item.value, required });
  }
  const count = (v, req) => rows.filter(r => r.verdict === v && (!req || r.required)).length;
  return {
    rows,
    total: rows.filter(r => r.verdict !== 'unlabeled').length,
    correct: count('correct'), wrong: count('wrong'), invented: count('invented'), empty: count('empty'),
    wrongRequired: count('wrong', true) + count('invented', true), unlabeled: count('unlabeled')
  };
}

async function main() {
  const pages = fs.readdirSync(FIXTURES).filter(f => f.endsWith('.html'))
    .filter(f => !only.length || only.some(o => f.startsWith(o)));
  if (!pages.length) throw new Error('no fixture matches ' + only.join(', '));
  const kw = panelKeywords();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jaf-pages-'));
  const browser = await launch();
  const report = [];
  try {
    for (const p of pages) {
      const res = await runPage(browser, path.join(FIXTURES, p), tmp, kw);
      if (res.inventory) {
        console.log(`\n## ${p}`);
        res.inventory.filter(i => i.visible).forEach(i => console.log(JSON.stringify(i)));
        continue;
      }
      const expFile = path.join(EXPECTED, p.replace(/\.html$/, '.json'));
      if (!fs.existsSync(expFile)) { console.log(`${p}: no expected file, skipped`); continue; }
      const s = score(res, JSON.parse(fs.readFileSync(expFile, 'utf8')));
      report.push({ page: p, aiRan: res.aiRan, collected: res.collected, autoAnswered: res.autoAnswered, ...s });
    }
  } finally {
    await browser.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (flag('--inventory')) return;

  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '-');
  console.log('\npage                     AI   fields correct  wrong invented empty  wrong-req  accuracy');
  const sum = { total: 0, correct: 0, wrong: 0, invented: 0, empty: 0, wrongRequired: 0 };
  for (const r of report) {
    Object.keys(sum).forEach(k => { sum[k] += r[k]; });
    console.log(`${r.page.replace(/\.html$/, '').padEnd(24)} ${r.aiRan ? 'yes' : 'no '}  ${String(r.total).padStart(6)} ${String(r.correct).padStart(7)} ${String(r.wrong).padStart(6)} ${String(r.invented).padStart(8)} ${String(r.empty).padStart(5)} ${String(r.wrongRequired).padStart(10)}  ${pct(r.correct, r.total).padStart(8)}`
      + (r.unlabeled ? `   (${r.unlabeled} fields not in the expected file)` : ''));
  }
  console.log(`${'ALL'.padEnd(24)}      ${String(sum.total).padStart(6)} ${String(sum.correct).padStart(7)} ${String(sum.wrong).padStart(6)} ${String(sum.invented).padStart(8)} ${String(sum.empty).padStart(5)} ${String(sum.wrongRequired).padStart(10)}  ${pct(sum.correct, sum.total).padStart(8)}`);
  if (!report.some(r => r.aiRan)) console.log('\nAI step not run: set JAF_BASELINE_PROVIDER and JAF_BASELINE_KEY to include it.');

  if (flag('--show')) {
    for (const r of report) {
      const bad = r.rows.filter(x => x.verdict !== 'correct');
      if (!bad.length) continue;
      console.log(`\n## ${r.page}`);
      bad.forEach(x => console.log(`  ${x.verdict.padEnd(9)} ${x.key}  ${x.q || x.why || ''}\n            expected ${JSON.stringify(x.expect)}  got ${JSON.stringify(x.actual)}`));
    }
  }
  const out = opt('--json');
  if (out) { fs.writeFileSync(out, JSON.stringify(report, null, 2)); console.log('\nreport: ' + out); }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
