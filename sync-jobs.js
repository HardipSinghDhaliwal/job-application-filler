// sync-jobs.js — job tracker sync.
//
// The tracker is the only genuinely additive store, and the only one where two
// devices can plausibly touch the same record before either has synced. The
// merge rules below are the whole design; everything else is transport.
//
//   1. Union by id. Two devices holding different jobs both keep everything.
//      There is no overwrite path for a list.
//   2. Ordinary fields: last-write-wins on updatedAt.
//   3. Status: resolved on statusChangedAt, which moves ONLY when status moves.
//      A stale device did not change the status, so its statusChangedAt is old
//      by definition and loses — even if it pushed a note edit five seconds ago.
//   4. Ties (equal, or within clock skew): higher rank wins.
//   5. Saved is a one-way door. A merge never resolves to Saved once either
//      side has left it. Every other backward move is allowed, because people
//      do correct mis-clicks and rank monotonicity would block that forever.
//   6. Same posting, two ids: the unique index on (user_id, url_key) rejects
//      the second insert. Earlier savedAt wins, the loser folds in and gets a
//      tombstone carrying merged_into.
//   7. Deletes are tombstones. A hard delete gets resurrected by any device
//      still holding the row.

(() => {
  if (globalThis.JafSyncJobs) return;

  const TABLE = 'jobs';
  const STATUSES = ['Saved', 'Applied', 'Interview', 'Offer', 'Rejected', 'Withdrawn'];

  // Rank encodes how much a state KNOWS, not how good the outcome is. Both
  // terminal states sit above Offer because Offer → Rejected (rescinded) and
  // Offer → Withdrawn (declined) happen, and the reverse does not.
  const RANK = { Saved: 0, Applied: 1, Interview: 2, Offer: 3, Rejected: 4, Withdrawn: 4 };
  const SKEW_MS = 2000;

  const ms = (value) => { const t = Date.parse(value || ''); return Number.isFinite(t) ? t : 0; };
  const rankOf = (status) => RANK[status] ?? 0;

  // ── Status resolution — rules 3, 4 and 5 ──────────────────────────────────
  function resolveStatus(a, b) {
    const at = ms(a.statusChangedAt), bt = ms(b.statusChangedAt);
    let winner;
    if (Math.abs(at - bt) <= SKEW_MS) {
      winner = rankOf(b.status) > rankOf(a.status) ? b : a;   // rule 4
    } else {
      winner = bt > at ? b : a;                                // rule 3
    }

    // Rule 5: never land back on Saved once either side has left it.
    if (winner.status === 'Saved') {
      const other = winner === a ? b : a;
      if (other.status !== 'Saved') {
        return { status: other.status, statusChangedAt: other.statusChangedAt, appliedAt: other.appliedAt };
      }
    }
    return {
      status: winner.status,
      statusChangedAt: winner.statusChangedAt,
      appliedAt: winner.appliedAt || (winner === a ? b.appliedAt : a.appliedAt) || ''
    };
  }

  // ── Row merge — rules 2, 3, 4, 5, 7 ───────────────────────────────────────
  function mergeRow(local, remote) {
    if (!local) return remote;
    if (!remote) return local;

    // Rule 7: a tombstone always wins over a live row. Whichever side deleted
    // it, the delete sticks.
    if (local.deletedAt || remote.deletedAt) {
      const base = ms(remote.updatedAt) > ms(local.updatedAt) ? remote : local;
      return { ...base, deletedAt: local.deletedAt || remote.deletedAt };
    }

    const newer = ms(remote.updatedAt) > ms(local.updatedAt) ? remote : local;
    const older = newer === remote ? local : remote;
    const status = resolveStatus(local, remote);

    return {
      ...newer,
      // Rule 2 with a nuance: a blank field on the newer side is absence, not
      // a deletion, so the older side's value survives. Losing a company name
      // because the other device never captured one would be a bad trade.
      title:    newer.title    || older.title    || '',
      company:  newer.company  || older.company  || '',
      location: newer.location || older.location || '',
      url:      newer.url      || older.url      || '',
      urlKey:   newer.urlKey   || older.urlKey   || '',
      notes:    newer.notes    || older.notes    || '',
      savedAt:  [local.savedAt, remote.savedAt].filter(Boolean).sort()[0] || newer.savedAt,
      ...status
    };
  }

  // ── Rule 6: same posting, two ids ─────────────────────────────────────────
  // Runs after the id-keyed union, so it only sees rows that survived it.
  function collapseByUrlKey(rows) {
    const byUrl = new Map();
    const out = [];
    const remapped = [];

    for (const row of rows) {
      if (row.deletedAt || !row.urlKey) { out.push(row); continue; }
      const seen = byUrl.get(row.urlKey);
      if (!seen) { byUrl.set(row.urlKey, row); out.push(row); continue; }

      // Earlier savedAt is canonical; the id that has been around longer is the
      // one the other device is more likely to already know about.
      const [keep, drop] = ms(seen.savedAt) <= ms(row.savedAt) || seen.savedAt <= row.savedAt
        ? [seen, row] : [row, seen];

      const merged = mergeRow(keep, { ...drop, id: keep.id });
      merged.id = keep.id;

      const index = out.indexOf(seen);
      if (index !== -1) out[index] = merged;
      byUrl.set(row.urlKey, merged);

      // The loser becomes a tombstone pointing at the survivor, so the device
      // holding the dead id can rewrite it on the next pull instead of showing
      // a row that no longer exists anywhere else.
      remapped.push({ ...drop, deletedAt: new Date().toISOString(), mergedInto: keep.id });
    }
    return { rows: out, remapped };
  }

  // ── Wire format ───────────────────────────────────────────────────────────
  const toRow = (job, userId, deviceId) => ({
    id: job.id,
    user_id: userId,
    url_key: job.urlKey || '',
    title: job.title || '',
    company: job.company || '',
    location: job.location || '',
    url: job.url || '',
    status: STATUSES.includes(job.status) ? job.status : 'Saved',
    saved_at: job.savedAt || null,
    applied_at: job.appliedAt || null,
    notes: job.notes || '',
    source: job.source || '',
    status_changed_at: job.statusChangedAt || job.updatedAt || new Date().toISOString(),
    updated_at: job.updatedAt || new Date().toISOString(),
    deleted_at: job.deletedAt || null,
    merged_into: job.mergedInto || null,
    device_id: deviceId
  });

  const fromRow = (row) => ({
    id: row.id,
    title: row.title || '',
    company: row.company || '',
    location: row.location || '',
    url: row.url || '',
    urlKey: row.url_key || '',
    status: STATUSES.includes(row.status) ? row.status : 'Saved',
    savedAt: row.saved_at || '',
    appliedAt: row.applied_at || '',
    notes: row.notes || '',
    source: row.source || '',
    statusChangedAt: row.status_changed_at || row.updated_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at || null,
    mergedInto: row.merged_into || null
  });

  // ── Local reads ───────────────────────────────────────────────────────────
  async function readLocal() {
    const live = await JafStorage.getValue('jobs', []);
    const d = await chrome.storage.local.get('jobTombstones');
    const stones = (Array.isArray(d.jobTombstones) ? d.jobTombstones : []).map(s => ({
      id: s.id, urlKey: s.urlKey || '', deletedAt: s.deletedAt,
      status: 'Saved', savedAt: '', appliedAt: '', title: '', company: '',
      location: '', url: '', notes: '', source: '',
      statusChangedAt: s.deletedAt, updatedAt: s.deletedAt
    }));
    return [...(Array.isArray(live) ? live : []), ...stones];
  }

  async function writeLocal(rows) {
    const live = rows.filter(r => !r.deletedAt);
    const stones = rows.filter(r => r.deletedAt)
      .map(r => ({ id: r.id, urlKey: r.urlKey || '', deletedAt: r.deletedAt, mergedInto: r.mergedInto || null }));
    // fromSync: this is the server's data coming back, not a user edit, so it
    // must not re-mark the group dirty and bounce straight back up again.
    await JafStorage.set({ jobs: live }, { fromSync: true });
    await chrome.storage.local.set({ jobTombstones: stones });
  }

  // ── Sync ──────────────────────────────────────────────────────────────────
  async function sync({ full = false } = {}) {
    const user = await JafAuth.currentUser();
    if (!user?.id) return { skipped: 'signed-out' };

    const deviceId = await JafStorage.deviceId();
    const snap = await JafStorage.dirtySnapshot();
    const meta = await JafStorage.getMeta();
    const since = full ? null : meta.jobsCursor;

    // 1. Pull. Delta by default; a device that has been away longer than the
    //    90-day tombstone window asks for everything instead, because deltas
    //    can no longer tell it what was deleted.
    const query = since
      ? `select=*&updated_at=gt.${encodeURIComponent(since)}&order=updated_at.asc`
      : `select=*&order=updated_at.asc`;
    const remoteRows = (await JafApi.select(TABLE, query)) || [];
    const remote = remoteRows.map(fromRow);

    // 2. Union by id, merging where both sides hold the same id.
    const local = await readLocal();
    const byId = new Map(local.map(j => [j.id, j]));
    for (const row of remote) {
      byId.set(row.id, mergeRow(byId.get(row.id), row));
    }

    // 3. Follow merged_into so a device holding a dead id adopts the survivor.
    for (const row of byId.values()) {
      if (row.mergedInto && byId.has(row.mergedInto)) byId.delete(row.id);
    }

    // 4. Collapse any same-posting duplicates the union let through.
    const { rows: merged, remapped } = collapseByUrlKey([...byId.values()]);
    const finalRows = [...merged, ...remapped];

    await writeLocal(finalRows);

    // 5. Push. Everything the server has not already confirmed at this exact
    //    updated_at, which after the merge above is the merged truth.
    const remoteStamp = new Map(remote.map(r => [r.id, r.updatedAt]));
    const toPush = finalRows.filter(r => remoteStamp.get(r.id) !== r.updatedAt);

    if (toPush.length) {
      try {
        await JafApi.upsertChunked(TABLE, toPush.map(j => toRow(j, user.id, deviceId)), 'user_id,id');
      } catch (error) {
        // 23505 is the url_key unique index firing: another device inserted the
        // same posting under a different id between our pull and our push.
        // Re-running the whole sync resolves it through rule 6 rather than
        // fighting the constraint.
        if (error.code === '23505' && !full) {
          await JafStorage.setMeta({ jobsCursor: null });
          return sync({ full: true });
        }
        throw error;
      }
    }

    // 6. Advance the cursor only after a clean push. A failed push leaves the
    //    cursor where it was so the next run retries rather than skipping.
    const newest = [...remote.map(r => r.updatedAt), ...toPush.map(r => r.updatedAt)]
      .filter(Boolean).sort().pop();
    if (newest) await JafStorage.setMeta({ jobsCursor: newest });
    await JafStorage.clearDirty('jobs', snap);

    return { pulled: remote.length, pushed: toPush.length, total: merged.filter(r => !r.deletedAt).length };
  }

  globalThis.JafSyncJobs = { sync, mergeRow, resolveStatus, collapseByUrlKey, toRow, fromRow, RANK, STATUSES };
})();
