// tests/baseline/run.js — fill accuracy, before and after. Runs Fill on the
// saved application pages in tests/fixtures/baseline (headless Chrome, no
// network) and scores every visible field against
// tests/baseline/expected/<page>.json.
//
//   npm run baseline                         both engines, all pages
//   npm run baseline -- --engine core        only the shared engine (or v158)
//   npm run baseline -- lever-spotify        one page
//   npm run baseline -- --inventory [page]   list the fields (to write an expected file)
//   npm run baseline -- --json out.json      also write the full report
//   npm run baseline -- --show               print each field that is not correct
//
// Engines (engines.js): v158 = the extension as released in v1.58.0, read
// from git; core = vendor/jaf-core, the engine Fill uses now.
//
// The AI step needs JAF_BASELINE_PROVIDER (claude | gemini | groq | …) and
// JAF_BASELINE_KEY in the environment. The key stays in memory for the run;
// it is never printed or written anywhere. Without it: v158 stops after its
// keyword step, core fills from the profile only and lists the rest.
// Fixtures are static snapshots: page scripts, iframes and the optional
// accessibility-tree labels do not run (the engine's own tests cover React,
// conditional fields and comboboxes on live pages).
//
// Scoring per visible field:
//   correct   the expected value, or empty where nothing should be entered
//   wrong     a different value than expected
//   invented  a value where the profile has no answer (expect: null)
//   written   (expect file "written": true) an essay the AI should write:
//             any real answer (40+ characters) counts as correct
//   empty     left empty although the profile has the answer
// Hidden fields that received a value count as wrong too (honeypots).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch } = require('./cdp');
const { ROOT } = require('../helpers/fake-chrome');
const { runV158, runCore, aiSettings } = require('./engines');

const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'baseline');
const EXPECTED = path.join(__dirname, 'expected');

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const only = args.filter((a, i) => !a.startsWith('--') && !['--json', '--engine'].includes(args[i - 1]));
const ENGINES = opt('--engine') ? [opt('--engine')] : ['v158', 'core'];
const SOURCES = Object.fromEntries(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'baseline', 'SOURCES.txt'), 'utf8')
  .split('\n').map(l => l.trim().split(/\s+/)).filter(p => p.length === 2));

// Static page: no scripts, styles or frames, so nothing on it can run or
// reach out. The extension's inject files and the probe are added at the end.
function preparePage(file, tmp) {
  let html = fs.readFileSync(file, 'utf8');
  html = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '').replace(/<iframe\b[\s\S]*?<\/iframe>/gi, '');
  const out = path.join(tmp, path.basename(file));
  fs.writeFileSync(out, html);
  return 'file://' + out;
}

const probeSource = () => fs.readFileSync(path.join(__dirname, 'probe.js'), 'utf8') + '\n;true';

async function runPage(browser, file, tmp, engine) {
  const page = await browser.open(preparePage(file, tmp));
  page.sourceUrl = SOURCES[path.basename(file, '.html')] || '';
  try {
    await page.evaluate(probeSource());
    const before = await page.evaluate('__jafProbe.items()');
    if (flag('--inventory')) return { inventory: before };
    const res = engine === 'v158' ? await runV158(page) : await runCore(page);
    await new Promise(r => setTimeout(r, 400));
    const after = await page.evaluate('__jafProbe.items()');
    return { before, after, ...res };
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
    if (exp.written) verdict = isEmpty(item.value) ? (exp.or_empty ? 'correct' : 'empty') : (String(item.value).trim().length >= 40 ? 'correct' : 'wrong');
    else if (isEmpty(item.value)) verdict = none || exp.or_empty ? 'correct' : 'empty';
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

function table(engine, report) {
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '-');
  const row = (name, r, ai) => `${name.padEnd(24)} ${ai.padEnd(4)} ${String(r.total).padStart(6)} ${String(r.correct).padStart(7)} ${String(r.wrong).padStart(6)} ${String(r.invented).padStart(8)} ${String(r.empty).padStart(5)} ${String(r.wrongRequired).padStart(10)}  ${pct(r.correct, r.total).padStart(8)}`;
  console.log(`\n${engine === 'v158' ? 'BEFORE: v1.58.0 Fill' : 'AFTER: shared engine (vendor/jaf-core)'}`);
  console.log('page                     AI   fields correct  wrong invented empty  wrong-req  accuracy');
  const sum = { total: 0, correct: 0, wrong: 0, invented: 0, empty: 0, wrongRequired: 0 };
  for (const r of report) {
    Object.keys(sum).forEach(k => { sum[k] += r[k]; });
    console.log(row(r.page.replace(/\.html$/, ''), r, r.aiError ? 'ERR' : r.aiRan ? 'yes' : 'no') + (r.unlabeled ? `   (${r.unlabeled} fields not in the expected file)` : '') + (r.aiError ? `   AI failed: ${String(r.aiError).slice(0, 60)}` : ''));
  }
  console.log(row('ALL', sum, ''));
}

async function main() {
  const pages = fs.readdirSync(FIXTURES).filter(f => f.endsWith('.html'))
    .filter(f => !only.length || only.some(o => f.startsWith(o)));
  if (!pages.length) throw new Error('no fixture matches ' + only.join(', '));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jaf-pages-'));
  const browser = await launch();
  const reports = {};
  try {
    for (const engine of (flag('--inventory') ? ['core'] : ENGINES)) {
      reports[engine] = [];
      for (const p of pages) {
        const expFile = path.join(EXPECTED, p.replace(/\.html$/, '.json'));
        if (!flag('--inventory') && !fs.existsSync(expFile)) continue;
        const res = await runPage(browser, path.join(FIXTURES, p), tmp, engine);
        if (res.inventory) {
          console.log(`\n## ${p}`);
          res.inventory.filter(i => i.visible).forEach(i => console.log(JSON.stringify(i)));
          continue;
        }
        const s = score(res, JSON.parse(fs.readFileSync(expFile, 'utf8')));
        reports[engine].push({ page: p, aiRan: res.aiRan, aiError: res.aiError || (res.report && res.report.aiError) || null, collected: res.collected, autoAnswered: res.autoAnswered,
          needsYou: res.report ? res.report.needsYou.length + res.report.failed.length : undefined, ...s });
      }
    }
  } finally {
    await browser.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (flag('--inventory')) return;

  for (const [engine, report] of Object.entries(reports)) table(engine, report);
  if (!aiSettings()) console.log('\nAI step not run: set JAF_BASELINE_PROVIDER and JAF_BASELINE_KEY to include it.');

  if (flag('--show')) {
    for (const [engine, report] of Object.entries(reports)) {
      for (const r of report) {
        const bad = r.rows.filter(x => x.verdict !== 'correct');
        if (!bad.length) continue;
        console.log(`\n## ${engine} · ${r.page}`);
        bad.forEach(x => console.log(`  ${x.verdict.padEnd(9)} ${x.key}  ${x.q || x.why || ''}\n            expected ${JSON.stringify(x.expect)}  got ${JSON.stringify(x.actual)}`));
      }
    }
  }
  const out = opt('--json');
  if (out) { fs.writeFileSync(out, JSON.stringify(reports, null, 2)); console.log('\nreport: ' + out); }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
