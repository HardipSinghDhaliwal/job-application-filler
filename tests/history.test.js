// tailoredHistory: one writer (history.js), one rule — one entry per run.

const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeContext, load } = require('./helpers/fake-chrome');

function ctx() {
  const c = makeContext();
  load(c, 'storage.js', 'history.js');
  return c;
}
const hist = (c) => c.chrome.storage.local._data.tailoredHistory || [];
const run = (c, runId, extra = {}) => c.JafHistory.addHistoryEntry({ runId, company: 'Acme', jobTitle: 'IT Support', resumeText: 'x', ...extra });

test('the same run saved on Fill, Upload and Email is one entry (updated, same id)', async () => {
  const c = ctx();
  const first = await run(c, 'r1', { scoreAfter: 70 });
  await run(c, 'r1', { scoreAfter: 75 });
  await run(c, 'r1', { scoreAfter: 80 });
  assert.strictEqual(hist(c).length, 1);
  assert.strictEqual(hist(c)[0].id, first.id);
  assert.strictEqual(hist(c)[0].scoreAfter, 80);
});

test('a new run for the same job is a new entry; different instructions in one run are separate', async () => {
  const c = ctx();
  await run(c, 'r1');
  await run(c, 'r2');
  await run(c, 'r2', { instructionsHash: 'iabc' });
  assert.strictEqual(hist(c).length, 3);
  assert.strictEqual(hist(c)[0].runId, 'r2');
});

test('Smart Apply runs (fresh run id each) never merge with each other', async () => {
  const c = ctx();
  await run(c, c.JafHistory.newId());
  await run(c, c.JafHistory.newId());
  assert.strictEqual(hist(c).length, 2);
});

test('capped at 50, newest first, and queued for encrypted sync', async () => {
  const c = ctx();
  for (let i = 0; i < 55; i++) await run(c, 'r' + i);
  assert.strictEqual(hist(c).length, 50);
  assert.strictEqual(hist(c)[0].runId, 'r54');
  assert.ok((await c.JafStorage.getDirty()).has('secure:tailoredHistory'));
});

test('ids are unique even when created in the same millisecond', () => {
  const c = ctx();
  const ids = new Set(Array.from({ length: 200 }, () => c.JafHistory.newId()));
  assert.strictEqual(ids.size, 200);
});

test('no file writes tailoredHistory except history.js (and sync, which merges it)', () => {
  const root = path.join(__dirname, '..');
  const offenders = [];
  for (const f of fs.readdirSync(root).filter(f => f.endsWith('.js'))) {
    if (['history.js', 'storage.js'].includes(f) || f.startsWith('sync-')) continue;
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    if (/set\(\s*\{\s*tailoredHistory\b/.test(src)) offenders.push(f);
  }
  assert.deepStrictEqual(offenders, []);
});
