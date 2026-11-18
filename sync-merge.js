// sync-merge.js — per-field merge for the singleton stores (the profiles row
// and the small encrypted blobs). Pure: no storage, no network.
//
// Loadable from both worlds, like resume-check.js:
//   service worker  →  importScripts('sync-merge.js')
//   extension pages →  <script src="sync-merge.js"></script>
//   node tests      →  require('./sync-merge.js')
//
// Each side is { data: {key: value}, times: {key: {t, del?}} }. The newer
// stamp wins per key, so two devices that edited different fields both keep
// their edit. A stamp with no value means the field was cleared or deleted on
// that side. A key with neither a value nor a stamp carries no information and
// never clears the other side's value. Stamps more than
// SKEW_MS ahead of this device's clock are treated as "now" — the same rule
// the server applies to job timestamps — so a device with a fast clock cannot
// pin a field forever.

(() => {
  if (globalThis.JafMerge) return;

  const SKEW_MS = 5 * 60 * 1000;
  const VERSION = 2;

  const present = (v) => v !== undefined && v !== null && v !== '';
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

  // Payload on the wire. Version 1 (every build before v1.55) was the bare
  // {key: value} object; it reads as data with no times.
  function pack(data, times) {
    return { __v: VERSION, data: data || {}, t: times || {} };
  }
  function unpack(obj) {
    if (obj && obj.__v === VERSION) return { data: obj.data || {}, times: obj.t || {}, versioned: true };
    return { data: obj || {}, times: {}, versioned: false };
  }

  function clampTime(t, now) {
    const n = Number(t) || 0;
    return n > now + SKEW_MS ? now : n;
  }

  // keys:     the keys this store owns (anything else is ignored)
  // tieRemote: on equal stamps (both unknown, i.e. data from before v1.55),
  //            take the remote value — the old "remote is newer and local is
  //            clean" rule decides this, so legacy data behaves as it did.
  function merge(keys, local, remote, { now = Date.now(), tieRemote = false } = {}) {
    const out = { data: {}, times: {}, setLocal: {}, removeLocal: [], remoteTimes: {}, pushNeeded: !remote.versioned, newest: 0 };
    for (const k of keys) {
      const lv = local.data[k], rv = remote.data[k];
      const lt = local.times[k] || null, rtRaw = remote.times[k] || null;
      const rt = rtRaw ? { ...rtRaw, t: clampTime(rtRaw.t, now) } : null;
      if (rt && rt.t > out.newest) out.newest = rt.t;
      const lInfo = present(lv) || !!lt;
      const rInfo = present(rv) || !!rt;
      if (!lInfo && !rInfo) continue;

      let winner;
      if (!rInfo) winner = 'local';
      else if (!lInfo) winner = 'remote';
      else {
        const a = lt?.t || 0, b = rt?.t || 0;
        winner = b > a ? 'remote' : a > b ? 'local' : (tieRemote ? 'remote' : 'local');
      }

      if (winner === 'remote') {
        if (rt) { out.times[k] = rt; out.remoteTimes[k] = rt; }
        if (!present(rv)) {
          if (present(lv)) out.removeLocal.push(k);
        } else {
          out.data[k] = rv;
          if (!same(lv, rv)) out.setLocal[k] = rv;
        }
      } else {
        if (lt) out.times[k] = lt;
        if (present(lv)) out.data[k] = lv;
        const differs = !same(present(lv) ? lv : null, present(rv) ? rv : null);
        if (differs || (lt && (!rt || rt.t !== lt.t))) out.pushNeeded = true;
      }
    }
    return out;
  }

  const api = { SKEW_MS, VERSION, pack, unpack, merge, clampTime, present };
  globalThis.JafMerge = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
