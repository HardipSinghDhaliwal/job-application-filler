// tests/baseline/engines.js — the two Fill versions the baseline compares.
//
//   v158  the extension as released in v1.58.0 (commit af19bfd), read from
//         git: collectFormFields → keyword auto-answers → applyFills →
//         handleFillForm (the old prompt) → applyFills
//   core  the shared engine in vendor/jaf-core, driven like panel-fill.js
//
// Each runner gets an open page (probe already loaded) and returns
// { collected, autoAnswered, aiRan, report? }.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { makeContext, load, ROOT } = require('../helpers/fake-chrome');
const PROFILE = require('./profile');

const V158 = 'af19bfd';
const KEY_FIELD = { claude: 'apiKey', gemini: 'geminiKey', groq: 'groqKey', cerebras: 'cerebrasKey', openrouter: 'openrouterKey', deepseek: 'deepseekKey' };
const gitShow = (file) => execFileSync('git', ['-C', ROOT, 'show', `${V158}:${file}`], { encoding: 'utf8', maxBuffer: 1 << 24 });

// Provider settings from the environment; the key is only ever in memory.
function aiSettings() {
  const provider = process.env.JAF_BASELINE_PROVIDER;
  const key = process.env.JAF_BASELINE_KEY;
  if (!provider || !key) return null;
  if (!KEY_FIELD[provider]) throw new Error('unknown JAF_BASELINE_PROVIDER: ' + provider);
  return { aiProvider: provider, fastProvider: provider, qualityProvider: provider, [KEY_FIELD[provider]]: key };
}

function worker(localExtra = {}) {
  const ctx = makeContext({
    local: { resumeSource: 'text', resume: PROFILE.resume, ...localExtra },
    extra: { fetch: globalThis.fetch, AbortController, AbortSignal, Headers, Response, Request }
  });
  load(ctx, 'background.js');
  return ctx;
}

// ── v1.58 ────────────────────────────────────────────────────────────────────
let v158Cache = null;
function v158() {
  if (v158Cache) return v158Cache;
  const wiring = gitShow('panel-wiring-5.js');
  const grab = (name) => {
    const m = wiring.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\]);`));
    return m ? vm.runInNewContext(m[1]) : [];
  };
  v158Cache = {
    page: gitShow('panel-inject-collect.js') + '\n' + gitShow('panel-inject-apply.js')
      + '\nwindow.collectFormFields = collectFormFields; window.applyFills = applyFills; true;',
    elig: grab('ELIGIBILITY_KEYWORDS'), consent: grab('CONSENT_KEYWORDS'),
    bgFill: gitShow('bg-fill.js'), profileBuilder: gitShow('profile-builder.js')
  };
  return v158Cache;
}

async function runV158(page) {
  const old = v158();
  await page.evaluate(old.page);
  const fields = (await page.evaluate('collectFormFields()')).map(f => ({ ...f, frameId: 0 }));
  const elig = {}, aiFields = [];
  for (const f of fields) {
    const low = (f.label || '').toLowerCase();
    const isElig = f.type === 'radio' && f.options && f.options.some(o => /^yes$/i.test(o.trim())) && old.elig.some(k => low.includes(k));
    const isConsent = f.type === 'checkbox' && old.consent.some(k => low.includes(k));
    if (isElig || isConsent) elig[String(f.idx)] = f.type === 'checkbox' ? 'true' : (f.options.find(o => /^yes$/i.test(o.trim())) || 'Yes');
    else aiFields.push(f);
  }
  if (Object.keys(elig).length) await page.evaluate(`applyFills(${JSON.stringify(elig)})`);

  const ai = aiSettings();
  let aiRan = false;
  const ssn = new Set(aiFields.filter(f => /\bssn\b|social security/i.test((f.label || '') + ' ' + (f.name || ''))));
  const forAI = aiFields.filter(f => !ssn.has(f)).map(({ frameId, ...f }) => f);
  if (ai && forAI.length) {
    const ctx = worker();
    // v1.58's profileText (with its old defaults), in its own scope: the
    // current profile-builder.js already declared the same constants.
    vm.runInContext(`(function () {\n${old.profileBuilder}\n;globalThis.profileText = profileText; globalThis.isSsnField = isSsnField; })();`, ctx, { filename: 'v158/profile-builder.js' });
    vm.runInContext(old.bgFill, ctx, { filename: 'v158/bg-fill.js' });
    let res;
    try { res = await ctx.handleFillForm({ ...PROFILE, ...ai }, forAI, ''); }
    catch (e) { res = { error: e.message }; }
    // v1.58 showed this as an error and filled nothing more: score it that way.
    if (res && res.error) return { collected: fields.length, autoAnswered: Object.keys(elig).length, aiRan: true, aiError: res.error };
    aiRan = true;
    const map = {};
    aiFields.forEach(f => { const v = (res.data || {})[String(f.idx)]; if (v && v !== '__SKIP__') map[String(f.idx)] = v; });
    if (Object.keys(map).length) await page.evaluate(`applyFills(${JSON.stringify(map)})`);
  }
  return { collected: fields.length, autoAnswered: Object.keys(elig).length, aiRan };
}

// ── core (vendor/jaf-core) ───────────────────────────────────────────────────
const CORE = path.join(ROOT, 'vendor', 'jaf-core');
function corePage() {
  return ['page-collect.js', 'page-apply.js'].map(f => fs.readFileSync(path.join(CORE, f), 'utf8')).join('\n;\n') + '\n;true';
}

async function runCore(page) {
  const { JafFill } = require(path.join(CORE, 'fill.js'));
  const { RESUME_SLOT } = require(path.join(ROOT, 'profile-builder.js'));
  const ai = aiSettings();
  const ctx = ai ? worker(ai) : null;
  const local = (id) => id.slice(id.indexOf('::') + 2);
  const host = {
    async collect() {
      await page.evaluate(corePage());
      const r = await page.evaluate('JafPage.collect()');
      return [{ frame: 0, url: r.url, fields: r.fields.map(f => ({ ...f, id: '0::' + f.id })) }];
    },
    apply: (field, value, hint) => page.evaluate(`JafPage.apply(${JSON.stringify(local(field.id))}, ${JSON.stringify(value)}, ${JSON.stringify(hint || {})})`),
    read: (field) => page.evaluate(`JafPage.read(${JSON.stringify(local(field.id))})`),
    peek: (field) => page.evaluate(`JafPage.peekOptions(${JSON.stringify(local(field.id))})`),
    ai: ctx ? async (system, user) => (await ctx.handleEngineAI(system, user)).text : undefined
  };
  // The page's own URL is a local file; the ATS adapters key off the real one.
  // As if the posting had been grabbed (📋 Grab from Page): the page's own text.
  const jobDescription = await page.evaluate('document.body.innerText.slice(0, 6000)');
  const report = await JafFill.run(host, PROFILE, { resumeSlot: RESUME_SLOT, url: page.sourceUrl, jobDescription });
  return { collected: report.filled.length + report.needsYou.length + report.failed.length, autoAnswered: 0, aiRan: !!ctx, report };
}

module.exports = { runV158, runCore, aiSettings };
