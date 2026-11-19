// tracker.js — Job Tracker
//
// One list, one storage key. An entry is a job you care about; `status` says
// how far along it is. "Saved" is a bookmark (no application sent yet);
// everything else is a real application. Saving and applying therefore share
// the same record, so marking a saved job applied is a status change rather
// than a move between two stores.
//
// Storage: chrome.storage.local['jobs'] — array of:
//   { id, title, company, location, url, urlKey, status,
//     savedAt (YYYY-MM-DD), appliedAt (YYYY-MM-DD | ''), notes, source }
//
// `urlKey` is the canonical form of `url` and is the dedupe key. It is written
// by whoever creates the entry (popup or this page) so the two agree.

const STORE_KEY = 'jobs';
const STATUSES = ['Saved', 'Applied', 'Interview', 'Offer', 'Rejected', 'Withdrawn'];

let jobs = [];
let sortKey = 'date';
let sortDir = -1;          // -1 = newest / Z-A first
let writingLocally = false; // suppresses our own storage event

// ── URL canonicalization ─────────────────────────────────────────────────────
// Must match jafCanonicalUrl() in popup.js — the two produce the dedupe key.
const TRACKING_PARAMS = /^(utm_|gclid$|fbclid$|source$|src$|ref$|mcid$|ss$)/i;

function canonicalUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol)) return '';
    url.hash = '';
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
    return url.href;
  } catch (_) {
    return raw.toLowerCase();
  }
}

// ── Load ─────────────────────────────────────────────────────────────────────
chrome.storage.local.get(STORE_KEY, (d) => {
  jobs = normalize(d[STORE_KEY]);
  renderAll();
  flashFromQuery();
});

// Another surface (the popup's Save Job) may write while this tab is open.
// Without this the in-memory copy here would overwrite that entry on the next
// local save.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[STORE_KEY] || writingLocally) return;
  jobs = normalize(changes[STORE_KEY].newValue);
  renderAll();
});

function normalize(value) {
  if (!Array.isArray(value)) return [];
  return value.map(entry => ({
    id:        entry.id || genId(),
    title:     entry.title    || '',
    company:   entry.company  || '',
    location:  entry.location || '',
    url:       entry.url      || '',
    urlKey:    entry.urlKey   || canonicalUrl(entry.url || ''),
    status:    STATUSES.includes(entry.status) ? entry.status : 'Saved',
    savedAt:   entry.savedAt   || today(),
    appliedAt: entry.appliedAt || '',
    notes:     entry.notes     || '',
    source:    entry.source    || 'manual',
    // Sync bookkeeping. statusChangedAt moves ONLY when status moves, which is
    // what lets a merge tell a stale row from a deliberate correction.
    statusChangedAt: entry.statusChangedAt || entry.updatedAt || nowIso(),
    updatedAt:       entry.updatedAt       || nowIso(),
    deletedAt:       entry.deletedAt       || null
  })).filter(entry => !entry.deletedAt);
}

function save() {
  writingLocally = true;
  const done = () => { writingLocally = false; };
  // JafStorage marks the group dirty so the sync engine picks the write up.
  // Falls back to a raw write when the module is not loaded, so the tracker
  // page keeps working on its own.
  if (globalThis.JafStorage) JafStorage.set({ [STORE_KEY]: jobs }).then(done, done);
  else chrome.storage.local.set({ [STORE_KEY]: jobs }, done);
}

// Deleted rows are kept, separately from the live list, until a sync has
// carried the tombstone to the other device.
function tombstone(job) {
  chrome.storage.local.get('jobTombstones', (d) => {
    const stones = Array.isArray(d.jobTombstones) ? d.jobTombstones : [];
    stones.push({ id: job.id, urlKey: job.urlKey || '', deletedAt: job.deletedAt });
    // 90 days matches the server-side purge window in the schema.
    const cutoff = Date.now() - 90 * 86400000;
    const kept = stones.filter(s => Date.parse(s.deletedAt) >= cutoff);
    chrome.storage.local.set({ jobTombstones: kept });
  });
}

function genId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function nowIso() {
  return new Date().toISOString();
}

