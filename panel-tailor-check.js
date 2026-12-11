// panel-tailor-check.js — ATS before/after scores and the Resume check report
//
// Part of the side panel (popup.html). Moved verbatim from popup.js in v1.56.0;
// the panel files share one global scope and load in the order popup.html
// lists them: declarations first, then the wiring in its original order.

async function analyzeResumeFit(data, jobDesc, resumeText) {
  const profile = { ...data };
  // Score exactly this text (the tailored draft), whatever the resume source switch says.
  if (resumeText) { profile.resume = resumeText; profile.pdfBase64 = null; profile.resumeSource = 'text'; }
  try {
    const r = await chrome.runtime.sendMessage({ type: 'ANALYZE_JOB', profile, jobDescription: jobDesc });
    return (r && !r.error && r.data) ? r.data : null;
  } catch (_) { return null; }
}

function renderTailorScores(s) {
  const row  = document.getElementById('tailorScoreRow');
  const gaps = document.getElementById('tailorGapsBox');
  if (!s || s.after == null) { row.style.display = 'none'; gaps.style.display = 'none'; return; }

  row.style.display = 'flex';
  document.getElementById('scoreBefore').textContent = s.before != null ? s.before : '—';
  const afterEl = document.getElementById('scoreAfter');
  afterEl.textContent = s.after;
  afterEl.style.color = s.after >= 80 ? '#16a34a' : s.after >= 65 ? '#b45309' : '#b91c1c';

  const deltaEl = document.getElementById('scoreDelta');
  if (s.before != null) {
    const d = s.after - s.before;
    deltaEl.textContent = (d >= 0 ? '+' : '') + d + (d < 5 ? ' low gain' : '');
    deltaEl.style.color = d >= 10 ? '#16a34a' : d >= 5 ? '#b45309' : '#b91c1c';
  } else deltaEl.textContent = '';

  const chips = document.getElementById('tailorGapChips');
  chips.innerHTML = '';
  if (s.missing && s.missing.length) {
    s.missing.forEach(kw => {
      const c = document.createElement('span');
      c.className = 'chip chip-red';
      c.textContent = kw;
      chips.appendChild(c);
    });
    gaps.style.display = 'block';
  } else gaps.style.display = 'none';
}

function startAtsTextCheck(source) {
  return chrome.runtime.sendMessage({ type: 'ATS_TEXT_CHECK', source })
    .then(r => {
      if (r && r.pdfBase64) lastCompiled = { key: srcKey(source), b64: r.pdfBase64 };
      return (r && !r.error && typeof r.text === 'string') ? { text: r.text, pages: r.pages ?? null } : { error: (r && r.error) || 'compile failed' };
    })
    .catch(e => ({ error: (e && e.message) || 'compile failed' }));
}

async function runResumeCheck({ source, questions = [], jobTitle = '', data = {}, atsReq = null } = {}) {
  source = String(source || '').trim();
  if (!globalThis.JafCheck || !/\\begin\s*\{\s*document\s*\}/.test(source)) return null;
  const st = await chrome.storage.local.get(['baseResumeTex', 'resume', 'instructions', 'resumeFacts', 'email', 'phone', 'linkedin', 'portfolio']);
  const prof = { ...st, ...Object.fromEntries(Object.entries(data || {}).filter(([, v]) => v)) };
  const ats = await (atsReq || startAtsTextCheck(source));
  // The resume the switch says is in use: its text is the source of truth for
  // the numbers check; roles are compared only against a LaTeX base.
  const ctx = await chrome.runtime.sendMessage({ type: 'RESUME_CONTEXT' }).catch(() => null) || {};
  const baseSrc = ctx.mode === 'tex' ? (prof.baseResumeTex || '') : '';
  const sourcesText = [ctx.text, baseSrc, ctx.mode === 'none' ? prof.resume : '', prof.instructions, st.resumeFacts, prof.email, prof.phone, prof.linkedin, prof.portfolio]
    .filter(Boolean).join('\n');
  let report;
  try {
    report = JafCheck.buildReport(source, {
      jobTitle, questions,
      baseSrc,
      sourcesText,
      profile: prof,
      extractedText: ats.text ?? null,
      atsError: ats.error
    });
  } catch (e) {
    console.warn('[JAF] Resume check failed', e);
    return null;
  }
  report.sourceKey = srcKey(source);
  report.mode = ctx.mode || '';
  report.pages = ats.pages ?? null;
  report.saved = [];
  tailorCheck = report;
  chrome.storage.local.set({ lastTailorCheck: report });
  renderResumeCheck(report);
  return report;
}

