
// Modal visibility. `open` flips display; `visible` is added on the next
// animation frame so the CSS transition has a start value to animate from,
// and removed before `open` on close so the exit transition can play.
function showModal(el) {
  if (typeof el === 'string') el = document.getElementById(el);
  if (!el) return;
  el.classList.add('open');
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('visible')));
}
function hideModal(el) {
  if (typeof el === 'string') el = document.getElementById(el);
  if (!el) return;
  el.classList.remove('visible');
  const done = () => { el.classList.remove('open'); el.removeEventListener('transitionend', done); };
  el.addEventListener('transitionend', done);
  // Fallback: if the transition is suppressed (reduced motion) transitionend
  // may not fire, so never leave the overlay stuck open.
  setTimeout(done, 400);
}
// Application Tracker logic

let apps = [];
let sortKey = 'date';
let sortDir = -1; // -1 = newest first
let tailoredHistory = [];

// ── Load ──────────────────────────────────────────────────────────────────────
chrome.storage.local.get(['applications', 'pendingQuickLog', 'aiProvider', 'apiKey', 'geminiKey', 'groqKey', 'gmailClientId', 'tailoredHistory'], (d) => {
  tailoredHistory = d.tailoredHistory || [];
  // Store profile keys for Gmail sync
  window._profile = {
    aiProvider: d.aiProvider, apiKey: d.apiKey,
    geminiKey: d.geminiKey, groqKey: d.groqKey,
    gmailClientId: d.gmailClientId
  };

  apps = d.applications || [];
  document.getElementById('fDate').value = new Date().toISOString().slice(0, 10);
  renderAll();
  updateABAnalytics();

  // If popup sent a quick-log, open the add form pre-filled
  if (d.pendingQuickLog) {
    chrome.storage.local.remove('pendingQuickLog');
    const { company, jobTitle, url } = d.pendingQuickLog;
    const entry = {
      id:       genId(),
      company:  company  || '',
      jobTitle: jobTitle || '',
      status:   'Applied',
      date:     new Date().toISOString().slice(0, 10),
      url:      url      || '',
      location: '',
      notes:    ''
    };
    apps.unshift(entry);
    save();
    renderAll();
    window.editApp(entry.id);
  }
});

// ── Render ────────────────────────────────────────────────────────────────────
function renderAll() {
  updateStats();
  renderTable();
}

function updateStats() {
  const count = (status) => apps.filter(a => a.status === status).length;
  document.getElementById('statTotal').textContent     = apps.length;
  document.getElementById('statApplied').textContent   = count('Applied');
  document.getElementById('statInterview').textContent = count('Interview');
  document.getElementById('statOffer').textContent     = count('Offer');
  document.getElementById('statRejected').textContent  = count('Rejected');
}

function badgeClass(status) {
  return 'badge-' + (status || 'applied').toLowerCase().replace(/\s+/g, '');
}

