// scripts/check.js — "is the extension still loadable?" without Chrome.
//   npm run check
// 1. node --check on every .js file (syntax)
// 2. manifest.json parses
// 3. every file the extension loads exists: manifest paths, <script src> in
//    each HTML page, and the worker's importScripts list
// 4. vendor/jaf-core matches its manifest (scripts/sync-core.js)
// Exit code 1 on any failure.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SKIP = new Set(['node_modules', '.git', 'vendor']);
const problems = [];

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(ROOT, p);
const files = walk(ROOT);

// 1. syntax
const js = files.filter(f => f.endsWith('.js'));
for (const f of js) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { problems.push(`syntax: ${rel(f)}\n${String(e.stderr).trim()}`); }
}

// 2. manifest
let manifest = null;
try { manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')); }
catch (e) { problems.push('manifest.json does not parse: ' + e.message); }

// 3. referenced files exist
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const need = (p, from) => { if (!exists(p)) problems.push(`missing: ${p} (referenced by ${from})`); };
if (manifest) {
  need(manifest.background.service_worker, 'manifest background');
  need(manifest.options_page, 'manifest options_page');
  need(manifest.side_panel.default_path, 'manifest side_panel');
  Object.values(manifest.icons || {}).forEach(p => need(p, 'manifest icons'));
  (manifest.content_scripts || []).forEach(c => (c.js || []).forEach(p => need(p, 'manifest content_scripts')));
  (manifest.web_accessible_resources || []).forEach(w => (w.resources || []).forEach(p => need(p, 'manifest web_accessible_resources')));
}
// Saved job-site pages (tests/fixtures) are test data, not extension pages.
const FIXTURES = path.join(ROOT, 'tests', 'fixtures') + path.sep;
for (const html of files.filter(f => f.endsWith('.html') && !f.startsWith(FIXTURES))) {
  const src = fs.readFileSync(html, 'utf8');
  for (const m of src.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) {
    if (/^https?:/.test(m[1])) continue;
    need(path.join(path.dirname(rel(html)), m[1]), rel(html));
  }
}
const bg = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
const imports = (bg.match(/importScripts\(([\s\S]*?)\)/) || [])[1] || '';
for (const m of imports.matchAll(/'([^']+)'/g)) need(m[1], 'background.js importScripts');

// 4. the shared engine copy
problems.push(...require('./sync-core').verify());

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n✖ ${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`✔ ${js.length} JS files pass node --check; manifest parses; every referenced file exists; vendor/jaf-core matches its manifest`);