// Stamp a mutation. `statusMoved` is the whole point: an edit to notes must not
// disturb statusChangedAt, or a stale device could win a status merge simply by
// having typed a note more recently.
function touch(job, statusMoved) {
  job.updatedAt = nowIso();
  if (statusMoved) job.statusChangedAt = job.updatedAt;
  return job;
}

function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatDate(value) {
  if (!value) return '—';
  const [y, m, d] = String(value).split('-');
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  if (!y || !m || !d) return value;
  return `${months[parseInt(m, 10) - 1]} ${parseInt(d, 10)}, ${y}`;
}

// The date that matters for a row: when you applied, or when you saved it.
function rowDate(job) {
  return job.status === 'Saved' ? job.savedAt : (job.appliedAt || job.savedAt);
}

function daysSince(value) {
  if (!value) return null;
  const then = new Date(`${value}T00:00:00`);
  if (isNaN(then)) return null;
  return Math.floor((new Date().setHours(0, 0, 0, 0) - then.getTime()) / 86400000);
}

// scrollIntoView is missing in some embedding contexts; scrolling is a nicety,
// never a reason to abort the action that requested it.
function scrollTo(el, block) {
  try { el.scrollIntoView({ behavior: 'smooth', block }); } catch (_) {}
}

function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ── Render ───────────────────────────────────────────────────────────────────
function renderAll() {
  updateStats();
  renderTable();
}

function updateStats() {
  const count = (status) => jobs.filter(j => j.status === status).length;
  document.getElementById('statAll').textContent       = jobs.length;
  document.getElementById('statSaved').textContent     = count('Saved');
  document.getElementById('statApplied').textContent   = count('Applied');
  document.getElementById('statInterview').textContent = count('Interview');
  document.getElementById('statOffer').textContent     = count('Offer');
  document.getElementById('statRejected').textContent  = count('Rejected');
}

function renderTable() {
  const search = document.getElementById('searchInput').value.trim().toLowerCase();
  const filter = document.getElementById('filterStatus').value;

  const filtered = jobs.filter(job => {
    const haystack = [job.title, job.company, job.location, job.notes]
      .join(' ').toLowerCase();
    return (!search || haystack.includes(search)) && (!filter || job.status === filter);
  });

  filtered.sort((a, b) => {
    let av, bv;
    if (sortKey === 'date') { av = rowDate(a) || ''; bv = rowDate(b) || ''; }
    else if (sortKey === 'status') {
      av = String(STATUSES.indexOf(a.status)).padStart(2, '0');
      bv = String(STATUSES.indexOf(b.status)).padStart(2, '0');
    } else {
      av = String(a[sortKey] || '').toLowerCase();
      bv = String(b[sortKey] || '').toLowerCase();
    }
    return av < bv ? sortDir : av > bv ? -sortDir : 0;
  });

  const tbody = document.getElementById('jobTable');
  const empty = document.getElementById('emptyState');

  if (!filtered.length) {
    tbody.innerHTML = '';
    empty.style.display = 'block';
    empty.innerHTML = jobs.length
      ? '<b>No matches.</b><br />Try a different search or status filter.'
      : '<b>Nothing here yet.</b><br />Open a job posting and hit <b>Save Job</b> in the extension popup, or use <b>+ Add</b> above.';
    return;
  }

  empty.style.display = 'none';

  tbody.innerHTML = filtered.map(job => {
    const age = daysSince(rowDate(job));
    const ageLabel = age === null ? '' : age === 0 ? 'today' : `${age}d ago`;
    const statusClass = 's-' + job.status.toLowerCase();

    return `
    <tr data-id="${esc(job.id)}">
      <td>
        <div class="role">${esc(job.title || 'Untitled role')}</div>
        <div class="company">${job.company ? esc(job.company) : '<span class="muted">Company not captured</span>'}</div>
      </td>
      <td>${job.location ? esc(job.location) : '<span class="muted">—</span>'}</td>
      <td>
        <select class="status-select ${statusClass}" data-act="status" data-id="${esc(job.id)}">
          ${STATUSES.map(s => `<option value="${s}"${job.status === s ? ' selected' : ''}>${s}</option>`).join('')}
        </select>
      </td>
      <td>
        ${formatDate(rowDate(job))}
        ${ageLabel ? `<div class="sub">${job.status === 'Saved' ? 'saved ' : ''}${ageLabel}</div>` : ''}
      </td>
      <td class="notes-cell" title="${esc(job.notes)}">${job.notes ? esc(job.notes) : '<span class="muted">—</span>'}</td>
      <td>
        <div class="row-actions">
          ${job.url ? `<button class="btn-icon" data-act="open" data-id="${esc(job.id)}" title="Open the original posting" aria-label="Open the original posting"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg></button>` : ''}
          ${job.status === 'Saved' ? `<button class="btn-mini" data-act="applied" data-id="${esc(job.id)}" title="Mark as applied">Mark applied</button>` : ''}
          <button class="btn-icon" data-act="edit" data-id="${esc(job.id)}" title="Edit" aria-label="Edit"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button>
          <button class="btn-icon" data-act="delete" data-id="${esc(job.id)}" title="${job.status === 'Saved' ? 'Unsave' : 'Delete'}" aria-label="${job.status === 'Saved' ? 'Unsave' : 'Delete'}"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button>
        </div>
      </td>
    </tr>`;
  }).join('');
}