function renderTable() {
  const search = document.getElementById('searchInput').value.toLowerCase();
  const filter = document.getElementById('filterStatus').value;

  let filtered = apps.filter(a => {
    const matchSearch = !search ||
      (a.company || '').toLowerCase().includes(search) ||
      (a.jobTitle || '').toLowerCase().includes(search) ||
      (a.location || '').toLowerCase().includes(search);
    const matchFilter = !filter || a.status === filter;
    return matchSearch && matchFilter;
  });

  // Sort
  filtered.sort((a, b) => {
    let av = (a[sortKey] || '').toLowerCase();
    let bv = (b[sortKey] || '').toLowerCase();
    if (sortKey === 'date') { av = a.date || ''; bv = b.date || ''; }
    return av < bv ? sortDir : av > bv ? -sortDir : 0;
  });

  const tbody = document.getElementById('appTable');
  const empty = document.getElementById('emptyState');

  if (filtered.length === 0) {
    tbody.innerHTML = '';
    empty.style.display = 'block';
    return;
  }

  empty.style.display = 'none';

  const today = new Date();
  tbody.innerHTML = filtered.map(app => {
    // Calculate days since application
    const daysSince = app.date
      ? Math.floor((today - new Date(app.date)) / 86400000)
      : null;

    // Follow-up button: show for Applied/no-response, highlight if 5+ days
    const canFollowUp = ['Applied'].includes(app.status) && app.gotResponse !== 'yes';
    const isOverdue   = canFollowUp && daysSince >= 5;
    const fuLabel     = daysSince !== null && canFollowUp
      ? (isOverdue ? `📩 Follow Up (${daysSince}d)` : `📩 Follow Up`)
      : '📩 Follow Up';

    return `
    <tr data-id="${app.id}">
      <td>
        <div class="company">${esc(app.company || '—')}</div>
        <div class="job-title">${esc(app.jobTitle || '')}</div>
      </td>
      <td class="date">${formatDate(app.date)}${daysSince !== null ? `<br><span style="font-size:10px;color:var(--ink-secondary);">${daysSince}d ago</span>` : ''}</td>
      <td>
        <select class="status-select" onchange="changeStatus('${app.id}', this.value)">
          ${['Applied','Interview','Offer','Rejected','Withdrawn'].map(s =>
            `<option value="${s}" ${app.status === s ? 'selected' : ''}>${s}</option>`
          ).join('')}
        </select>
      </td>
      <td class="date">${esc(app.location || '—')}</td>
      <td class="notes-cell" title="${esc(app.notes || '')}">${esc(app.notes || '—')}</td>
      <td>
        <div class="row-actions">
          ${app.url ? `<button class="btn-icon" onclick="openUrl('${esc(app.url)}')" title="Open job listing">🔗</button>` : ''}
          ${findResumeVersion(app) ? `<button class="btn-icon" onclick="viewResume('${app.id}')" title="View the exact resume sent for this application">📄</button>` : ''}
          ${canFollowUp ? `<button class="btn-followup${isOverdue ? ' overdue' : ''}" onclick="openFollowUp('${app.id}')" title="Send follow-up email">${fuLabel}</button>` : ''}
          <button class="btn-icon" onclick="editApp('${app.id}')" title="Edit">✏️</button>
          <button class="btn-icon" onclick="deleteApp('${app.id}')" title="Delete">🗑️</button>
        </div>
      </td>
    </tr>
  `}).join('');
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function esc(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function formatDate(d) {
  if (!d) return '—';
  const [y, m, day] = d.split('-');
  return `${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][parseInt(m)-1]} ${parseInt(day)}, ${y}`;
}

function save() {
  chrome.storage.local.set({ applications: apps });
}

function genId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// ── Sort ──────────────────────────────────────────────────────────────────────
window.sortBy = function(key) {
  if (sortKey === key) sortDir *= -1;
  else { sortKey = key; sortDir = -1; }
  renderTable();
};

// ── Status change inline ──────────────────────────────────────────────────────
window.changeStatus = function(id, status) {
  const app = apps.find(a => a.id === id);
  if (app) { app.status = status; save(); updateStats(); }
};

// ── Open URL ──────────────────────────────────────────────────────────────────
window.openUrl = function(url) {
  chrome.tabs.create({ url });
};

// ── Add / Edit form ───────────────────────────────────────────────────────────
document.getElementById('addBtn').addEventListener('click', () => {
  clearForm();
  document.getElementById('formTitle').textContent = 'Log New Application';
  document.getElementById('editId').value = '';
  document.getElementById('fDate').value = new Date().toISOString().slice(0, 10);
  document.getElementById('addForm').classList.add('open');
  document.getElementById('fCompany').focus();
});

document.getElementById('cancelBtn').addEventListener('click', () => {
  document.getElementById('addForm').classList.remove('open');
  clearForm();
});

document.getElementById('saveBtn').addEventListener('click', () => {
  const company  = document.getElementById('fCompany').value.trim();
  const jobTitle = document.getElementById('fTitle').value.trim();
  if (!company) { document.getElementById('fCompany').focus(); return; }

  const editId = document.getElementById('editId').value;
  const entry = {
    id:              editId || genId(),
    company,
    jobTitle,
    status:          document.getElementById('fStatus').value,
    date:            document.getElementById('fDate').value || new Date().toISOString().slice(0, 10),
    url:             document.getElementById('fUrl').value.trim(),
    location:        document.getElementById('fLocation').value.trim(),
    notes:           document.getElementById('fNotes').value.trim(),
    coverLetterStyle: document.getElementById('fCoverStyle').value,
    gotResponse:      document.getElementById('fGotResponse').value,
    // Preserve recruiterEmail and lastFollowUp if editing existing entry
    recruiterEmail:   editId ? (apps.find(a => a.id === editId)?.recruiterEmail || '') : '',
    lastFollowUp:     editId ? (apps.find(a => a.id === editId)?.lastFollowUp   || '') : ''
  };

  if (editId) {
    const idx = apps.findIndex(a => a.id === editId);
    if (idx !== -1) apps[idx] = entry;
  } else {
    apps.unshift(entry);
  }

  save();
  renderAll();
  updateABAnalytics();
  document.getElementById('addForm').classList.remove('open');
  clearForm();
});

function clearForm() {
  ['fCompany','fTitle','fUrl','fLocation','fNotes'].forEach(id => {
    document.getElementById(id).value = '';
  });
  document.getElementById('fStatus').value = 'Applied';
  document.getElementById('fCoverStyle').value = '';
  document.getElementById('fGotResponse').value = '';
  document.getElementById('editId').value = '';
}

// ── Edit ──────────────────────────────────────────────────────────────────────
window.editApp = function(id) {
  const app = apps.find(a => a.id === id);
  if (!app) return;
  document.getElementById('formTitle').textContent = 'Edit Application';
  document.getElementById('editId').value    = app.id;
  document.getElementById('fCompany').value  = app.company  || '';
  document.getElementById('fTitle').value    = app.jobTitle || '';
  document.getElementById('fStatus').value   = app.status   || 'Applied';
  document.getElementById('fDate').value     = app.date     || '';
  document.getElementById('fUrl').value      = app.url      || '';
  document.getElementById('fLocation').value = app.location || '';
  document.getElementById('fNotes').value    = app.notes    || '';
  document.getElementById('fCoverStyle').value  = app.coverLetterStyle || '';
  document.getElementById('fGotResponse').value = app.gotResponse || '';
  document.getElementById('addForm').classList.add('open');
  document.getElementById('addForm').scrollIntoView({ behavior: 'smooth' });
};

// ── Delete ────────────────────────────────────────────────────────────────────
window.deleteApp = function(id) {
  if (!confirm('Delete this application?')) return;
  apps = apps.filter(a => a.id !== id);
  save();
  renderAll();
};

// ── Search / Filter ───────────────────────────────────────────────────────────
document.getElementById('searchInput').addEventListener('input', renderTable);
document.getElementById('filterStatus').addEventListener('change', () => {
  updateStatCardHighlight(document.getElementById('filterStatus').value);
  renderTable();
});

// Click a stat card to filter
window.filterByStatus = function(status) {
  document.getElementById('filterStatus').value = status;
  updateStatCardHighlight(status);
  renderTable();
};

function updateStatCardHighlight(status) {
  const map = { '': 'total', 'Applied': 'applied', 'Interview': 'interview', 'Offer': 'offer', 'Rejected': 'rejected' };
  document.querySelectorAll('.stat-card').forEach(el => el.classList.remove('active'));
  const key = map[status];
  if (key) {
    const card = document.querySelector(`.stat-card.${key}`);
    if (card) card.classList.add('active');
  }
}

// ── Export CSV ────────────────────────────────────────────────────────────────
document.getElementById('exportBtn').addEventListener('click', () => {
  const headers = ['Company','Job Title','Status','Date Applied','Location','URL','Notes'];
  const rows = apps.map(a => [
    a.company, a.jobTitle, a.status, a.date, a.location, a.url, a.notes
  ].map(v => `"${(v||'').replace(/"/g,'""')}"`));

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `applications-${new Date().toISOString().slice(0,10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

// ── Follow-Up Email ───────────────────────────────────────────────────────────
const NO_REPLY_PATTERNS = [
  'noreply', 'no-reply', 'donotreply', 'do-not-reply', 'notifications',
  'automated', 'bounce', 'mailer-daemon', 'postmaster'
];

// Known ATS domains — their From address is NOT the company's real email
const ATS_DOMAINS = [
  'greenhouse.io', 'lever.co', 'workday.com', 'icims.com', 'taleo.net',
  'bamboohr.com', 'jobvite.com', 'smartrecruiters.com', 'paycom.com',
  'paylocity.com', 'successfactors.com', 'myworkdayjobs.com', 'ultipro.com',
  'adp.com', 'linkedin.com', 'indeed.com', 'ziprecruiter.com'
];

function isSystemEmail(email) {
  if (!email) return true;
  const lower = email.toLowerCase();
  if (NO_REPLY_PATTERNS.some(p => lower.includes(p))) return true;
  const domain = lower.split('@')[1] || '';
  if (ATS_DOMAINS.some(d => domain.includes(d))) return true;
  return false;
}

function guessCompanyEmail(app) {
  // Try to extract domain from job URL
  if (app.url) {
    try {
      const domain = new URL(app.url).hostname.replace(/^www\./, '');
      // Skip if it's a job board
      const boards = ['linkedin.com','indeed.com','ziprecruiter.com','glassdoor.com',
                      'monster.com','careerbuilder.com','simplyhired.com'];
      if (!boards.some(b => domain.includes(b))) {
        return { email: `careers@${domain}`, source: `guessed from job URL (${domain})` };
      }
    } catch (_) {}
  }
  // Try notes for any email-like string
  if (app.notes) {
    const match = app.notes.match(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/i);
    if (match && !isSystemEmail(match[0])) {
      return { email: match[0], source: 'found in your notes' };
    }
  }
  return null;
}

// Populate account selectors
function loadAccountSelectors() {
  chrome.storage.local.get('gmailAccounts', (d) => {
    const accounts = d.gmailAccounts || [];
    const sel = document.getElementById('fuFromEmail');
    if (!sel) return;
    sel.innerHTML = '<option value="">Default (will prompt sign-in)</option>';
    accounts.forEach(acc => {
      const opt = document.createElement('option');
      opt.value = acc.email;
      opt.textContent = acc.email + (acc.isDefault ? ' ★' : '');
      if (acc.isDefault) opt.selected = true;
      sel.appendChild(opt);
    });
  });
}
loadAccountSelectors();

window.openFollowUp = async function(id) {
  const app = apps.find(a => a.id === id);
  if (!app) return;

  const today     = new Date();
  const daysSince = app.date ? Math.floor((today - new Date(app.date)) / 86400000) : null;

  // Reset modal
  const modal = document.getElementById('followUpModal');
  document.getElementById('fuSub').textContent =
    `${app.jobTitle || 'Position'} at ${app.company} · applied ${daysSince !== null ? daysSince + ' days ago' : 'recently'}`;
  document.getElementById('fuEmail').value   = '';
  document.getElementById('fuSubject').value = '';
  document.getElementById('fuBody').value    = '';
  document.getElementById('fuStatus').textContent = '';
  document.getElementById('fuWarning').style.display = 'none';
  // Reset attachment panels
  document.getElementById('fuAttachResume').checked = false;
  document.getElementById('fuAttachCoverLetter').checked = false;
  document.getElementById('fuResumePreview').style.display = 'none';
  document.getElementById('fuCLPanel').style.display = 'none';
  document.getElementById('fuCLPreview').value = '';
  document.getElementById('fuCLStatus').textContent = '';
  modal.dataset.appId = id;

  // Smart email pre-fill
  const stored = app.recruiterEmail || '';
  if (stored && !isSystemEmail(stored)) {
    document.getElementById('fuEmail').value = stored;
  } else {
    const guess = guessCompanyEmail(app);
    if (guess) {
      document.getElementById('fuEmail').value = guess.email;
      const warning = document.getElementById('fuWarning');
      warning.textContent = `⚠️ The original confirmation email was a no-reply or ATS address. We've suggested "${guess.email}" (${guess.source}). Please verify before sending.`;
      warning.style.display = 'block';
    } else {
      const warning = document.getElementById('fuWarning');
      warning.textContent = `⚠️ We couldn't find a contact email. Please enter the recruiter or careers@ email manually.`;
      warning.style.display = 'block';
    }
  }

  showModal(modal);

  // Generate the follow-up email in the background
  const genBtn = document.getElementById('fuSendBtn');
  genBtn.disabled = true;
  genBtn.textContent = '⏳ Generating...';
  document.getElementById('fuBody').placeholder = 'Generating your follow-up...';

  try {
    const profile = window._profile || {};
    // Fetch full profile for better email generation
    const fullProfile = await new Promise(r => chrome.storage.local.get([
      'apiKey','geminiKey','groqKey','aiProvider','fullName','email','phone','jobTitle','resume'
    ], r));

    const result = await chrome.runtime.sendMessage({
      type: 'GENERATE_FOLLOWUP',
      profile: { ...profile, ...fullProfile },
      application: {
        company:   app.company,
        jobTitle:  app.jobTitle,
        date:      app.date,
        daysSince: daysSince,
        notes:     app.notes
      }
    });

    if (result.error) {
      document.getElementById('fuBody').placeholder = 'Generation failed — write your own message above.';
    } else {
      document.getElementById('fuSubject').value = result.subject || '';
      document.getElementById('fuBody').value    = result.body    || '';
    }
  } catch (e) {
    document.getElementById('fuBody').placeholder = 'Could not generate — write your message manually.';
  }

  genBtn.disabled = false;
  genBtn.textContent = '🚀 Send Follow-Up';
};

// Resume toggle — show filename preview
document.getElementById('fuAttachResume').addEventListener('change', (e) => {
  const panel = document.getElementById('fuResumePreview');
  panel.style.display = e.target.checked ? 'block' : 'none';
  if (e.target.checked) {
    chrome.storage.local.get(['pdfName'], (d) => {
      document.getElementById('fuResumeFilename').textContent =
        d.pdfName ? `📄 ${d.pdfName}` : '⚠️ No resume saved — upload one in Settings first.';
    });
  }
});

// Cover letter toggle — show panel
document.getElementById('fuAttachCoverLetter').addEventListener('change', (e) => {
  document.getElementById('fuCLPanel').style.display = e.target.checked ? 'block' : 'none';
});

// Generate / regenerate cover letter
document.getElementById('fuCLRegenBtn').addEventListener('click', generateCLPreview);

async function generateCLPreview() {
  const statusEl  = document.getElementById('fuCLStatus');
  const previewEl = document.getElementById('fuCLPreview');
  const regenBtn  = document.getElementById('fuCLRegenBtn');
  const clStyle   = document.getElementById('fuCLStyle').value;
  const appId     = document.getElementById('followUpModal').dataset.appId;
  const app       = apps.find(a => a.id === appId);

  regenBtn.disabled = true;
  statusEl.textContent = '⏳ Generating...';
  previewEl.value = '';
  previewEl.placeholder = 'Generating your cover letter...';

  const fullProfile = await new Promise(r => chrome.storage.local.get(
    ['apiKey','geminiKey','groqKey','aiProvider','fullName','pdfBase64','jobTitle','resume'], r
  ));

  try {
    const result = await chrome.runtime.sendMessage({
      type:           'GENERATE_COVER_LETTER',
      profile:        fullProfile,
      jobDescription: app ? `${app.jobTitle || ''} at ${app.company || ''}${app.notes ? '\n' + app.notes : ''}` : '',
      style:          clStyle
    });
    if (result.error) throw new Error(result.error);
    previewEl.value = result.text || '';
    previewEl.placeholder = '';
    statusEl.textContent = '✅ Ready — edit if needed';
    statusEl.style.color = '#16a34a';
  } catch (err) {
    statusEl.textContent = '❌ Failed — check API key in Settings';
    statusEl.style.color = '#b91c1c';
    previewEl.placeholder = 'Generation failed. Try again.';
  }
  regenBtn.disabled = false;
}

// Close modal
document.getElementById('fuCancelBtn').addEventListener('click', () => {
  hideModal('followUpModal');
});
document.getElementById('followUpModal').addEventListener('click', (e) => {
  if (e.target === document.getElementById('followUpModal')) {
    hideModal('followUpModal');
  }
});

// Send follow-up
document.getElementById('fuSendBtn').addEventListener('click', async () => {
  const toEmail  = document.getElementById('fuEmail').value.trim();
  const subject  = document.getElementById('fuSubject').value.trim();
  const body     = document.getElementById('fuBody').value.trim();
  const statusEl = document.getElementById('fuStatus');

  if (!toEmail) {
    statusEl.textContent = '❌ Please enter a recipient email.';
    statusEl.style.color = '#b91c1c'; return;
  }
  if (!body) {
    statusEl.textContent = '❌ Message is empty.';
    statusEl.style.color = '#b91c1c'; return;
  }

  const btn = document.getElementById('fuSendBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Sending...';
  statusEl.textContent = '';

  const fullProfile = await new Promise(r => chrome.storage.local.get(
    ['apiKey','geminiKey','groqKey','aiProvider','gmailClientId','fullName','pdfBase64','pdfName'], r
  ));

  const attachResume = document.getElementById('fuAttachResume').checked;
  const attachCL     = document.getElementById('fuAttachCoverLetter').checked;

  // Use whatever is in the preview textarea (user may have edited it)
  const coverLetterText = attachCL
    ? (document.getElementById('fuCLPreview').value.trim() || null)
    : null;

  // Warn if cover letter was requested but preview is empty
  if (attachCL && !coverLetterText) {
    statusEl.textContent = '⚠️ Click Generate first to create your cover letter.';
    statusEl.style.color = '#92400e';
    btn.disabled = false; btn.textContent = '🚀 Send Follow-Up'; return;
  }

  let result;
  try {
    result = await chrome.runtime.sendMessage({
      type:            'SEND_FOLLOWUP',
      to:              toEmail,
      subject:         subject,
      body:            body,
      pdfBase64:       attachResume ? (fullProfile.pdfBase64 || null) : null,
      pdfName:         attachResume ? (fullProfile.pdfName   || 'resume.pdf') : null,
      coverLetterText: coverLetterText,
      senderName:      fullProfile.fullName || '',
      fromEmail:       document.getElementById('fuFromEmail')?.value || null
    });
  } catch (e) {
    statusEl.textContent = '❌ ' + e.message;
    statusEl.style.color = '#b91c1c';
    btn.disabled = false; btn.textContent = '🚀 Send Follow-Up'; return;
  }

  btn.disabled = false; btn.textContent = '🚀 Send Follow-Up';

  if (result.error) {
    statusEl.textContent = '❌ ' + result.error;
    statusEl.style.color = '#b91c1c';
  } else {
    statusEl.textContent = '✅ Follow-up sent!';
    statusEl.style.color = '#16a34a';

    // Store recruiter email on app for next time + mark follow-up sent
    const appId = document.getElementById('followUpModal').dataset.appId;
    const app   = apps.find(a => a.id === appId);
    if (app) {
      app.recruiterEmail  = toEmail;
      app.lastFollowUp    = new Date().toISOString().slice(0, 10);
      app.notes = app.notes
        ? app.notes + `\nFollow-up sent ${new Date().toLocaleDateString()}`
        : `Follow-up sent ${new Date().toLocaleDateString()}`;
      save(); renderAll();
    }
    setTimeout(() => hideModal('followUpModal'), 2000);
  }
});

// ── Tailored Resume History ───────────────────────────────────────────────────
function findResumeVersion(app) {
  if (!app.company) return null;
  const c = app.company.toLowerCase().trim();
  return tailoredHistory.find(h => {
    if (!h.company) return false;
    const hc = h.company.toLowerCase().trim();
    return hc.includes(c) || c.includes(hc);
  }) || null;
}

window.viewResume = function(id) {
  const app = apps.find(a => a.id === id);
  const h = app && findResumeVersion(app);
  if (!h) return;

  document.getElementById('rmSub').textContent =
    `${h.jobTitle || app.jobTitle || 'Position'} at ${h.company || app.company} · saved ${formatDate(h.date)}`;
  document.getElementById('rmScore').textContent =
    (h.scoreBefore != null && h.scoreAfter != null)
      ? `🎯 ATS Match: ${h.scoreBefore} → ${h.scoreAfter}`
      : (h.scoreAfter != null ? `🎯 ATS Match: ${h.scoreAfter}` : '');
  document.getElementById('rmResume').value = h.resumeText || '';

  const clField = document.getElementById('rmCLField');
  if (h.coverLetter) {
    document.getElementById('rmCL').value = h.coverLetter;
    clField.style.display = 'block';
  } else {
    clField.style.display = 'none';
  }

  showModal('resumeModal');
};

document.getElementById('rmCloseBtn')?.addEventListener('click', () => {
  hideModal('resumeModal');
});
document.getElementById('resumeModal')?.addEventListener('click', (e) => {
  if (e.target === document.getElementById('resumeModal')) {
    hideModal('resumeModal');
  }
});

document.getElementById('rmCopyBtn')?.addEventListener('click', () => {
  const text = document.getElementById('rmResume').value;
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById('rmCopyBtn');
    btn.textContent = '✅ Copied!';
    setTimeout(() => { btn.textContent = '📋 Copy Resume'; }, 2000);
  });
});

