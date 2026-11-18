// fake-server.js — an in-memory stand-in for the Supabase REST tables the
// sync code talks to (profiles, secure_blobs), plus fake JafAuth / JafCrypto.
// One server can be shared by several device contexts to test multi-device
// merges. Ciphertext is JSON with a marker (no real crypto in unit tests).

function makeServer() {
  const tables = { profiles: [], secure_blobs: [], crypto_meta: [] };
  const log = [];
  let clock = Date.parse('2026-11-17T10:00:00Z');
  const now = () => new Date(clock += 1000).toISOString();

  function filterRows(table, query) {
    const params = new URLSearchParams(query);
    let rows = tables[table].slice();
    for (const [k, v] of params) {
      if (['select', 'limit', 'order', 'on_conflict'].includes(k)) continue;
      const [op, ...rest] = v.split('.');
      const val = rest.join('.');
      if (op === 'eq') rows = rows.filter(r => String(r[k]) === val);
      if (op === 'in') {
        const set = new Set(val.replace(/^\(|\)$/g, '').split(',').map(x => x.replace(/^"|"$/g, '')));
        rows = rows.filter(r => set.has(String(r[k])));
      }
      if (op === 'like') {
        const re = new RegExp('^' + val.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
        rows = rows.filter(r => re.test(String(r[k])));
      }
    }
    const cols = params.get('select');
    if (cols && cols !== '*') rows = rows.map(r => Object.fromEntries(cols.split(',').map(c => [c, r[c]])));
    return rows;
  }

  function api(userId) {
    return {
      async select(table, query) {
        const rows = filterRows(table, query);
        log.push({ op: 'select', table, query, bytes: JSON.stringify(rows).length });
        return JSON.parse(JSON.stringify(rows));
      },
      async upsert(table, rows, onConflict) {
        for (const row of [].concat(rows)) {
          const keys = (onConflict || 'user_id').split(',');
          const copy = { ...JSON.parse(JSON.stringify(row)), updated_at: row.updated_at || now() };
          const i = tables[table].findIndex(r => keys.every(k => r[k] === copy[k]));
          if (i === -1) tables[table].push(copy); else tables[table][i] = copy;
          log.push({ op: 'upsert', table, name: copy.name, bytes: JSON.stringify(copy).length });
        }
        return [].concat(rows);
      },
      async remove(table, query) {
        const gone = new Set(filterRows(table, query.replace(/(^|&)select=[^&]*/, '')).map(r => JSON.stringify(r)));
        tables[table] = tables[table].filter(r => !gone.has(JSON.stringify(r)));
        log.push({ op: 'delete', table, query });
      },
      async insertIgnore() {},
      async upsertChunked(table, rows, onConflict) { return this.upsert(table, rows, onConflict); }
    };
  }

  return { tables, log, api, now };
}

// Wire a device context to the server.
function attach(ctx, server, userId = 'u1') {
  ctx.JafAuth = {
    currentUser: async () => ({ id: userId, email: 'test@example.com' }),
    isConfigured: async () => true,
    isSignedIn: async () => true
  };
  ctx.JafApi = server.api(userId);
  ctx.JafCrypto = {
    cachedKey: async () => 'test-key',
    encryptJson: async (_k, obj) => 'enc:' + JSON.stringify(obj),
    decryptJson: async (_k, text) => {
      if (!String(text).startsWith('enc:')) throw new Error('bad key');
      return JSON.parse(String(text).slice(4));
    }
  };
  return ctx;
}

module.exports = { makeServer, attach };
