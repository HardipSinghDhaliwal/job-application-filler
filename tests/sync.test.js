// Sync: dirty marking, per-field merge, per-blob secure sync, deletions.
// No network: tests/helpers/fake-server.js stands in for Supabase.

const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { makeContext, load } = require('./helpers/fake-chrome');
const { makeServer, attach } = require('./helpers/fake-server');
const M = require('../sync-merge.js');

const SYNC_FILES = ['storage.js', 'sync-merge.js', 'sync-settings.js', 'sync-secure.js'];

function device(server, local = {}) {
  const ctx = makeContext({ local });
  attach(ctx, server);
  load(ctx, ...SYNC_FILES);
  return ctx;
}
const store = (ctx) => ctx.chrome.storage.local._data;

// ── Dirty marking ───────────────────────────────────────────────────────────
test('a Settings write of a SYNC field marks profile dirty and stamps the field', async () => {
  const ctx = device(makeServer(), { phone: '555-0100' });
  await ctx.JafStorage.set({ phone: '555-0199' });
  const dirty = await ctx.JafStorage.getDirty();
  assert.ok(dirty.has('profile'));
  assert.ok(store(ctx).syncT_phone && store(ctx).syncT_phone.t > 0);
});

test('an unchanged value (Save button rewriting every field) marks nothing', async () => {
  const ctx = device(makeServer(), { phone: '555-0100', county: '' });
  await ctx.JafStorage.set({ phone: '555-0100', county: '' });
  assert.strictEqual((await ctx.JafStorage.getDirty()).size, 0);
  assert.strictEqual(store(ctx).syncT_county, undefined);
});

test('DEVICE keys (API keys) are never marked dirty', async () => {
  const ctx = device(makeServer());
  await ctx.JafStorage.set({ apiKey: 'test-not-a-real-key', gmailAccounts: [{ email: 'a@b.c' }] });
  assert.strictEqual((await ctx.JafStorage.getDirty()).size, 0);
});

test('ENCRYPT keys mark only their own blob', async () => {
  const ctx = device(makeServer());
  await ctx.JafStorage.set({ resumeFacts: 'Q: x A: y' });
  assert.deepStrictEqual([...(await ctx.JafStorage.getDirty())], ['secure:resume']);
});

test('options.js has no raw chrome.storage writes left (only the fallback helpers)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'options.js'), 'utf8');
  const raw = src.split('\n').filter(l => /chrome\.storage\.local\.(set|remove)\(/.test(l));
  assert.strictEqual(raw.length, 2, raw.join('\n'));
  assert.ok(raw.every(l => /^const (save|drop) = /.test(l)));
});

test('an edit made while a push is in flight stays dirty', async () => {
  const ctx = device(makeServer(), { phone: '1' });
  await ctx.JafStorage.set({ phone: '2' });
  const snap = await ctx.JafStorage.dirtySnapshot();
  await ctx.JafStorage.set({ phone: '3' });          // during the push
  await ctx.JafStorage.clearDirty(['profile', 'settings'], snap);
  assert.ok((await ctx.JafStorage.getDirty()).has('profile'));
});

test('legacy syncMeta.dirty marks are carried over', async () => {
  const ctx = device(makeServer(), { syncMeta: { dirty: ['profile', 'secure'] } });
  const dirty = await ctx.JafStorage.getDirty();
  assert.ok(dirty.has('profile') && dirty.has('secure:pii') && dirty.has('secure:pdf'));
  assert.strictEqual(store(ctx).syncMeta.dirty, undefined);
});

// ── Profile: the real case + two devices ────────────────────────────────────
test('TEST 1: phone changed in Settings → dirty has profile → pushed row has the new phone', async () => {
  const server = makeServer();
  const a = device(server, { fullName: 'Test Person', phone: '555-0100', city: 'Fresno' });
  await a.JafSyncSettings.syncProfile();                       // first push
  await a.JafStorage.set({ phone: '555-0199' });               // the Settings edit
  assert.ok((await a.JafStorage.getDirty()).has('profile'));
  const r = await a.JafSyncSettings.syncProfile();
  assert.strictEqual(r.direction, 'push');
  const row = server.tables.profiles[0];
  assert.strictEqual(row.data.phone, '555-0199');
  assert.ok(row.data.__fieldTimes.phone.t > 0);
  assert.strictEqual((await a.JafStorage.getDirty()).has('profile'), false);
});

test('two devices edit different fields offline, then both sync: both edits survive', async () => {
  const server = makeServer();
  const a = device(server, { fullName: 'Test Person', phone: '555-0100', city: 'Fresno' });
  await a.JafSyncSettings.syncProfile();
  const b = device(server);
  await b.JafSyncSettings.syncProfile();                       // B pulls the profile
  assert.strictEqual(store(b).phone, '555-0100');

  await a.JafStorage.set({ phone: '555-0199' });               // offline on A
  await b.JafStorage.set({ city: 'Clovis' });                  // offline on B
  await a.JafSyncSettings.syncProfile();
  const rb = await b.JafSyncSettings.syncProfile();
  assert.notStrictEqual(rb.conflict, true);
  await a.JafSyncSettings.syncProfile();

  for (const d of [a, b]) {
    assert.strictEqual(store(d).phone, '555-0199');
    assert.strictEqual(store(d).city, 'Clovis');
  }
  assert.strictEqual(server.tables.profiles[0].data.phone, '555-0199');
  assert.strictEqual(server.tables.profiles[0].data.city, 'Clovis');
});