document.getElementById('rmTxtBtn')?.addEventListener('click', () => {
  const text = document.getElementById('rmResume').value;
  if (!text) return;
  const blob = new Blob([text], { type: 'text/plain' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = 'resume_version.txt';
  a.click();
  URL.revokeObjectURL(url);
});

// ── A/B Cover Letter Analytics ────────────────────────────────────────────────
function updateABAnalytics() {
  const tracked = apps.filter(a => a.coverLetterStyle === 'A' || a.coverLetterStyle === 'B');
  const aApps = tracked.filter(a => a.coverLetterStyle === 'A');
  const bApps = tracked.filter(a => a.coverLetterStyle === 'B');

  // Need at least 3 of each to show anything meaningful
  if (aApps.length < 1 && bApps.length < 1) {
    document.getElementById('abAnalytics').style.display = 'none';
    return;
  }

  document.getElementById('abAnalytics').style.display = 'block';

  const responseRate = (arr) => {
    const responded = arr.filter(a => a.gotResponse === 'yes' || ['Interview','Offer'].includes(a.status)).length;
    return arr.length > 0 ? Math.round((responded / arr.length) * 100) : 0;
  };

  const aRate = responseRate(aApps);
  const bRate = responseRate(bApps);

  const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setEl('abACount', aApps.length);
  setEl('abBCount', bApps.length);
  setEl('abARate', aApps.length >= 3 ? `${aRate}% response rate` : `${aApps.length} sent (need 3+ for stats)`);
  setEl('abBRate', bApps.length >= 3 ? `${bRate}% response rate` : `${bApps.length} sent (need 3+ for stats)`);

  if (aApps.length >= 3 && bApps.length >= 3) {
    const diff = Math.abs(aRate - bRate);
    const winner = aRate > bRate ? 'A (Achievement)' : bRate > aRate ? 'B (Story)' : null;
    setEl('abInsight', winner
      ? `Style ${winner} is getting ${diff}% more responses. Consider using it more.`
      : 'Both styles are performing equally so far.');
  } else {
    setEl('abInsight', 'Keep sending applications to get meaningful A/B data.');
  }
}

// ── Gmail Sync ────────────────────────────────────────────────────────────────
let gmailDetectedApps = [];

document.getElementById('syncGmailBtn')?.addEventListener('click', async () => {
  const btn = document.getElementById('syncGmailBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Syncing...';

  let result;
  try {
    result = await chrome.runtime.sendMessage({
      type: 'SYNC_GMAIL',
      profile: window._profile || {}
    });
  } catch (e) {
    alert('Gmail sync failed: ' + e.message);
    btn.disabled = false; btn.textContent = '📧 Sync Gmail'; return;
  }

  btn.disabled = false; btn.textContent = '📧 Sync Gmail';

  if (result.error) { alert('Gmail sync error: ' + result.error); return; }

  const detected = result.applications || [];
  if (detected.length === 0) {
    alert('No application emails found in your Gmail.');
    return;
  }

  // De-duplicate against existing tracker entries
  gmailDetectedApps = detected.filter(d => {
    return !apps.some(a =>
      a.company.toLowerCase().includes(d.company.toLowerCase()) ||
      d.company.toLowerCase().includes(a.company.toLowerCase())
    );
  });

  if (gmailDetectedApps.length === 0) {
    alert('All detected applications are already in your tracker.');
    return;
  }

  // Show preview modal
  const list = document.getElementById('gmailAppList');
  list.innerHTML = gmailDetectedApps.map((app, i) => `
    <div style="display:flex;align-items:center;gap: var(--sp-3);padding: var(--sp-2) 0;border-bottom:1px solid var(--hairline-soft);">
      <input type="checkbox" id="ga${i}" checked style="flex-shrink:0" />
      <label for="ga${i}" style="cursor:pointer;flex:1">
        <div style="font-size:13px;font-weight:600;">${esc(app.company)}</div>
        <div style="font-size:11px;color:var(--ink-secondary);">${esc(app.jobTitle || 'Unknown role')} · ${esc(app.date)} · <span style="color:${
          app.status === 'Rejected' ? '#b91c1c' : app.status === 'Offer' ? '#065f46' :
          app.status === 'Interview' ? '#92400e' : '#0369a1'}">${esc(app.status)}</span></div>
        ${app.notes ? `<div style="font-size:10px;color:var(--ink-secondary);">${esc(app.notes)}</div>` : ''}
      </label>
    </div>
  `).join('');

  showModal('gmailSyncModal');
  document.getElementById('gmailSyncModal').scrollIntoView({ behavior: 'smooth' });
});

document.getElementById('gmailModalClose')?.addEventListener('click', () => {
  hideModal('gmailSyncModal');
});
document.getElementById('gmailCancelBtn')?.addEventListener('click', () => {
  hideModal('gmailSyncModal');
});

document.getElementById('gmailImportBtn')?.addEventListener('click', () => {
  let imported = 0;
  gmailDetectedApps.forEach((app, i) => {
    const cb = document.getElementById(`ga${i}`);
    if (!cb?.checked) return;
    apps.unshift({
      id:       genId(),
      company:  app.company  || '',
      jobTitle: app.jobTitle || '',
      status:   app.status   || 'Applied',
      date:     app.date     || new Date().toISOString().slice(0, 10),
      url:      '',
      location: '',
      notes:    app.notes    || ''
    });
    imported++;
  });
  save();
  renderAll();
  updateABAnalytics();
  hideModal('gmailSyncModal');
  if (imported > 0) {
    const notice = document.createElement('div');
    notice.style.cssText = 'position:fixed;top:16px;right:16px;background:#f0fdf4;border:1px solid var(--hairline);border-radius: var(--r-md);padding: var(--sp-3) var(--sp-4);font-size:13px;font-weight:500;color:#15803d;z-index:999;box-shadow:0 2px 8px rgba(0,0,0,0.1)';
    notice.textContent = `✅ Imported ${imported} application${imported !== 1 ? 's' : ''} from Gmail`;
    document.body.appendChild(notice);
    setTimeout(() => notice.remove(), 3500);
  }
});

// ── Listen for quick-log messages from popup ──────────────────────────────────
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'QUICK_LOG') {
    const entry = {
      id:       genId(),
      company:  msg.company  || '',
      jobTitle: msg.jobTitle || '',
      status:   'Applied',
      date:     new Date().toISOString().slice(0, 10),
      url:      msg.url      || '',
      location: '',
      notes:    ''
    };
    apps.unshift(entry);
    save();
    renderAll();
    // Open edit form so user can fill in details
    window.editApp(entry.id);
  }
});
