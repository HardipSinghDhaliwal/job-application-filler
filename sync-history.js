// sync-history.js — tailoredHistory as one encrypted row per run.
//
// Before v1.57 the whole history (up to 50 tailored resumes, 400 KB–1 MB) was
// one encrypted blob, re-uploaded in full on every change. Now, in the same
// secure_blobs table (no schema change — the (user_id, name) key allows it):
//
//   th:<entryId>   one entry, encrypted
//   th:index       encrypted { __v: 1, entries: { id: { hash, date } },
//                              tombstones: { id: deletedAt } }
//
// A sync uploads only new or changed entries, plus the small index, and
// downloads only entries this device does not have. A deletion (or an entry
// pushed out by the 50 cap) becomes a dated tombstone in the index and its
// row is deleted; tombstones older than 90 days are pruned.
//
// Migration from the old 'tailoredHistory' blob runs once per account: its
// entries are merged into the local history, every entry is pushed as a row,
// the index is pushed last and read back to verify. Only then is the account
// marked migrated. The old blob is never deleted. An interrupted migration
// simply runs again (every push is an idempotent upsert). Entries an older
// build still writes to the old blob keep being merged in.
//
// Runs inside JafSyncSecure.sync (it needs the unlocked key). Local state:
// chrome.storage.local 'syncHistoryState' { synced: {id: hash}, migratedAt,
// indexSeenAt, legacySeenAt }.

