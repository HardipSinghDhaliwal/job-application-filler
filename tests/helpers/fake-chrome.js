// fake-chrome.js — just enough of the extension APIs to run the extension's
// own scripts in node: chrome.storage (local + session, callback and promise
// forms, onChanged), runtime, alarms, and no-op stubs for the rest.
//
//   const { makeContext, load } = require('./helpers/fake-chrome');
//   const ctx = makeContext({ local: { phone: '555' } });
//   load(ctx, 'storage.js', 'sync-settings.js');
//   ctx.JafStorage.set(...)

const vm = require('vm');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function makeArea(initial = {}, onChange) {
  const data = JSON.parse(JSON.stringify(initial));
  const pick = (keys) => {
    if (keys == null) return JSON.parse(JSON.stringify(data));
    if (typeof keys === 'string') keys = [keys];
    if (Array.isArray(keys)) {
      const out = {};
      for (const k of keys) if (k in data) out[k] = JSON.parse(JSON.stringify(data[k]));
      return out;
    }
    const out = {};
    for (const [k, def] of Object.entries(keys)) out[k] = k in data ? JSON.parse(JSON.stringify(data[k])) : def;
    return out;
  };
  const wrap = (fn) => (arg, cb) => {
    const result = fn(arg);
    if (typeof cb === 'function') { cb(result); return undefined; }
    return Promise.resolve(result);
  };
  return {
    _data: data,
    get: wrap(pick),
    set: wrap((patch) => {
      const changes = {};
      for (const [k, v] of Object.entries(patch || {})) {
        changes[k] = { oldValue: data[k], newValue: v };
        data[k] = JSON.parse(JSON.stringify(v === undefined ? null : v));
      }
      onChange(changes);
    }),
    remove: wrap((keys) => {
      const changes = {};
      for (const k of [].concat(keys)) { if (k in data) { changes[k] = { oldValue: data[k] }; delete data[k]; } }
      onChange(changes);
    }),
    clear: wrap(() => { for (const k of Object.keys(data)) delete data[k]; })
  };
}

function stub() {
  const noop = new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : noop),
    apply: () => Promise.resolve(undefined)
  });
  return noop;
}

function makeContext({ local = {}, session = {}, extra = {} } = {}) {
  const listeners = [];
  const fire = (area) => (changes) => { if (Object.keys(changes).length) listeners.forEach(l => l(changes, area)); };
  const messages = [];
  const chrome = {
    storage: {
      local: makeArea(local, fire('local')),
      session: makeArea(session, fire('session')),
      onChanged: { addListener: (l) => listeners.push(l), removeListener: () => {} }
    },
    runtime: {
      sendMessage: async (msg) => { messages.push(msg); return undefined; },
      onMessage: { addListener: () => {} },
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      getURL: (p) => 'chrome-extension://test/' + p,
      lastError: undefined
    },
    alarms: { create: () => {}, clear: () => {}, onAlarm: { addListener: () => {} } },
    permissions: { contains: async () => true, request: async () => true },
    sidePanel: stub(), action: stub(), tabs: stub(), scripting: stub(),
    identity: stub(), offscreen: stub(), webNavigation: stub(), debugger: stub()
  };
  const ctx = {
    console, chrome, setTimeout, clearTimeout, setInterval, clearInterval, URL, URLSearchParams,
    TextEncoder, TextDecoder, crypto: globalThis.crypto, atob, btoa, structuredClone,
    fetch: async () => { throw new Error('network disabled in tests'); },
    navigator: { userAgent: 'node' },
    _messages: messages,
    ...extra
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  ctx.importScripts = (...files) => load(ctx, ...files);
  vm.createContext(ctx);
  return ctx;
}

function load(ctx, ...files) {
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

// Run code inside the context and get the value of an expression back
// (top-level function declarations are context globals; let/const are not
// reachable from outside, so this is how a test reads them).
function evalIn(ctx, code) {
  return vm.runInContext(code, ctx);
}

module.exports = { makeContext, load, evalIn, ROOT };
