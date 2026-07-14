// jobright-apply.js — "JobRight Auto-Apply" controls on the Settings page.
// Kept separate from options.js so the main settings logic is untouched.

(function () {
  const openBtn = document.getElementById('jrOpenBtn');
  const applyBtn = document.getElementById('jrApplyBtn');
  const limitEl = document.getElementById('jrLimit');
  const autoEl = document.getElementById('jrAutoSubmit');
  const statusEl = document.getElementById('jrStatus');
  if (!openBtn || !applyBtn) return;

  const send = msg => new Promise(res => { try { chrome.runtime.sendMessage(msg, r => { void chrome.runtime.lastError; res(r); }); } catch (_) { res(undefined); } });
  const setStatus = t => { statusEl.textContent = t; };
  const appendStatus = t => { statusEl.textContent = (statusEl.textContent ? statusEl.textContent + '\n' : '') + t; };

  openBtn.addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://jobright.ai/jobs' });
    setStatus('Opened JobRight. Sign in, go to your Recommended jobs, scroll to load a batch, then come back and click "Apply using JobRight".');
  });

  applyBtn.addEventListener('click', async () => {
    const limit = Math.max(1, Math.min(25, parseInt(limitEl.value) || 5));
    const autoSubmit = !!autoEl.checked;
    applyBtn.disabled = true;
    openBtn.disabled = true;
    setStatus('Reading your JobRight recommended jobs…');

    const list = await send({ type: 'JOBRIGHT_LIST' });
    if (!list || list.error) {
      setStatus('⚠️ ' + (list?.error || 'No response. Reload the extension and try again.'));
      applyBtn.disabled = false; openBtn.disabled = false;
      return;
    }
    const jobs = (list.jobs || []).slice(0, limit);
    if (!jobs.length) {
      setStatus('No jobs found on the JobRight page. Make sure your Recommended list is open and you have scrolled to load cards.');
      applyBtn.disabled = false; openBtn.disabled = false;
      return;
    }

    setStatus(`Found ${list.jobs.length} job(s). Working through the first ${jobs.length}…`);
    let submitted = 0, filled = 0, failed = 0;

    for (let i = 0; i < jobs.length; i++) {
      const j = jobs[i];
      appendStatus(`\n${i + 1}/${jobs.length} — ${j.title}${j.company ? ' @ ' + j.company : ''}: applying…`);
      const r = await send({ type: 'JOBRIGHT_APPLY_ONE', job: j, autoSubmit });
      if (r?.status === 'submitted') { submitted++; appendStatus(`   ✅ submitted`); }
      else if (r?.status === 'filled_ready') { filled++; appendStatus(`   📝 filled — review the open tab and click submit`); }
      else { failed++; appendStatus(`   ⚠️ ${r?.error || 'could not complete'}`); }
    }

    appendStatus(`\nDone. ${submitted} submitted, ${filled} filled for review, ${failed} skipped.`);
    applyBtn.disabled = false; openBtn.disabled = false;
  });
})();
