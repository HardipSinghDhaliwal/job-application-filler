// autopilot-ui.js — dashboard logic for autopilot.html

const $ = id => document.getElementById(id);
function send(msg) { return new Promise(res => { try { chrome.runtime.sendMessage(msg, r => { void chrome.runtime.lastError; res(r); }); } catch (_) { res(undefined); } }); }
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('show'); setTimeout(() => el.classList.remove('show'), 2200); }
function fmtTime(ts) { if (!ts) return ''; const d = new Date(ts); return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
function scoreColor(s) { if (s == null) return '#e5e7eb'; if (s >= 82) return '#dcfce7'; if (s >= 65) return '#fef9c3'; return '#fee2e2'; }
function scoreText(s) { if (s == null) return '#6b7280'; if (s >= 82) return '#166534'; if (s >= 65) return '#854d0e'; return '#991b1b'; }

let CONFIG = null;

async function refresh() {
  const r = await send({ type: 'AUTOPILOT_GET_STATE' });
  if (!r || r.error) { $('statusLine').textContent = 'Error: ' + (r?.error || 'no response'); return; }
  CONFIG = r.config;
  renderConfig(r.config);
  renderState(r.state, r.config, r.queue);
  renderQueue(r.queue || []);
  renderLog();
}

function renderConfig(c) {
  $('enabledSwitch').checked = !!c.enabled;
  $('killSwitch').checked = !!c.killSwitch;
  $('autoSubmit').value = String(!!c.autoSubmit);
  $('autoSubmitThreshold').value = c.autoSubmitThreshold;
  $('minScoreToQueue').value = c.minScoreToQueue;
  $('dailyCap').value = c.dailyCap;
  $('cycleMinutes').value = c.cycleMinutes;
  $('ghostJobFilter').value = String(!!c.ghostJobFilter);
}

function renderState(st, c, queue) {
  const q = queue || [];
  const ready = q.filter(j => j.status === 'ready').length;
  const submitted = q.filter(j => j.status === 'submitted').length;
  const ghost = q.filter(j => j.ghostFlag?.isGhost).length;
  $('stReady').textContent = ready;
  $('stSubmitted').textContent = submitted;
  $('stGhost').textContent = ghost;
  $('stToday').textContent = st.submittedToday || 0;
  $('stCap').textContent = c.dailyCap;
  const bits = [];
  bits.push(c.enabled ? '🟢 On' : '⚪ Off');
  bits.push(c.autoSubmit ? `auto-submit ≥ ${c.autoSubmitThreshold}` : 'review mode (no auto-submit)');
  if (st.lastRun) bits.push('last run ' + fmtTime(st.lastRun));
  if (st.running) bits.push('running…');
  if (st.lastError) bits.push('⚠️ ' + st.lastError);
  if (c.killSwitch) bits.push('🛑 KILL SWITCH ON');
  $('statusLine').textContent = bits.join(' · ');
}

function renderQueue(q) {
  const body = $('queueBody');
  const ordered = [...q].sort((a, b) => (b.score || 0) - (a.score || 0));
  if (!ordered.length) { $('queueEmpty').style.display = 'block'; $('queueTable').style.display = 'none'; return; }
  $('queueEmpty').style.display = 'none';
  $('queueTable').style.display = 'table';
  body.innerHTML = '';
  for (const j of ordered) {
    const tr = document.createElement('tr');
    const statusBadge = j.ghostFlag?.isGhost
      ? `<span class="badge b-ghost" title="${(j.ghostFlag.reasons || []).join('; ')}">👻 ghost</span>`
      : `<span class="badge b-${j.status}">${j.status}</span>`;
    tr.innerHTML = `
      <td><span class="score-pill" style="background:${scoreColor(j.score)};color:${scoreText(j.score)}">${j.score ?? '—'}</span></td>
      <td>${j.url ? `<a href="${j.url}" target="_blank" rel="noopener">${escapeHtml(j.title)}</a>` : escapeHtml(j.title)}<div class="muted">${j.source}</div></td>
      <td>${escapeHtml(j.company)}</td>
      <td>${escapeHtml(j.location || '')}</td>
      <td>${statusBadge}</td>
      <td></td>`;
    const actions = tr.lastElementChild;
    if (j.status === 'ready') {
      const submit = mkBtn('🚀 Submit', 'btn-green', async () => {
        submit.disabled = true; submit.textContent = 'Submitting…';
        const r = await send({ type: 'AUTOPILOT_SUBMIT_ONE', jobId: j.id });
        if (r?.result?.blocked) toast('Blocked: ' + r.result.blocked);
        else if (r?.result?.status?.startsWith('submitted')) toast('Submitted ✓');
        else toast('Could not submit: ' + (r?.result?.error || r?.error || 'unknown'));
        refresh();
      });
      actions.appendChild(submit);
    }
    const rm = mkBtn('✖', 'btn-ghost', async () => { await send({ type: 'AUTOPILOT_REMOVE_JOB', jobId: j.id }); refresh(); });
    rm.title = 'Remove from queue';
    actions.appendChild(rm);
    body.appendChild(tr);
  }
}

function mkBtn(text, cls, on) { const b = document.createElement('button'); b.className = `btn ${cls} btn-sm`; b.style.marginRight = '5px'; b.textContent = text; b.onclick = on; return b; }
function escapeHtml(s) { return (s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

async function renderLog() {
  const { autopilotLog } = await new Promise(r => chrome.storage.local.get('autopilotLog', r));
  const box = $('logBox');
  if (!autopilotLog || !autopilotLog.length) { box.innerHTML = '<div class="muted">No activity yet.</div>'; return; }
  box.innerHTML = autopilotLog.slice(0, 60).map(e => `<div class="logrow"><span class="t">${fmtTime(e.t)}</span><span>${escapeHtml(e.msg)}</span></div>`).join('');
}

function collectConfig() {
  return {
    sources: ['jobright'],
    autoSubmit: $('autoSubmit').value === 'true',
    autoSubmitThreshold: clampNum($('autoSubmitThreshold').value, 0, 100, 82),
    minScoreToQueue: clampNum($('minScoreToQueue').value, 0, 100, 0),
    dailyCap: clampNum($('dailyCap').value, 1, 100, 10),
    cycleMinutes: clampNum($('cycleMinutes').value, 15, 1440, 60),
    ghostJobFilter: $('ghostJobFilter').value === 'true'
  };
}
function clampNum(v, lo, hi, def) { const n = parseInt(v); if (isNaN(n)) return def; return Math.max(lo, Math.min(hi, n)); }

// ── Event wiring ────────────────────────────────────────────────────────────
$('saveBtn').onclick = async () => {
  const patch = collectConfig();
  const r = await send({ type: 'AUTOPILOT_SET_CONFIG', patch });
  if (r?.error) { $('saveMsg').textContent = 'Error: ' + r.error; return; }
  $('saveMsg').textContent = 'Saved ✓'; setTimeout(() => $('saveMsg').textContent = '', 2000);
  refresh();
};

$('enabledSwitch').onchange = async e => {
  await send({ type: 'AUTOPILOT_SET_CONFIG', patch: { enabled: e.target.checked } });
  toast(e.target.checked ? 'Autopilot ON' : 'Autopilot off');
  refresh();
};

$('killSwitch').onchange = async e => {
  await send({ type: 'AUTOPILOT_SET_CONFIG', patch: { killSwitch: e.target.checked } });
  toast(e.target.checked ? '🛑 Kill switch ON — submits blocked' : 'Kill switch off');
  refresh();
};

$('runNowBtn').onclick = async () => {
  const btn = $('runNowBtn'); btn.disabled = true; btn.textContent = '⏳ Running…';
  const r = await send({ type: 'AUTOPILOT_RUN_CYCLE', force: true });
  btn.disabled = false; btn.textContent = '▶ Run cycle now';
  if (r?.error) toast('Error: ' + r.error);
  else if (r?.summary?.skipped) toast('Skipped: ' + r.summary.skipped + (r.summary.skipped === 'killSwitch' ? ' (turn off kill switch)' : ''));
  else if (r?.summary) { const s = r.summary; toast(`Found ${s.discovered ?? 0}, queued ${s.queued ?? 0}, submitted ${s.autoSubmitted ?? 0}`); }
  else toast('No response — reload the extension.');
  refresh();
};

$('approveAllBtn').onclick = async () => {
  const r = await send({ type: 'AUTOPILOT_GET_STATE' });
  const ready = (r.queue || []).filter(j => j.status === 'ready');
  if (!ready.length) { toast('Nothing ready to submit.'); return; }
  if (!confirm(`Submit all ${ready.length} ready application(s) now? This sends real applications.`)) return;
  const btn = $('approveAllBtn'); btn.disabled = true;
  let ok = 0, blocked = 0;
  for (const j of ready.sort((a, b) => (b.score || 0) - (a.score || 0))) {
    const res = await send({ type: 'AUTOPILOT_SUBMIT_ONE', jobId: j.id });
    if (res?.result?.status?.startsWith('submitted')) ok++;
    else if (res?.result?.blocked) { blocked++; if (res.result.blocked === 'daily-cap' || res.result.blocked === 'killSwitch') break; }
    refresh();
  }
  btn.disabled = false;
  toast(`Submitted ${ok}${blocked ? `, ${blocked} blocked` : ''}`);
  refresh();
};

$('clearQueueBtn').onclick = async () => { if (confirm('Clear the entire queue?')) { await send({ type: 'AUTOPILOT_CLEAR_QUEUE' }); refresh(); } };
$('trackerLink').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('tracker.html') });

refresh();
setInterval(refresh, 8000);