// ── Row actions (delegated — no inline handlers, so no CSP/escaping traps) ───
document.getElementById('jobTable').addEventListener('click', (event) => {
  const button = event.target.closest('[data-act]');
  if (!button || button.tagName === 'SELECT') return;
  const job = jobs.find(j => j.id === button.dataset.id);
  if (!job) return;

  switch (button.dataset.act) {
    case 'open':
      if (job.url) chrome.tabs.create({ url: job.url });
      break;
    case 'applied':
      job.status = 'Applied';
      job.appliedAt = job.appliedAt || today();
      touch(job, true);
      save();
      renderAll();
      toast(`Marked applied: ${job.title || 'entry'}`);
      break;
    case 'edit':
      openForm(job);
      break;
    case 'delete': {
      const label = job.status === 'Saved' ? 'Remove this saved job?' : 'Delete this entry?';
      if (!confirm(label)) return;
      // Soft delete. A hard delete would be resurrected by any device that
      // still holds the row; the tombstone is what makes a delete stick.
      job.deletedAt = nowIso();
      touch(job, false);
      tombstone(job);
      jobs = jobs.filter(j => j.id !== job.id);
      save();
      renderAll();
      toast(job.status === 'Saved' ? 'Removed from saved' : 'Entry deleted');
      break;
    }
  }
});

document.getElementById('jobTable').addEventListener('change', (event) => {
  const select = event.target.closest('select[data-act="status"]');
  if (!select) return;
  const job = jobs.find(j => j.id === select.dataset.id);
  if (!job) return;
  const moved = job.status !== select.value;
  job.status = select.value;
  // Moving off "Saved" for the first time stamps the application date.
  if (job.status !== 'Saved' && !job.appliedAt) job.appliedAt = today();
  if (job.status === 'Saved') job.appliedAt = '';
  touch(job, moved);
  save();
  renderAll();
});

// ── Sort ─────────────────────────────────────────────────────────────────────
document.querySelectorAll('th.sortable').forEach(th => {
  th.addEventListener('click', () => {
    const key = th.dataset.sort;
    if (sortKey === key) sortDir *= -1;
    else { sortKey = key; sortDir = key === 'date' ? -1 : 1; }
    renderTable();
  });
});

// ── Search / filter ──────────────────────────────────────────────────────────
document.getElementById('searchInput').addEventListener('input', renderTable);
document.getElementById('filterStatus').addEventListener('change', () => {
  highlightStatCard(document.getElementById('filterStatus').value);
  renderTable();
});

document.querySelectorAll('.stat-card').forEach(card => {
  card.addEventListener('click', () => {
    const status = card.dataset.status;
    document.getElementById('filterStatus').value = status;
    highlightStatCard(status);
    renderTable();
  });
});

