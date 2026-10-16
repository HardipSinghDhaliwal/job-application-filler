// sync-api.js — thin PostgREST client.
//
// Every call carries the user's access token, so RLS scopes the result to their
// own rows. Nothing here decides what to sync; it only moves rows.

(() => {
  if (globalThis.JafApi) return;

  class OfflineError extends Error {
    constructor(message) { super(message); this.offline = true; }
  }

  async function request(path, { method = 'GET', body, headers = {} } = {}) {
    const cfg = await JafAuth.getConfig();
    if (!cfg) throw new Error('Cloud sync is not configured.');

    const token = await JafAuth.getAccessToken();
    if (!token) throw new Error('Not signed in.');

    let response;
    try {
      response = await fetch(`${cfg.url}/rest/v1${path}`, {
        method,
        headers: {
          apikey: cfg.anonKey,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...headers
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch (_) {
      throw new OfflineError('Sync server unreachable.');
    }

    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}

    if (!response.ok) {
      const error = new Error(json?.message || json?.hint || `Sync failed (HTTP ${response.status}).`);
      error.status = response.status;
      error.code = json?.code;
      error.details = json?.details;
      throw error;
    }
    return json;
  }

  const select = (table, query = '') => request(`/${table}?${query}`);

  // Upsert with merge-duplicates: re-pushing a row the server already has is an
  // update, not a 409. Every push in this codebase is idempotent for that
  // reason — a retry after a flaky connection must not double-write.
  const upsert = (table, rows, onConflict) =>
    request(`/${table}${onConflict ? `?on_conflict=${onConflict}` : ''}`, {
      method: 'POST',
      body: Array.isArray(rows) ? rows : [rows],
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' }
    });

  // Insert that tolerates an existing row without overwriting it. Used for the
  // append-only usage log, where re-pushing a record must be a no-op.
  const insertIgnore = (table, rows, onConflict) =>
    request(`/${table}${onConflict ? `?on_conflict=${onConflict}` : ''}`, {
      method: 'POST',
      body: Array.isArray(rows) ? rows : [rows],
      headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }
    });

  const patch = (table, query, values) =>
    request(`/${table}?${query}`, {
      method: 'PATCH',
      body: values,
      headers: { Prefer: 'return=representation' }
    });

  const remove = (table, query) => request(`/${table}?${query}`, { method: 'DELETE' });

  // PostgREST times out on very large bodies, and Supabase caps request size.
  // Chunking keeps a first sync of several hundred jobs from failing whole.
  async function upsertChunked(table, rows, onConflict, size = 200) {
    const out = [];
    for (let i = 0; i < rows.length; i += size) {
      out.push(...(await upsert(table, rows.slice(i, i + size), onConflict) || []));
    }
    return out;
  }

  globalThis.JafApi = { request, select, upsert, upsertChunked, insertIgnore, patch, remove, OfflineError };
})();
