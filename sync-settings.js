// sync-settings.js — profile, settings and the usage log.
//
// One person editing from one machine at a time, so whole-row last-write-wins
// is correct and anything cleverer is wasted work. The one refinement that
// matters is the dirty flag: pull only when remote is newer AND local is clean.
// Without it an unpushed local edit is silently overwritten by a pull, which is
// the single most common way a naive sync loses someone's work.
//
// The usage log is a different shape entirely — immutable records, so the union
// of both devices is always right and no merge exists.

(() => {
  if (globalThis.JafSyncSettings) return;

  const PROFILE_TABLE = 'profiles';
  const USAGE_TABLE = 'usage_log';

  // The plaintext tier only. Sensitive fields live in the encrypted blob and
  // are handled by sync-secure.js — they must never reach this table.
  const plainKeys = () => [
    ...JafStorage.keysInGroup('profile'),
    ...JafStorage.keysInGroup('settings')
  ];

  // ── Read / write the local side ───────────────────────────────────────────
  async function readLocalProfile() {
    const keys = plainKeys();
    const stored = await JafStorage.get(keys);
    const data = {};
    for (const key of keys) {
      if (stored[key] !== undefined && stored[key] !== '') data[key] = stored[key];
    }
    return data;
  }

  async function writeLocalProfile(data) {
    const allowed = new Set(plainKeys());
    const patch = {};
    for (const [key, value] of Object.entries(data || {})) {
      // Ignore anything the server sends that is not a known plaintext key.
      // A compromised or stale row must not be able to write a credential.
      if (allowed.has(key)) patch[key] = value;
    }
    if (Object.keys(patch).length) await JafStorage.set(patch, { fromSync: true });
    return Object.keys(patch).length;
  }

  const isEmpty = (obj) => !obj || Object.keys(obj).length === 0;

  // Field-level differences, for the "show me what differs" chooser.
  function diffFields(local, remote) {
    const keys = [...new Set([...Object.keys(local || {}), ...Object.keys(remote || {})])];
    return keys
      .filter(k => JSON.stringify(local?.[k] ?? '') !== JSON.stringify(remote?.[k] ?? ''))
      .map(k => ({ key: k, local: local?.[k] ?? '', remote: remote?.[k] ?? '' }));
  }

  // ── Profile sync ──────────────────────────────────────────────────────────
  // resolve: 'auto' | 'local' | 'remote'
  //
  // Per field (sync-merge.js): each key keeps the newer edit, using the edit
  // times JafStorage records. The times travel inside the row's jsonb as
  // __fieldTimes, so no schema change; older builds ignore that key because
  // it is not in their allowed list.
  //
  // Returns { conflict: true, ... } only for data written before per-field
  // times existed: both sides differ, neither side has a time for those
  // fields, and both moved since the last sync. Nothing is overwritten until
  // the user chooses.
  const TIMES_KEY = '__fieldTimes';

  async function syncProfile({ resolve = 'auto' } = {}) {
    const user = await JafAuth.currentUser();
    if (!user?.id) return { skipped: 'signed-out' };

    const deviceId = await JafStorage.deviceId();
    // Snapshot first: an edit made after this point stays dirty for next tick.
    const snap = await JafStorage.dirtySnapshot();
    const keys = plainKeys();
    const local = await readLocalProfile();
    const localTimes = await JafStorage.getFieldTimes(keys);
    const rows = await JafApi.select(PROFILE_TABLE,
      `select=data,updated_at&user_id=eq.${user.id}&limit=1`);
    const remoteRow = rows?.[0] || null;
    const remoteAll = remoteRow?.data || null;
    const remoteTimes = (remoteAll && remoteAll[TIMES_KEY]) || {};
    const remote = remoteAll ? Object.fromEntries(Object.entries(remoteAll).filter(([k]) => k !== TIMES_KEY)) : null;

    const dirty = Boolean(snap.profile || snap.settings);

    const push = async (data, times) => {
      const stamp = new Date().toISOString();
      await JafApi.upsert(PROFILE_TABLE, {
        user_id: user.id, data: { ...data, [TIMES_KEY]: times || {} }, updated_at: stamp, device_id: deviceId
      }, 'user_id');
      // Record what we just wrote as "seen". Without this a device that has
      // only ever pushed reads its OWN upload back as a newer remote and
      // conflicts with itself on the next edit.
      await JafStorage.setMeta({ profilePulledAt: stamp });
      await JafStorage.clearDirty(['profile', 'settings'], snap);
      return { direction: 'push', fields: Object.keys(data).length };
    };

    const pull = async () => {
      const count = await writeLocalProfile(remote);
      await JafStorage.setFieldTimes(remoteTimes);
      await JafStorage.setMeta({ profilePulledAt: remoteRow.updated_at });
      await JafStorage.clearDirty(['profile', 'settings'], snap);
      return { direction: 'pull', fields: count };
    };

    if (resolve === 'local')  return push(local, localTimes);
    if (resolve === 'remote') return remote ? pull() : push(local, localTimes);

    // Nothing on the server yet, or nothing here: no conflict is possible.
    if (isEmpty(remote)) return isEmpty(local) ? { direction: 'none' } : push(local, localTimes);
    if (isEmpty(local))  return pull();

    const lastPulled = (await JafStorage.getMeta()).profilePulledAt;
    const remoteIsNew = !lastPulled || remoteRow.updated_at > lastPulled;

    // Legacy data only: differing fields with no edit time on either side,
    // and both sides moved. That is a real "which one?" — ask, never guess.
    const differences = diffFields(local, remote);
    const untimed = differences.filter(d => !localTimes[d.key] && !remoteTimes[d.key]);
    if (untimed.length && remoteIsNew && dirty) {
      return { conflict: true, differences: untimed, localCount: Object.keys(local).length,
               remoteCount: Object.keys(remote).length, remoteUpdatedAt: remoteRow.updated_at };
    }
    if (!differences.length && remoteAll[TIMES_KEY]) {
      await JafStorage.setMeta({ profilePulledAt: remoteRow.updated_at });
      await JafStorage.clearDirty(['profile', 'settings'], snap);
      return { direction: 'none' };
    }

    const m = JafMerge.merge(keys,
      { data: local, times: localTimes },
      { data: remote, times: remoteTimes, versioned: Boolean(remoteAll[TIMES_KEY]) },
      { tieRemote: remoteIsNew && !dirty });
    const taken = Object.keys(m.setLocal).length ? await writeLocalProfile(m.setLocal) : 0;
    if (m.removeLocal.length) await JafStorage.remove(m.removeLocal, { fromSync: true });
    await JafStorage.setFieldTimes(m.remoteTimes);
    if (m.newest) await JafStorage.observeStamp(m.newest);

    if (m.pushNeeded) {
      const r = await push(m.data, m.times);
      return { ...r, direction: taken ? 'merge' : 'push', pulledFields: taken };
    }
    await JafStorage.setMeta({ profilePulledAt: remoteRow.updated_at });
    await JafStorage.clearDirty(['profile', 'settings'], snap);
    return { direction: taken ? 'pull' : 'none', fields: taken };
  }

  // ── Usage log ─────────────────────────────────────────────────────────────
  // Append-only and immutable, so this is a union in both directions with no
  // conflict resolution at all. Syncs because the spend budget is evaluated
  // against it: left local, a daily cap of 500K tokens becomes 500K per machine.
  function usageId(record) {
    // Stable id from the record's own content, so re-pushing the same record
    // after a flaky connection is a no-op rather than a duplicate.
    const basis = `${record.ts}|${record.provider}|${record.model}|${record.feature}|${record.totalTokens}`;
    let hash = 0;
    for (let i = 0; i < basis.length; i++) hash = (hash * 31 + basis.charCodeAt(i)) | 0;
    return `${record.ts}_${(hash >>> 0).toString(36)}`;
  }

  async function syncUsage() {
    const user = await JafAuth.currentUser();
    if (!user?.id) return { skipped: 'signed-out' };

    const deviceId = await JafStorage.deviceId();
    const snap = await JafStorage.dirtySnapshot();
    const meta = await JafStorage.getMeta();
    const local = (await JafStorage.getValue('usageLog', [])) || [];

    // Push anything newer than the high-water mark.
    const cursor = meta.usageCursor ? Date.parse(meta.usageCursor) : 0;
    const fresh = local.filter(r => Number(r.ts) > cursor);
    if (fresh.length) {
      const rows = fresh.map(r => ({
        id: usageId(r), user_id: user.id,
        ts: new Date(Number(r.ts)).toISOString(),
        provider: r.provider || '', model: r.model || '', feature: r.feature || '',
        input_tokens: r.inputTokens | 0, output_tokens: r.outputTokens | 0,
        total_tokens: r.totalTokens | 0,
        cost_usd: Number.isFinite(r.costUsd) ? r.costUsd : null,
        usage_missing: Boolean(r.usageMissing), device_id: deviceId
      }));
      for (let i = 0; i < rows.length; i += 500) {
        await JafApi.insertIgnore(USAGE_TABLE, rows.slice(i, i + 500), 'user_id,id');
      }
    }

    // Pull the other device's records so the budget sees the real total.
    const since = meta.usagePulledAt || new Date(Date.now() - 180 * 86400000).toISOString();
    const remote = (await JafApi.select(USAGE_TABLE,
      `select=*&ts=gt.${encodeURIComponent(since)}&device_id=neq.${encodeURIComponent(deviceId)}&order=ts.asc&limit=5000`)) || [];

    if (remote.length) {
      const seen = new Set(local.map(usageId));
      const incoming = remote
        .map(r => ({
          ts: Date.parse(r.ts), provider: r.provider, model: r.model, feature: r.feature,
          inputTokens: r.input_tokens, outputTokens: r.output_tokens, totalTokens: r.total_tokens,
          costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
          usageMissing: r.usage_missing, remote: true
        }))
        .filter(r => !seen.has(usageId(r)));

      if (incoming.length) {
        // Same caps usage-tracking.js enforces, so a merged log cannot grow
        // past what the local store is sized for.
        const cutoff = Date.now() - 180 * 86400000;
        const merged = [...local, ...incoming]
          .filter(r => Number(r.ts) >= cutoff)
          .sort((a, b) => a.ts - b.ts)
          .slice(-5000);
        await JafStorage.set({ usageLog: merged }, { fromSync: true });
      }
    }

    const newestLocal = local.length ? Math.max(...local.map(r => Number(r.ts) || 0)) : 0;
    await JafStorage.setMeta({
      usageCursor: newestLocal ? new Date(newestLocal).toISOString() : meta.usageCursor,
      usagePulledAt: remote.length ? remote[remote.length - 1].ts : since
    });
    await JafStorage.clearDirty('usage', snap);

    return { pushed: fresh.length, pulled: remote.length };
  }

  globalThis.JafSyncSettings = {
    syncProfile, syncUsage, diffFields, readLocalProfile, writeLocalProfile, plainKeys, usageId
  };
})();