function highlightStatCard(status) {
  document.querySelectorAll('.stat-card').forEach(card => {
    card.classList.toggle('active', card.dataset.status === status);
  });
}

// ── Add / edit form ──────────────────────────────────────────────────────────
function openForm(job) {
  const form = document.getElementById('addForm');
  document.getElementById('formTitle').textContent = job ? 'Edit Entry' : 'Add Entry';
  document.getElementById('editId').value     = job ? job.id : '';
  document.getElementById('fTitle').value     = job ? job.title    : '';
  document.getElementById('fCompany').value   = job ? job.company  : '';
  document.getElementById('fLocation').value  = job ? job.location : '';
  document.getElementById('fUrl').value       = job ? job.url      : '';
  document.getElementById('fStatus').value    = job ? job.status   : 'Saved';
  document.getElementById('fSavedAt').value   = job ? job.savedAt  : today();
  document.getElementById('fAppliedAt').value = job ? job.appliedAt : '';
  document.getElementById('fNotes').value     = job ? job.notes    : '';
  form.classList.add('open');
  scrollTo(form, 'nearest');
  document.getElementById('fTitle').focus();
}

function closeForm() {
  document.getElementById('addForm').classList.remove('open');
}

document.getElementById('addBtn').addEventListener('click', () => openForm(null));
document.getElementById('cancelBtn').addEventListener('click', closeForm);

document.getElementById('saveBtn').addEventListener('click', () => {
  const title = document.getElementById('fTitle').value.trim();
  const url   = document.getElementById('fUrl').value.trim();
  if (!title) { document.getElementById('fTitle').focus(); toast('A role title is required'); return; }

  const editId = document.getElementById('editId').value;
  const status = document.getElementById('fStatus').value;
  const urlKey = canonicalUrl(url);

  // Dedupe on the way in: a manual add whose URL already exists edits that
  // entry instead of creating a second row for the same posting.
  if (!editId && urlKey) {
    const existing = jobs.find(j => j.urlKey && j.urlKey === urlKey);
    if (existing) {
      toast('That URL is already tracked — opened it for editing.');
      openForm(existing);
      return;
    }
  }

  const appliedAt = document.getElementById('fAppliedAt').value
    || (status !== 'Saved' ? today() : '');

  const entry = {
    id:        editId || genId(),
    title,
    company:   document.getElementById('fCompany').value.trim(),
    location:  document.getElementById('fLocation').value.trim(),
    url,
    urlKey,
    status,
    savedAt:   document.getElementById('fSavedAt').value || today(),
    appliedAt: status === 'Saved' ? '' : appliedAt,
    notes:     document.getElementById('fNotes').value.trim(),
    source:    editId ? (jobs.find(j => j.id === editId)?.source || 'manual') : 'manual'
  };

  const index = jobs.findIndex(j => j.id === entry.id);
  const prior = index !== -1 ? jobs[index] : null;
  entry.statusChangedAt = prior && prior.status === entry.status
    ? prior.statusChangedAt : nowIso();
  entry.updatedAt = nowIso();
  entry.deletedAt = null;
  if (index !== -1) jobs[index] = entry;
  else jobs.unshift(entry);

  save();
  renderAll();
  closeForm();
  toast(index !== -1 ? 'Entry updated' : 'Entry added');
});

// ── Export ───────────────────────────────────────────────────────────────────
document.getElementById('exportBtn').addEventListener('click', () => {
  const headers = ['Role', 'Company', 'Location', 'Status', 'Date Saved', 'Date Applied', 'URL', 'Notes'];
  const cell = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
  const rows = jobs.map(j => [
    j.title, j.company, j.location, j.status, j.savedAt, j.appliedAt, j.url, j.notes
  ].map(cell).join(','));

  const blob = new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `job-tracker-${today()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
});

// ── Highlight a row the popup just wrote (tracker.html?highlight=<id>) ───────
function flashFromQuery() {
  const id = new URLSearchParams(location.search).get('highlight');
  if (!id) return;
  const row = document.querySelector(`tr[data-id="${CSS.escape(id)}"]`);
  if (!row) return;
  row.classList.add('flash');
  scrollTo(row, 'center');
}