function renderResumeCheck(r) {
  const box = document.getElementById('tailorCheckBox');
  const list = document.getElementById('tailorCheckList');
  const qBox = document.getElementById('tailorCheckQuestions');
  if (!box || !list || !qBox) return;
  if (!r) { box.style.display = 'none'; return; }
  box.style.display = 'block';
  list.textContent = '';
  qBox.textContent = '';

  const row = (good, label, detail) => {
    const d = document.createElement('div');
    d.style.cssText = 'display:flex;gap:6px;align-items:baseline;margin-bottom:3px;';
    const mark = document.createElement('span');
    mark.textContent = good === null ? '·' : good ? '✓' : '';
    mark.style.cssText = 'flex:none;width:12px;font-weight:700;color:' + (good === null ? 'var(--ink-secondary)' : good ? '#16a34a' : '#b45309');
    const text = document.createElement('span');
    const b = document.createElement('b');
    b.textContent = label;
    text.appendChild(b);
    if (detail) text.appendChild(document.createTextNode(' ' + detail));
    d.append(mark, text);
    list.appendChild(d);
  };
  const short = (arr, n = 6) => arr.slice(0, n).join(', ') + (arr.length > n ? ` +${arr.length - n} more` : '');

  // 1
  if (r.targetRole.status === 'unknown') row(null, 'Target role named:', 'unknown (job title not detected)');
  else row(r.targetRole.status === 'yes', 'Target role named:', r.targetRole.status === 'yes'
    ? `yes, "${r.targetRole.role}"`
    : `no. Posting: "${r.targetRole.role}". Summary opens: "${r.targetRole.opening.slice(0, 90)}${r.targetRole.opening.length > 90 ? '…' : ''}"`);
  // 2
  row(r.quantified.total > 0 && r.quantified.count * 2 >= r.quantified.total, 'Quantified bullets:', `${r.quantified.count} of ${r.quantified.total}`);
  // 3
  row(r.skills.inRange && !r.skills.duplicates.length, 'Skills shown:',
    `${r.skills.count}${r.skills.inRange ? '' : ' (aim for 8 to 12)'}` + (r.skills.duplicates.length ? `. Duplicates: ${short(r.skills.duplicates)}` : '. No duplicates'));
  // 4
  const verbBits = [];
  if (r.verbs.overused.length) verbBits.push(r.verbs.overused.map(v => `${v.verb} ×${v.count}`).join(', '));
  if (r.verbs.weak.length) verbBits.push('weak openers: ' + short(r.verbs.weak, 4));
  row(!verbBits.length, 'Verbs used more than twice:', verbBits.length ? verbBits.join('. ') : 'none');
  // 5
  row(!r.missingDates.length, 'Roles missing dates:', r.missingDates.length ? short(r.missingDates) + ' (left blank, never filled in)' : 'none');
  // 6
  row(!r.unbackedSkills.length, 'Skills not backed by a bullet:', r.unbackedSkills.length ? short(r.unbackedSkills, 8) : 'none');
  // 7
  if (r.ats.status === 'skipped') row(null, 'ATS text check:', 'not run (' + r.ats.error + ')');
  else {
    const bits = [];
    if (r.ats.junk.length) {
      const codes = [...new Set(r.ats.junk.map(j => j.code))];
      bits.push(`${r.ats.junk.length} junk character${r.ats.junk.length > 1 ? 's' : ''} (${short(codes, 4)}), e.g. "…${r.ats.junk[0].context.trim()}…"`);
    }
    if (r.ats.missingContacts.length) bits.push('missing: ' + r.ats.missingContacts.join(', '));
    if (r.ats.sectionOrder.missing.length) bits.push('sections not found: ' + short(r.ats.sectionOrder.missing));
    if (r.ats.sectionOrder.outOfOrder.length) bits.push('out of order: ' + short(r.ats.sectionOrder.outOfOrder));
    row(!bits.length, 'ATS text check:', bits.length ? bits.join('. ') : 'clean text, contact details found, sections in order');
  }
  if (r.tildes && r.tildes.length) row(false, 'Tilde used for "about":', short(r.tildes) + ' (write "about 100" or "100+")');
  // Extra: numbers that appear in none of your sources
  if (r.newNumbers.length) row(false, 'Numbers not in your sources:', r.newNumbers.slice(0, 4).map(n => `${n.number} ("${n.context.slice(0, 60)}")`).join('; '));
  else row(true, 'Numbers not in your sources:', 'none');
  if (r.mode === 'pdf') row(null, 'Roles vs your base resume:', 'not compared (resume source is the uploaded PDF)');
  if (r.roles && (r.roles.removed.length || r.roles.added.length || r.roles.dateChanged.length)) {
    const bits = [];
    if (r.roles.removed.length) bits.push('removed: ' + short(r.roles.removed));
    if (r.roles.added.length) bits.push('added: ' + short(r.roles.added));
    if (r.roles.dateChanged.length) bits.push('dates changed: ' + r.roles.dateChanged.map(x => `${x.role} (${x.from || 'none'} → ${x.to || 'none'})`).join(', '));
    row(false, 'Roles changed vs your base resume:', bits.join('. '));
  }

  // 8. Questions, each with an answer box that can be saved to Resume Facts
  const head = document.createElement('div');
  head.style.cssText = 'font-weight:600;margin:6px 0 3px;';
  head.textContent = r.questions.length ? 'Questions for you' : 'Questions for you: none';
  qBox.appendChild(head);
  r.questions.forEach((q, i) => {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'margin-bottom:6px;';
    const qt = document.createElement('div');
    qt.textContent = q;
    const line = document.createElement('div');
    line.style.cssText = 'display:flex;gap:4px;margin-top:2px;';
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('aria-label', 'Your real answer');
    input.style.cssText = 'flex:1;min-width:0;padding:3px 6px;font-size:var(--text-xs);border:1px solid var(--hairline);border-radius:var(--r-sm);background:var(--surface-sunk);color:var(--ink);';
    const save = document.createElement('button');
    save.className = 'btn-sm';
    save.textContent = (r.saved || []).includes(i) ? 'Saved ✓' : 'Save to Resume Facts';
    save.disabled = (r.saved || []).includes(i);
    save.addEventListener('click', async () => {
      const answer = input.value.trim();
      if (!answer) { input.focus(); return; }
      await saveResumeFact(q, answer);
      r.saved = [...new Set([...(r.saved || []), i])];
      chrome.storage.local.set({ lastTailorCheck: r });
      save.textContent = 'Saved ✓';
      save.disabled = true;
      input.disabled = true;
    });
    line.append(input, save);
    wrap.append(qt, line);
    qBox.appendChild(wrap);
  });
  updateCheckStale();
}

// Append "Q: … A: …" to Resume Facts. JafStorage.set queues it for the
// encrypted sync blob; plain chrome.storage would not.
async function saveResumeFact(question, answer) {
  const st = await chrome.storage.local.get('resumeFacts');
  const line = `Q: ${question.replace(/\s+/g, ' ').trim()} A: ${answer.replace(/\s+/g, ' ').trim()}`;
  const next = [String(st.resumeFacts || '').trim(), line].filter(Boolean).join('\n');
  if (globalThis.JafStorage) await JafStorage.set({ resumeFacts: next });
  else await chrome.storage.local.set({ resumeFacts: next });
}

function updateCheckStale() {
  const note = document.getElementById('tailorCheckStale');
  if (!note) return;
  const current = (document.getElementById('tailorPreview')?.value || '').trim();
  note.style.display = (tailorCheck && current && tailorCheck.sourceKey !== srcKey(current)) ? 'block' : 'none';
}

function updateTailoredHint(text) {
  const hint = document.getElementById('tailoredHint');
  if (hint) hint.textContent = (text || '').trim() ? '(ready ✓)' : '(none yet — use Tailor Resume)';
}
