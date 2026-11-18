// tailor-instructions-ui.js — the popup side of per-run tailoring instructions.
//
//   • the "Instructions (optional)" box: draft saved on every keystroke
//     (tailorInstructionsDraft, LOCAL), restored when the popup opens
//   • presets you tick on and off (tailorInstructionPresets, SYNC/settings)
//   • the "Instructions applied" block inside the Resume check: what was
//     applied, what was not and why, conflicts, the role comparison against
//     the base resume, and the base-resume update card. The base resume is
//     changed only by the "Update base resume" button.
//
// Every value is rendered with textContent; nothing typed is parsed as HTML.
// Needs JafInstr (tailor-instructions.js) and JafCheck (resume-check.js).

(() => {
  if (globalThis.JafInstrUI) return;

  const $ = id => document.getElementById(id);
  const store = (patch) => (globalThis.JafStorage ? JafStorage.set(patch) : chrome.storage.local.set(patch));
  let presets = [];
  let state = null;      // lastTailorInstructions

  function el(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }

  // ── Box + presets ─────────────────────────────────────────────────────────
  function current() {
    return JafInstr.combine($('tailorInstructions')?.value || '', presets);
  }

  function renderPresets() {
    const box = $('tailorPresets');
    if (!box) return;
    box.textContent = '';
    presets.forEach(p => {
      const chip = el('label', 'display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:2px 4px 2px 6px;border:1px solid var(--hairline);border-radius:999px;font-size:var(--text-xs);background:' + (p.on ? 'var(--surface)' : 'var(--surface-sunk)') + ';cursor:pointer;');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = !!p.on;
      cb.style.margin = '0';
      cb.addEventListener('change', () => { p.on = cb.checked; savePresets(); });
      const text = el('span', 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px;', p.text);
      text.title = p.text;
      const del = el('button', 'border:none;background:none;color:var(--ink-secondary);cursor:pointer;padding:0 2px;font-size:var(--text-xs);', '×');
      del.title = 'Delete preset';
      del.addEventListener('click', (e) => { e.preventDefault(); presets = presets.filter(x => x !== p); savePresets(); });
      chip.append(cb, text, del);
      box.appendChild(chip);
    });
    updateStale();
  }

  function savePresets() {
    store({ tailorInstructionPresets: presets.map(p => ({ id: p.id, text: p.text, on: !!p.on })) });
    renderPresets();
  }

  function updateStale() {
    const note = $('tailorInstrStale');
    if (!note) return;
    const hasResult = !!($('tailorPreview')?.value || '').trim();
    note.style.display = state && hasResult && state.hash !== JafInstr.hash(current()) ? 'block' : 'none';
  }

  async function mount() {
    const ta = $('tailorInstructions');
    if (!ta) return;
    const d = await chrome.storage.local.get(['tailorInstructionsDraft', 'tailorInstructionPresets', 'lastTailorInstructions']);
    if (d.tailorInstructionsDraft) ta.value = d.tailorInstructionsDraft;
    presets = Array.isArray(d.tailorInstructionPresets) ? d.tailorInstructionPresets.filter(p => p && p.text) : [];
    state = d.lastTailorInstructions || null;
    renderPresets();
    ta.addEventListener('input', () => {
      chrome.storage.local.set({ tailorInstructionsDraft: ta.value });
      updateStale();
    });
    $('tailorPresetSave')?.addEventListener('click', () => {
      const text = JafInstr.clean(ta.value).replace(/\n+/g, ' ').slice(0, 300);
      if (!text) { ta.focus(); return; }
      if (!presets.some(p => p.text === text)) presets.push({ id: Date.now().toString(36), text, on: true });
      ta.value = '';
      chrome.storage.local.set({ tailorInstructionsDraft: '' });
      savePresets();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.tailorInstructionPresets) return;
      const next = changes.tailorInstructionPresets.newValue;
      presets = Array.isArray(next) ? next.filter(p => p && p.text) : [];
      renderPresets();
    });
  }

  // ── After a run ───────────────────────────────────────────────────────────
  // Builds and stores the state for the last run. `report` is null when the
  // run had no instructions.
  // `keep`: the previous state, on a revision pass of the same draft — a
  // base-resume decision already made is not asked again.
  async function prepare({ text, used, hash, report, keep = null }) {
    const ctx = await chrome.runtime.sendMessage({ type: 'RESUME_CONTEXT' }).catch(() => null) || {};
    const { baseResumeTex } = await chrome.storage.local.get('baseResumeTex');
    const base = ctx.mode === 'tex' ? String(baseResumeTex || '') : '';
    const facts = report?.newFacts || [];
    state = {
      at: Date.now(),
      text: used || '',
      hash: hash || JafInstr.hash(used || ''),
      report: report || null,
      mode: ctx.mode || '',
      compare: report ? JafInstr.roleCompare(base, text, facts) : null,
      baseUpdate: facts.length && base ? { baseHash: JafCheck.textHash(base), ...JafInstr.buildBaseUpdate(base, facts) } : null,
      decision: facts.length ? '' : 'none'
    };
    if (keep && (keep.decision === 'base' || keep.decision === 'once') && keep.hash === state.hash) {
      state.decision = keep.decision;
      state.baseUpdate = keep.baseUpdate;
      if (state.report && !state.report.newFacts.length) state.report.newFacts = keep.report?.newFacts || [];
    }
    await chrome.storage.local.set({ lastTailorInstructions: state });
    updateStale();
    return state;
  }

  function row(box, good, label, detail) {
    const d = el('div', 'display:flex;gap:6px;align-items:baseline;margin-bottom:3px;');
    const mark = el('span', 'flex:none;width:12px;font-weight:700;color:' + (good === null ? 'var(--ink-secondary)' : good ? '#16a34a' : '#b45309'), good === null ? '·' : good ? '✓' : '⚠');
    const t = el('span');
    t.appendChild(el('b', '', label));
    if (detail) t.appendChild(document.createTextNode(' ' + detail));
    d.append(mark, t);
    box.appendChild(d);
  }

  // `pages` comes from the Resume check's compile; remembered for re-renders.
  function render(pages) {
    const box = $('tailorInstrBox');
    if (!box) return;
    box.textContent = '';
    if (!state || !state.report) { box.style.display = 'none'; return; }
    if (pages !== undefined) state.pages = pages;
    pages = state.pages ?? null;
    box.style.display = 'block';
    const r = state.report;

    box.appendChild(el('div', 'font-weight:600;margin-bottom:3px;', 'Instructions applied'));
    const yours = el('details', 'margin-bottom:4px;');
    yours.appendChild(el('summary', 'cursor:pointer;color:var(--ink-secondary);', 'Your instructions for this run'));
    yours.appendChild(el('div', 'white-space:pre-wrap;padding:4px 6px;margin-top:2px;background:var(--surface-sunk);border-radius:var(--r-sm);', state.text));
    box.appendChild(yours);

    if (r.missing) row(box, false, 'No instructions report:', 'the AI did not say what it applied. Check the resume yourself, or tailor again.');
    r.applied.forEach(a => row(box, true, 'Applied:', a));
    r.notApplied.forEach(n => row(box, false, 'Not applied:', n.item + (n.reason ? ' (' + n.reason + ')' : '')));
    r.conflicts.forEach(c => row(box, false, 'Conflict:', c));
    if (r.escaped?.length) row(box, null, 'Escaped for LaTeX:', r.escaped.join(', '));
    if (pages != null) {
      const onePage = /\b(one|1|single)[\s-]page\b/i.test(state.text);
      row(box, onePage ? pages === 1 : null, 'Pages:', String(pages) + (onePage && pages !== 1 ? ' (you asked for one page)' : ''));
    }

    // Base vs tailored roles, and a check for each new role
    const cmp = state.compare;
    if (cmp) {
      cmp.checks.forEach(c => {
        if (!c.problems.length) row(box, true, `New role "${c.title}":`, `role #${c.position}, ${c.dates || 'no date'}${c.current ? ', present tense' : ''}`);
        else row(box, false, `New role "${c.title}":`, c.problems.join('; '));
      });
      if (cmp.base.length && cmp.tailored.length) {
        const det = el('details', 'margin:4px 0;');
        det.appendChild(el('summary', 'cursor:pointer;color:var(--ink-secondary);', 'Work experience: base resume vs this resume'));
        const wrap = el('div', 'overflow-x:auto;');
        const table = el('table', 'width:100%;border-collapse:collapse;margin-top:3px;font-size:var(--text-xs);');
        const head = el('tr');
        ['#', 'Base resume', 'This resume'].forEach(h => head.appendChild(el('th', 'text-align:left;padding:2px 4px;border-bottom:1px solid var(--hairline);color:var(--ink-secondary);font-weight:600;', h)));
        table.appendChild(head);
        const n = Math.max(cmp.base.length, cmp.tailored.length);
        for (let i = 0; i < n; i++) {
          const b = cmp.base[i], t = cmp.tailored[i];
          const tr = el('tr');
          tr.appendChild(el('td', 'padding:2px 4px;vertical-align:top;color:var(--ink-secondary);', String(i + 1)));
          tr.appendChild(el('td', 'padding:2px 4px;vertical-align:top;', b ? `${b.header}${b.dates ? ' · ' + b.dates : ''}` : ''));
          tr.appendChild(el('td', 'padding:2px 4px;vertical-align:top;' + (t?.isNew ? 'background:rgba(22,163,74,.12);font-weight:600;' : ''), t ? `${t.isNew ? 'NEW ' : ''}${t.header}${t.dates ? ' · ' + t.dates : ''}` : ''));
          table.appendChild(tr);
        }
        wrap.appendChild(table);
        det.appendChild(wrap);
        box.appendChild(det);
      }
    }

    renderBaseCard(box);
  }

  // ── "Update base resume" | "This resume only" ─────────────────────────────
  function renderBaseCard(box) {
    const facts = state.report?.newFacts || [];
    if (!facts.length) return;
    const card = el('div', 'margin-top:6px;padding:6px;border:1px solid var(--hairline);border-radius:var(--r-sm);background:var(--surface-sunk);');
    card.appendChild(el('div', 'font-weight:600;margin-bottom:3px;', 'New facts from your instructions'));
    facts.forEach(f => card.appendChild(el('div', 'margin-bottom:2px;', '• ' + JafInstr.describe(f))));

    const up = state.baseUpdate;
    if (up && up.diff.length) {
      card.appendChild(el('div', 'margin:4px 0 2px;color:var(--ink-secondary);', 'What "Update base resume" changes in your saved .tex:'));
      const pre = el('div', 'font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-sm);padding:4px;max-height:220px;overflow:auto;white-space:pre;');
      up.diff.forEach(d => {
        const line = el('div', d.type === '+' ? 'background:rgba(22,163,74,.15);' : d.type === '-' ? 'background:rgba(185,28,28,.15);' : 'color:var(--ink-secondary);',
          d.type === '…' ? '  …' : `${d.type} ${d.line}`);
        pre.appendChild(line);
      });
      card.appendChild(pre);
    }
    const toFacts = up ? up.skipped.map(s => s.fact) : facts;
    if (toFacts.length) {
      const why = up ? up.skipped.map(s => `${JafInstr.describe(s.fact)}: ${s.reason}`).join('; ')
        : state.mode === 'pdf' ? 'your resume source is the uploaded PDF, which cannot be edited' : 'no LaTeX base resume saved';
      card.appendChild(el('div', 'margin-top:3px;color:var(--ink-secondary);', `${state.decision === 'base' ? 'Saved' : 'Goes'} to Resume Facts instead. ${why}.`));
    }

    const status = el('div', 'margin-top:4px;font-weight:600;');
    if (state.decision === 'base') { status.textContent = '✓ Base resume updated'; status.style.color = '#16a34a'; card.appendChild(status); box.appendChild(card); return; }
    if (state.decision === 'once') { status.textContent = 'Kept for this resume only. Your base resume was not changed.'; status.style.color = 'var(--ink-secondary)'; card.appendChild(status); box.appendChild(card); return; }

    const btns = el('div', 'display:flex;gap:4px;margin-top:5px;flex-wrap:wrap;');
    const yes = el('button', '', 'Update base resume');
    yes.className = 'btn-sm';
    const no = el('button', '', 'This resume only');
    no.className = 'btn-sm';
    yes.addEventListener('click', async () => {
      yes.disabled = no.disabled = true;
      yes.textContent = 'Updating…';
      try { await applyBaseUpdate(); } catch (e) { status.textContent = '❌ ' + (e.message || e); status.style.color = '#b91c1c'; yes.disabled = no.disabled = false; yes.textContent = 'Update base resume'; return; }
      render();
    });
    no.addEventListener('click', async () => {
      state.decision = 'once';
      await chrome.storage.local.set({ lastTailorInstructions: state });
      render();
    });
    btns.append(yes, no);
    card.append(btns, status);
    box.appendChild(card);
  }

  async function applyBaseUpdate() {
    const facts = state.report?.newFacts || [];
    const st = await chrome.storage.local.get(['baseResumeTex', 'resume', 'resumeTexHash', 'resumeFacts']);
    let up = state.baseUpdate;
    const patch = {};
    if (up) {
      // The base changed since this run (edited in Settings): rebuild the
      // update on the current base instead of overwriting it.
      if (JafCheck.textHash(st.baseResumeTex || '') !== up.baseHash) up = JafInstr.buildBaseUpdate(st.baseResumeTex || '', facts);
      if (up.applied.length) {
        patch.baseResumeTex = up.tex;
        // Resume Text follows the .tex unless you typed your own (same rule as Settings).
        const cur = String(st.resume || '').trim();
        if (!cur || JafCheck.textHash(cur) === st.resumeTexHash) {
          const text = JafCheck.texToResumeText(up.tex);
          if (text) { patch.resume = text; patch.resumeTexHash = JafCheck.textHash(text); }
        }
      }
    }
    const leftover = up ? up.skipped.map(s => s.fact) : facts;
    if (leftover.length) {
      patch.resumeFacts = [String(st.resumeFacts || '').trim(), JafInstr.factsToText(leftover)].filter(Boolean).join('\n');
    }
    if (Object.keys(patch).length) await store(patch);   // JafStorage.set queues the encrypted 'resume' blob
    state.decision = 'base';
    state.baseUpdate = up;
    await chrome.storage.local.set({ lastTailorInstructions: state });
  }

  globalThis.JafInstrUI = {
    mount, current, prepare, render, updateStale,
    get state() { return state; },
    set state(v) { state = v; }
  };
})();
