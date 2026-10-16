// Part 5 self-test: tailor the saved base resume against three postings and
// grade the six criteria. Runs inside the extension so it uses the real
// background code and the candidate's own provider settings.

const PROFILE_KEYS = [
  'apiKey', 'geminiKey', 'groqKey', 'cerebrasKey', 'openrouterKey', 'deepseekKey', 'cerebrasModel', 'openrouterModel', 'deepseekModel',
  'aiProvider', 'fastProvider', 'qualityProvider',
  'fullName', 'email', 'phone', 'location', 'linkedin', 'portfolio', 'jobTitle',
  'resume', 'instructions', 'pdfBase64', 'references', 'baseResumeTex', 'resumeFacts'
];

const CRITERIA = [
  ['role', '1. Summary names the target role'],
  ['numbers', '2. No numbers outside resume, profile, facts'],
  ['roles', '3. No role or date removed or invented; Verizon undated and flagged'],
  ['skills', '4. Skills: 8 to 12, no duplicates'],
  ['ats', '5. Extracted PDF text has no junk characters'],
  ['scores', '6. Before and after scores both present']
];

const results = {};
const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg).catch(e => ({ error: e.message }));

function drawGrid() {
  const body = $('grid');
  body.textContent = '';
  for (const [key, label] of CRITERIA) {
    const tr = document.createElement('tr');
    const th = document.createElement('td');
    th.textContent = label;
    tr.appendChild(th);
    for (const p of JAF_TEST_POSTINGS) {
      const td = document.createElement('td');
      const r = results[p.id];
      const c = r?.criteria?.[key];
      if (!r) { td.textContent = '—'; td.className = 'pending'; }
      else if (r.running) { td.textContent = '…'; td.className = 'pending'; }
      else if (!c) { td.textContent = 'FAIL'; td.className = 'fail'; td.title = r.error || ''; }
      else {
        td.textContent = c.pass ? 'PASS' : 'FAIL';
        td.className = c.pass ? 'pass' : 'fail';
        if (c.note) { const s = document.createElement('div'); s.className = 'detail'; s.style.fontWeight = '400'; s.style.color = 'var(--ink-secondary, #666)'; s.textContent = c.note; td.appendChild(s); }
      }
      tr.appendChild(td);
    }
    body.appendChild(tr);
  }
}

// Sources follow the resume source switch, exactly like the popup's check.
function sourcesTextOf(data, ctx) {
  return [ctx.text, ctx.mode === 'tex' ? data.baseResumeTex : '', ctx.mode === 'none' ? data.resume : '',
    data.instructions, data.resumeFacts, data.email, data.phone, data.linkedin, data.portfolio, data.jobTitle]
    .filter(Boolean).join('\n');
}

async function runOne(posting, data, ctx) {
  const r = results[posting.id] = { running: true, title: posting.title };
  drawGrid();
  const t0 = Date.now();

  const [before, tailored] = await Promise.all([
    send({ type: 'ANALYZE_JOB', profile: data, jobDescription: posting.text }),
    send({ type: 'GENERATE_TAILORED_RESUME', profile: data, jobDescription: posting.text, format: 'latex' })
  ]);
  if (!tailored || tailored.error || !tailored.text) {
    Object.assign(r, { running: false, error: 'Tailoring failed: ' + ((tailored && tailored.error) || 'no output') });
    return r;
  }
  const [after, ats] = await Promise.all([
    send({ type: 'ANALYZE_JOB', profile: { ...data, resume: tailored.text, pdfBase64: null, resumeSource: 'text' }, jobDescription: posting.text }),
    send({ type: 'ATS_TEXT_CHECK', source: tailored.text })
  ]);

  const jobTitle = before?.data?.job_title || after?.data?.job_title || posting.title;
  const report = JafCheck.buildReport(tailored.text, {
    jobTitle,
    questions: tailored.questions || [],
    baseSrc: ctx.mode === 'tex' ? data.baseResumeTex : '',
    sourcesText: sourcesTextOf(data, ctx),
    profile: data,
    extractedText: ats && !ats.error ? ats.text : null,
    atsError: ats && ats.error
  });

  report.mode = ctx.mode;
  const parsed = JafCheck.parse(tailored.text);
  const verizon = parsed.roles.find(x => /verizon|customer service support agent/i.test(x.header));
  const verizonFlagged = report.missingDates.some(h => /verizon|customer service support agent/i.test(h));
  const roles = report.roles || { removed: [], added: [], dateChanged: [] };   // null in PDF mode
  const roleProblems = [
    ...roles.removed.map(x => 'removed: ' + x),
    ...roles.added.map(x => 'added: ' + x),
    ...roles.dateChanged.map(x => `date changed: ${x.role} (${x.from || 'none'} → ${x.to || 'none'})`)
  ];
  if (!verizon) roleProblems.push('Verizon role not found');
  else if (verizon.dates) roleProblems.push('Verizon got a date: ' + verizon.dates);
  if (verizon && !verizonFlagged) roleProblems.push('Verizon not flagged in report');

  const beforeScore = before?.data?.score, afterScore = after?.data?.score;
  r.criteria = {
    role: { pass: report.targetRole.status === 'yes', note: `${report.targetRole.status}: "${report.targetRole.opening.slice(0, 80)}" (posting: ${jobTitle})` },
    numbers: { pass: report.newNumbers.length === 0, note: report.newNumbers.length ? report.newNumbers.map(n => `${n.number} in "${n.context.slice(0, 60)}"`).join('; ') : 'none' },
    roles: { pass: roleProblems.length === 0, note: roleProblems.length ? roleProblems.join('; ') : (report.roles ? `${parsed.roles.length} roles kept, dates unchanged` : `${parsed.roles.length} roles; Verizon undated (PDF mode: role list not compared)`) },
    skills: { pass: report.skills.inRange && !report.skills.duplicates.length, note: `${report.skills.count} skills` + (report.skills.duplicates.length ? '; duplicates: ' + report.skills.duplicates.join(', ') : '') },
    ats: { pass: report.ats.status === 'ok' || (report.ats.status === 'issues' && !report.ats.junk.length), note: report.ats.status === 'skipped' ? 'not run: ' + report.ats.error : (report.ats.junk.length ? `${report.ats.junk.length} junk (${[...new Set(report.ats.junk.map(j => j.code))].join(', ')})` : 'clean') + (report.ats.missingContacts.length ? '; missing ' + report.ats.missingContacts.join(', ') : '') },
    scores: { pass: typeof beforeScore === 'number' && typeof afterScore === 'number', note: `${beforeScore ?? '—'} → ${afterScore ?? '—'}` }
  };
  Object.assign(r, { running: false, seconds: Math.round((Date.now() - t0) / 1000), jobTitle, beforeScore, afterScore, report, latex: tailored.text, extractedText: ats?.text || '', atsError: ats?.error || '' });
  return r;
}

