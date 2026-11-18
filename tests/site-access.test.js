// site-access.js: page access is asked for inside the click, and the page is
// never touched before the answer.

const test = require('node:test');
const assert = require('assert');
const { makeContext, load } = require('./helpers/fake-chrome');

function panel(answer) {
  class Element { constructor(id) { this.id = id; } closest() { return this; } }
  const listeners = [];
  const root = { addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }) };
  const ctx = makeContext({ extra: { Element } });
  const calls = { requested: [], executed: 0 };
  ctx.chrome.permissions.request = async (p) => { calls.requested.push(p); return answer; };
  ctx.chrome.tabs = { query: async () => [{ id: 7, url: 'https://boards.greenhouse.io/acme/jobs/1' }], sendMessage: async () => 'msg' };
  ctx.chrome.scripting = { executeScript: async () => { calls.executed++; return [{ result: 1 }]; } };
  load(ctx, 'site-access.js');
  ctx.JafSiteAccess.watchClicks(root);
  const click = (id) => listeners[0].fn({ target: new Element(id) });
  return { ctx, calls, click, listeners };
}

test('origin patterns: http(s) only, one per origin', () => {
  const { ctx } = panel(true);
  // JSON: the arrays come from the test's vm context (another realm).
  assert.strictEqual(JSON.stringify(ctx.JafSiteAccess.originPatterns(['https://a.com/x', 'https://a.com/y', 'chrome://extensions', 'http://b.org'])),
    JSON.stringify(['https://a.com/*', 'http://b.org/*']));
});

test('the click listener runs in the capture phase (before the button handler)', () => {
  const { listeners } = panel(true);
  assert.strictEqual(listeners[0].type, 'click');
  assert.strictEqual(listeners[0].capture, true);
});

test('Fill on a new site: access is requested for that origin, then the page is touched', async () => {
  const { ctx, calls, click } = panel(true);
  click('fillBtn');
  await ctx.jafExecuteScript({ target: { tabId: 7 }, func: () => 1 });
  assert.strictEqual(JSON.stringify(calls.requested[0]), JSON.stringify({ origins: ['https://boards.greenhouse.io/*'] }));
  assert.strictEqual(calls.executed, 1);
});

test('access denied: nothing is injected and the error says how to allow it', async () => {
  const { ctx, calls, click } = panel(false);
  click('fillBtn');
  await assert.rejects(() => ctx.jafExecuteScript({ target: { tabId: 7 }, func: () => 1 }), /Site access was not allowed/);
  await assert.rejects(() => ctx.jafTabMessage(7, { type: 'START_EASY_APPLY' }), /Site access was not allowed/);
  assert.strictEqual(calls.executed, 0);
});

test('buttons that never touch the page do not ask for anything', async () => {
  const { calls, click } = panel(true);
  click('tailorCopyBtn');
  assert.strictEqual(calls.requested.length, 0);
});
