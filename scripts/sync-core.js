// scripts/sync-core.js — copy the shared fill engine into vendor/jaf-core.
//
//   npm run sync-core                 copy from ../../Desktop/jaf-core (or $JAF_CORE)
//   node scripts/sync-core.js --verify   vendored files match MANIFEST.json
//
// The engine lives in its own repo (jaf-core) and is used by this extension
// and by JobBrowser. Both keep a copy under vendor/jaf-core with a manifest
// of SHA-256 hashes and the jaf-core commit they came from. npm run check
// runs --verify, so a hand edit to a vendored file fails the check: change
// jaf-core and sync instead.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DEST = path.join(ROOT, 'vendor', 'jaf-core');
const FILES = ['match.js', 'facts.js', 'rules.js', 'plan.js', 'ai.js', 'fill.js', 'page-collect.js', 'page-apply.js'];
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function verify() {
  const mf = path.join(DEST, 'MANIFEST.json');
  if (!fs.existsSync(mf)) return ['vendor/jaf-core/MANIFEST.json missing: run npm run sync-core'];
  const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
  const problems = [];
  for (const f of FILES) {
    const p = path.join(DEST, f);
    if (!fs.existsSync(p)) { problems.push(`vendor/jaf-core/${f} missing`); continue; }
    if (sha(fs.readFileSync(p)) !== manifest.files[f]) problems.push(`vendor/jaf-core/${f} differs from MANIFEST.json (edit jaf-core, then npm run sync-core)`);
  }
  return problems;
}

function sync() {
  const src = process.env.JAF_CORE || path.join(os.homedir(), 'Desktop', 'jaf-core');
  if (!fs.existsSync(path.join(src, 'src', 'fill.js'))) throw new Error(`jaf-core not found at ${src} (set JAF_CORE)`);
  let commit = 'unknown', dirty = false;
  try {
    commit = execFileSync('git', ['-C', src, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    dirty = execFileSync('git', ['-C', src, 'status', '--porcelain', 'src'], { encoding: 'utf8' }).trim() !== '';
  } catch (_) {}
  fs.mkdirSync(DEST, { recursive: true });
  const files = {};
  for (const f of FILES) {
    const buf = fs.readFileSync(path.join(src, 'src', f));
    fs.writeFileSync(path.join(DEST, f), buf);
    files[f] = sha(buf);
  }
  fs.writeFileSync(path.join(DEST, 'MANIFEST.json'), JSON.stringify({ source: 'jaf-core', commit: commit + (dirty ? '+uncommitted' : ''), files }, null, 2) + '\n');
  console.log(`vendor/jaf-core ← jaf-core ${commit.slice(0, 8)}${dirty ? ' (uncommitted changes)' : ''}`);
}

if (require.main === module) {
  if (process.argv.includes('--verify')) {
    const p = verify();
    if (p.length) { console.error(p.join('\n')); process.exit(1); }
    console.log('vendor/jaf-core matches its manifest');
  } else {
    sync();
  }
}

module.exports = { verify, FILES };