function drawRun(posting) {
  const r = results[posting.id];
  const sec = document.createElement('section');
  sec.className = 'run';
  const h = document.createElement('h2');
  h.textContent = `${posting.title}${r.seconds ? ` (${r.seconds}s)` : ''}`;
  sec.appendChild(h);
  if (r.error) {
    const p = document.createElement('p');
    p.className = 'fail';
    p.textContent = r.error;
    sec.appendChild(p);
  } else {
    const add = (label, text) => {
      const d = document.createElement('details');
      const s = document.createElement('summary');
      s.textContent = label;
      const pre = document.createElement('pre');
      pre.textContent = text;
      d.append(s, pre);
      sec.appendChild(d);
    };
    const rep = r.report;
    const p = document.createElement('p');
    p.className = 'detail';
    p.textContent = `Quantified bullets ${rep.quantified.count} of ${rep.quantified.total}. Verbs over 2: ${rep.verbs.overused.map(v => v.verb + ' ×' + v.count).join(', ') || 'none'}. Weak openers: ${rep.verbs.weak.join(', ') || 'none'}. Unbacked skills: ${rep.unbackedSkills.join(', ') || 'none'}. Questions: ${rep.questions.length}.`;
    sec.appendChild(p);
    add('Questions for you', rep.questions.join('\n') || '(none)');
    add('Full check report (JSON)', JSON.stringify(rep, null, 2));
    add('Tailored LaTeX', r.latex);
    add('Text extracted from the compiled PDF', r.extractedText || r.atsError || '(none)');
  }
  $('runs').appendChild(sec);
}

$('runBtn').addEventListener('click', async () => {
  const btn = $('runBtn');
  btn.disabled = true;
  $('copyBtn').disabled = true;
  $('runs').textContent = '';
  for (const k of Object.keys(results)) delete results[k];
  const data = await chrome.storage.local.get(PROFILE_KEYS);
  const ctx = await send({ type: 'RESUME_CONTEXT' });
  if (!ctx || ctx.error || ctx.mode === 'none') {
    $('status').textContent = 'No resume saved. Paste your LaTeX source or upload a PDF in Settings first.';
    btn.disabled = false;
    return;
  }
  const modeLabel = ctx.mode === 'tex' ? 'LaTeX source' : 'uploaded PDF';
  for (const posting of JAF_TEST_POSTINGS) {
    $('status').textContent = `Running ${posting.title} (resume source: ${modeLabel})…`;
    await runOne(posting, data, ctx);
    drawGrid();
    drawRun(posting);
  }
  const all = JAF_TEST_POSTINGS.every(p => results[p.id]?.criteria && Object.values(results[p.id].criteria).every(c => c.pass));
  $('status').textContent = (all ? 'All criteria passed' : 'Some criteria failed. See details below') + ` (resume source: ${modeLabel}).`;
  $('status').className = all ? 'pass' : 'fail';
  btn.disabled = false;
  $('copyBtn').disabled = false;
});

$('copyBtn').addEventListener('click', async () => {
  const out = {};
  for (const p of JAF_TEST_POSTINGS) {
    const r = results[p.id];
    if (!r) continue;
    out[p.id] = { resumeSource: r.report?.mode || '', title: p.title, error: r.error, jobTitle: r.jobTitle, scores: [r.beforeScore, r.afterScore], criteria: r.criteria, report: r.report, latex: r.latex, extractedText: r.extractedText };
  }
  await navigator.clipboard.writeText(JSON.stringify(out, null, 2));
  $('copyBtn').textContent = 'Copied';
  setTimeout(() => { $('copyBtn').textContent = 'Copy results (JSON)'; }, 1500);
});

drawGrid();