(() => {
  if (globalThis.JafSyncHistory) return;

  const TABLE = 'secure_blobs';
  const PREFIX = 'th:';
  const INDEX = 'th:index';
  const LEGACY = 'tailoredHistory';
  const STATE_KEY = 'syncHistoryState';
  const TOMBSTONE_DAYS = 90;

  // Content hash of one entry (stable JSON, so key order does not matter).
  function entryHash(entry) {
    const str = JSON.stringify(entry, Object.keys(entry || {}).sort());
    let h = 0;
    for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36) + '_' + str.length;
  }

  const byNewest = (a, b) => (String(b.date || '') + b.id).localeCompare(String(a.date || '') + a.id);

  async function readState() {
    const d = await chrome.storage.local.get(STATE_KEY);
    return { synced: {}, ...(d[STATE_KEY] || {}) };
  }
  const writeState = (s) => chrome.storage.local.set({ [STATE_KEY]: s });

  async function fetchRows(user, names) {
    const out = [];
    for (let i = 0; i < names.length; i += 25) {
      const list = names.slice(i, i + 25).map(n => `"${n}"`).join(',');
      const rows = await JafApi.select(TABLE,
        `select=name,ciphertext,updated_at&user_id=eq.${user.id}&name=in.(${encodeURIComponent(list)})`);
      out.push(...(rows || []));
    }
    return out;
  }

  // listing: [{ name, updated_at }] for every secure_blobs row (no ciphertext).
  async function sync({ key, user, deviceId, listing, snap }) {
    const now = Date.now();
    const state = await readState();
    const rowsByName = new Map((listing || []).map(r => [r.name, r]));
    const indexRow = rowsByName.get(INDEX);
    const legacyRow = rowsByName.get(LEGACY);
    const stored = (await JafStorage.get('tailoredHistory')).tailoredHistory;
    const original = Array.isArray(stored) ? stored : [];
    let local = original.map(e => (e && e.id ? e : { ...e, id: JafHistory.newId() }));
    let localChanged = local.some((e, i) => e !== original[i]);
    const result = { pushed: 0, pulled: 0, deleted: 0, migrated: false, bytesUp: 0 };

    // ── Remote index ─────────────────────────────────────────────────────────
    let index = { __v: 1, entries: {}, tombstones: {} };
    if (indexRow) {
      const [row] = await fetchRows(user, [INDEX]);
      index = { ...index, ...(await JafCrypto.decryptJson(key, row.ciphertext)) };
      state.indexSeenAt = indexRow.updated_at;
    }

    // ── Old single blob: migration, and entries older builds still write ────
    const legacyNews = legacyRow && (!state.migratedAt || !state.legacySeenAt || legacyRow.updated_at > state.legacySeenAt);
    if (legacyNews) {
      const [row] = await fetchRows(user, [LEGACY]);
      const payload = JafMerge.unpack(await JafCrypto.decryptJson(key, row.ciphertext));
      const legacyList = Array.isArray(payload.data.tailoredHistory) ? payload.data.tailoredHistory : [];
      const have = new Set(local.map(e => e.id));
      for (const e of legacyList) {
        if (!e) continue;
        const entry = e.id ? e : { ...e, id: 'legacy' + entryHash(e) };
        if (have.has(entry.id) || index.tombstones[entry.id]) continue;
        local.push(entry); have.add(entry.id); localChanged = true;
      }
      state.legacySeenAt = legacyRow.updated_at;
    }

    // ── Local deletions since the last sync become tombstones ───────────────
    const localIds = new Set(local.map(e => e.id));
    for (const id of Object.keys(state.synced)) {
      if (!localIds.has(id) && !index.tombstones[id]) index.tombstones[id] = now;
    }

    // ── Remote tombstones remove local entries ──────────────────────────────
    const beforeLen = local.length;
    local = local.filter(e => !index.tombstones[e.id]);
    if (local.length !== beforeLen) localChanged = true;

    // ── Entries only the other devices have ─────────────────────────────────
    const missing = Object.keys(index.entries).filter(id => !localIds.has(id) && !index.tombstones[id]);
    if (missing.length) {
      for (const row of await fetchRows(user, missing.map(id => PREFIX + id))) {
        try {
          const entry = await JafCrypto.decryptJson(key, row.ciphertext);
          if (entry && entry.id && !index.tombstones[entry.id]) { local.push(entry); result.pulled++; localChanged = true; }
        } catch (_) { /* unreadable row: skipped, retried next sync */ }
      }
    }

    // ── Cap: newest 50; what falls off is a deletion everywhere ─────────────
    local.sort(byNewest);
    if (local.length > JafHistory.CAP) {
      for (const e of local.slice(JafHistory.CAP)) index.tombstones[e.id] = now;
      local = local.slice(0, JafHistory.CAP);
      localChanged = true;
    }

    // ── Push new or changed entries ─────────────────────────────────────────
    const stamp = new Date().toISOString();
    let indexChanged = !indexRow;
    for (const e of local) {
      const hash = entryHash(e);
      if (index.entries[e.id]?.hash === hash && rowsByName.has(PREFIX + e.id)) continue;
      const ciphertext = await JafCrypto.encryptJson(key, e);
      await JafApi.upsert(TABLE, { user_id: user.id, name: PREFIX + e.id, ciphertext, updated_at: stamp, device_id: deviceId }, 'user_id,name');
      result.pushed++; result.bytesUp += ciphertext.length;
      index.entries[e.id] = { hash, date: e.date || '' };
      indexChanged = true;
    }

    // ── Tombstoned rows are deleted; old tombstones pruned ──────────────────
    for (const id of Object.keys(index.tombstones)) {
      if (index.entries[id]) { delete index.entries[id]; indexChanged = true; }
      if (rowsByName.has(PREFIX + id)) {
        await JafApi.remove(TABLE, `user_id=eq.${user.id}&name=eq.${encodeURIComponent(PREFIX + id)}`);
        result.deleted++;
      }
      if (now - Number(index.tombstones[id]) > TOMBSTONE_DAYS * 86400000) { delete index.tombstones[id]; indexChanged = true; }
    }

    // ── Index last: rows first, so a reader never sees an entry with no row ─
    if (indexChanged) {
      const ciphertext = await JafCrypto.encryptJson(key, index);
      await JafApi.upsert(TABLE, { user_id: user.id, name: INDEX, ciphertext, updated_at: stamp, device_id: deviceId }, 'user_id,name');
      result.bytesUp += ciphertext.length;
      state.indexSeenAt = stamp;
    }

    // ── Verify the migration before marking it done ─────────────────────────
    if (!state.migratedAt && (legacyRow || local.length)) {
      const [row] = await fetchRows(user, [INDEX]);
      const check = row ? await JafCrypto.decryptJson(key, row.ciphertext) : null;
      const ok = check && local.every(e => check.entries?.[e.id]?.hash === entryHash(e));
      if (ok) { state.migratedAt = stamp; result.migrated = true; }
    }

    if (localChanged) await JafStorage.set({ tailoredHistory: local }, { fromSync: true });
    state.synced = Object.fromEntries(local.map(e => [e.id, entryHash(e)]));
    await writeState(state);
    await JafStorage.clearDirty('secure:tailoredHistory', snap);
    return result;
  }

  globalThis.JafSyncHistory = { sync, entryHash, PREFIX, INDEX, LEGACY };
})();
