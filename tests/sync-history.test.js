// tailoredHistory sync: one encrypted row per run (sync-history.js).

const test = require('node:test');
const assert = require('assert');
const { makeContext, load } = require('./helpers/fake-chrome');
const { makeServer, attach } = require('./helpers/fake-server');

const FILES = ['storage.js', 'sync-merge.js', 'history.js', 'sync-history.js', 'sync-settings.js', 'sync-secure.js'];
function device(server, local = {}) {
  const ctx = makeContext({ local });
  attach(ctx, server);
  load(ctx, ...FILES);
  return ctx;
}
const store = (c) => c.chrome.storage.local._data;
const rows = (server, prefix) => server.tables.secure_blobs.filter(r => r.name.startsWith(prefix));

// A realistic entry: ~12 KB of LaTeX + ~2.5 KB cover letter.
let n = 0;
function entry(extra = {}) {
  n++;
  return { id: 'e' + String(n).padStart(3, '0'), runId: 'r' + n, company: 'Co ' + n, jobTitle: 'IT Support',
    date: `2026-10-${String((n % 28) + 1).padStart(2, '0')}`, scoreBefore: 60, scoreAfter: 80,
    resumeText: '\\documentclass{article}' + 'x'.repeat(12000), coverLetter: 'y'.repeat(2500), ...extra };
}
function legacyBlob(server, list) {
  server.tables.secure_blobs.push({ user_id: 'u1', name: 'tailoredHistory',
    ciphertext: 'enc:' + JSON.stringify({ tailoredHistory: list }), updated_at: server.now() });
}

test('migration: the old single blob becomes one row per entry + an index; the old blob is kept', async () => {
  const server = makeServer();
  const old = Array.from({ length: 30 }, () => entry());
  legacyBlob(server, old);
  const b = device(server);
  const r = await b.JafSyncSecure.sync();
  assert.strictEqual(r.history.migrated, true);
  assert.strictEqual(store(b).tailoredHistory.length, 30);
  assert.strictEqual(rows(server, 'th:e').length, 30);
  assert.ok(server.tables.secure_blobs.some(x => x.name === 'th:index'));
  assert.ok(server.tables.secure_blobs.some(x => x.name === 'tailoredHistory'), 'old blob still there');
  assert.ok(store(b).syncHistoryState.migratedAt);
});

test('payload: adding one run uploads one row + the index, not the whole history', async () => {
  const server = makeServer();
  const full = Array.from({ length: 50 }, () => entry());
  const legacyBytes = ('enc:' + JSON.stringify({ __v: 2, data: { tailoredHistory: full }, t: {} })).length;
  const a = device(server, { tailoredHistory: full });
  await a.JafSyncSecure.sync();
  server.log.length = 0;
  await a.JafHistory.addHistoryEntry(entry({ id: undefined, runId: 'new-run' }));
  await a.JafSyncSecure.sync();
  const up = server.log.filter(l => l.op === 'upsert');
  const upBytes = up.reduce((s, l) => s + l.bytes, 0);
  assert.deepStrictEqual(up.map(l => l.name.startsWith('th:index') ? 'index' : 'row'), ['row', 'index']);
  console.log(`      history push: before ${Math.round(legacyBytes / 1024)} KB (whole blob), after ${Math.round(upBytes / 1024)} KB (1 row + index)`);
  assert.ok(upBytes < legacyBytes / 10);
});

test('two devices: B receives only the entry A added, and A\'s deletion removes it on B', async () => {
  const server = makeServer();
  const a = device(server, { tailoredHistory: [entry(), entry()] });
  await a.JafSyncSecure.sync();
  const b = device(server);
  await b.JafSyncSecure.sync();
  assert.strictEqual(store(b).tailoredHistory.length, 2);

  const added = await a.JafHistory.addHistoryEntry(entry({ id: undefined, runId: 'x' }));
  await a.JafSyncSecure.sync();
  server.log.length = 0;
  await b.JafSyncSecure.sync();
  assert.strictEqual(store(b).tailoredHistory.length, 3);
  const fetched = server.log.filter(l => l.op === 'select' && /name=in/.test(l.query));
  assert.ok(fetched.every(l => decodeURIComponent(l.query).includes('th:index') || decodeURIComponent(l.query).includes('th:' + added.id)));

  // A deletes it (e.g. the user clears one entry)
  await a.JafStorage.set({ tailoredHistory: store(a).tailoredHistory.filter(e => e.id !== added.id) });
  await a.JafSyncSecure.sync();
  await b.JafSyncSecure.sync();
  assert.ok(!store(b).tailoredHistory.some(e => e.id === added.id), 'deleted on B');
  assert.ok(!server.tables.secure_blobs.some(x => x.name === 'th:' + added.id), 'row deleted');
});

test('interrupted migration: nothing is lost, the old blob stays, the next sync finishes it', async () => {
  const server = makeServer();
  legacyBlob(server, Array.from({ length: 10 }, () => entry()));
  const b = device(server);
  let calls = 0;
  const upsert = b.JafApi.upsert;
  b.JafApi.upsert = async (...args) => { if (++calls === 5) { const e = new Error('Sync server unreachable.'); e.offline = true; throw e; } return upsert(...args); };
  await assert.rejects(() => b.JafSyncSecure.sync());
  assert.ok(!store(b).syncHistoryState?.migratedAt, 'not marked migrated');
  assert.ok(server.tables.secure_blobs.some(x => x.name === 'tailoredHistory'));

  b.JafApi.upsert = upsert;
  const r = await b.JafSyncSecure.sync();
  assert.strictEqual(r.history.migrated, true);
  assert.strictEqual(rows(server, 'th:e').length, 10);
  assert.strictEqual(store(b).tailoredHistory.length, 10);
});

test('an older build that still writes the old blob: its new entries are merged in', async () => {
  const server = makeServer();
  const a = device(server, { tailoredHistory: [entry()] });
  await a.JafSyncSecure.sync();
  const fromOld = entry();
  const blob = server.tables.secure_blobs.find(x => x.name === 'tailoredHistory');
  if (blob) server.tables.secure_blobs.splice(server.tables.secure_blobs.indexOf(blob), 1);
  legacyBlob(server, [fromOld]);
  await a.JafSyncSecure.sync();
  assert.ok(store(a).tailoredHistory.some(e => e.id === fromOld.id));
});