test('same field edited on both: the later edit wins; a cleared field stays cleared', async () => {
  const server = makeServer();
  const a = device(server, { phone: '1', county: 'Fresno' });
  await a.JafSyncSettings.syncProfile();
  const b = device(server);
  await b.JafSyncSettings.syncProfile();
  await a.JafStorage.set({ phone: 'A' });
  await new Promise(r => setTimeout(r, 5));
  await b.JafStorage.set({ phone: 'B', county: '' });
  await a.JafSyncSettings.syncProfile();
  await b.JafSyncSettings.syncProfile();
  await a.JafSyncSettings.syncProfile();
  assert.strictEqual(store(a).phone, 'B');
  assert.ok(!store(a).county, 'cleared on B, so cleared on A');
});

test('clock skew: a stamp far in the future is treated as now', () => {
  const now = Date.parse('2026-11-17T10:00:00Z');
  const local = { data: { phone: 'local' }, times: { phone: { t: now - 1000 } } };
  const remote = { data: { phone: 'fast-clock' }, times: { phone: { t: now + 3600e3 } }, versioned: true };
  const m = M.merge(['phone'], local, remote, { now });
  assert.strictEqual(m.data.phone, 'fast-clock');               // still newer than the local edit…
  assert.strictEqual(m.times.phone.t, now);                     // …but pinned to now, not an hour ahead
  const later = { data: { phone: 'later' }, times: { phone: { t: now + 1 } } };
  assert.strictEqual(M.merge(['phone'], later, { data: m.data, times: m.times, versioned: true }, { now }).data.phone, 'later');
});

test('a key with no value and no stamp never clears the other side', () => {
  const m = M.merge(['city'], { data: {}, times: {} }, { data: { city: 'Fresno' }, times: {}, versioned: true }, { tieRemote: false });
  assert.strictEqual(m.data.city, 'Fresno');
});

// ── Secure blobs ────────────────────────────────────────────────────────────
test('secure: a Resume Facts edit on B does not overwrite EEO answers changed on A', async () => {
  const server = makeServer();
  const a = device(server, { race: 'Asian', resumeFacts: 'old' });
  await a.JafSyncSecure.sync();
  const b = device(server);
  await b.JafSyncSecure.sync();
  assert.strictEqual(store(b).race, 'Asian');

  await a.JafStorage.set({ race: 'Decline to self-identify' });
  await b.JafStorage.set({ resumeFacts: 'new facts' });
  await a.JafSyncSecure.sync();
  await b.JafSyncSecure.sync();
  await a.JafSyncSecure.sync();
  for (const d of [a, b]) {
    assert.strictEqual(store(d).race, 'Decline to self-identify');
    assert.strictEqual(store(d).resumeFacts, 'new facts');
  }
});

test('secure: only dirty or changed blobs are uploaded (the PDF is not re-sent for a facts edit)', async () => {
  const server = makeServer();
  const a = device(server, { pdfBase64: 'X'.repeat(50000), pdfName: 'r.pdf', resumeFacts: 'a' });
  await a.JafSyncSecure.sync();
  server.log.length = 0;
  await a.JafStorage.set({ resumeFacts: 'b' });
  await a.JafSyncSecure.sync();
  const uploads = server.log.filter(l => l.op === 'upsert').map(l => l.name);
  assert.deepStrictEqual(uploads, ['resume']);
  const downloaded = server.log.filter(l => l.op === 'select').reduce((n, l) => n + l.bytes, 0);
  assert.ok(downloaded < 5000, `downloaded ${downloaded} bytes, the 50 KB PDF must not come down`);
});

test('secure: removing the PDF on A removes it on B (it does not come back)', async () => {
  const server = makeServer();
  const a = device(server, { pdfBase64: 'PDFDATA', pdfName: 'r.pdf' });
  await a.JafSyncSecure.sync();
  const b = device(server);
  await b.JafSyncSecure.sync();
  assert.strictEqual(store(b).pdfBase64, 'PDFDATA');

  await a.JafStorage.remove(['pdfBase64', 'pdfName']);
  await a.JafSyncSecure.sync();
  await b.JafSyncSecure.sync();
  await a.JafSyncSecure.sync();
  assert.strictEqual(store(a).pdfBase64, undefined, 'stays deleted on A');
  assert.strictEqual(store(b).pdfBase64, undefined, 'deleted on B');
});

test('secure: a v1 blob (bare object, from older builds) is read and upgraded', async () => {
  const server = makeServer();
  server.tables.secure_blobs.push({ user_id: 'u1', name: 'pii', ciphertext: 'enc:' + JSON.stringify({ gender: 'Male' }), updated_at: server.now() });
  const b = device(server);
  await b.JafSyncSecure.sync();
  assert.strictEqual(store(b).gender, 'Male');
});
