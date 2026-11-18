// tests/baseline/cdp.js — headless Chrome over the DevTools protocol, no
// dependencies (Node's built-in WebSocket). Used by the fill baseline only.
//
//   const browser = await launch();
//   const page = await browser.open('file:///…/form.html');
//   const v = await page.evaluate('document.title');
//   await browser.close();
//
// Pages get no network: every host name resolves to nothing, so a fixture
// can never reach a live site (file:// still loads).

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = process.env.CHROME_PATH || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  linux: '/usr/bin/google-chrome'
}[process.platform];

async function launch() {
  if (!CHROME || !fs.existsSync(CHROME)) throw new Error('Chrome not found; set CHROME_PATH');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaf-baseline-'));
  const proc = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--host-resolver-rules=MAP * ~NOTFOUND', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not start in 20 s')), 20000);
    proc.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error('Chrome exited with ' + code)); });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('DevTools socket failed')); });

  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
    } else {
      listeners.forEach(l => l(m));
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

  async function open(url) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const s = (method, params) => send(method, params, sessionId);
    await s('Page.enable');
    const loaded = new Promise((resolve) => {
      const l = (m) => {
        if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') { listeners.delete(l); resolve(); }
      };
      listeners.add(l);
    });
    await s('Page.navigate', { url });
    await loaded;
    async function evaluate(expression) {
      const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) {
        throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
      }
      return r.result.value;
    }
    return { evaluate, close: () => send('Target.closeTarget', { targetId }) };
  }

  async function close() {
    try { await send('Browser.close'); } catch (_) {}
    try { ws.close(); } catch (_) {}
    if (proc.exitCode === null) {
      const exited = new Promise(r => proc.once('exit', r));
      proc.kill();
      await Promise.race([exited, new Promise(r => setTimeout(r, 5000))]);
    }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }

  return { open, close };
}

module.exports = { launch };
