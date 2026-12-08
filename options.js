const FIELDS = [
  'apiKey', 'geminiKey', 'groqKey', 'cerebrasKey', 'openrouterKey', 'deepseekKey',
  'cerebrasModel', 'openrouterModel', 'deepseekModel', 'aiProvider', 'fastProvider', 'qualityProvider', 'gmailClientId',

  // Basic profile
  'fullName','email','phone','linkedin',
  'streetAddress','city','state','zipCode','country','location','county',
  'jobTitle','yearsExp','salary','workAuth','portfolio','resume','instructions',
  'baseResumeTex', 'resumeFacts', 'answerBank',

  // Legal name & ID
  'legalFirstName','middleName','legalLastName','suffix',
  'dateOfBirth','ssn',
  'secondaryPhone','secondaryPhoneType',
  'driversLicenseNumber','driversLicenseExpiry',
  'referralSource','referralName',
  'availableStartDate',

  // Education
  'institutionType','institutionName','institutionCity','institutionState',
  'degree','graduationYear','major','minor','gpa','graduated',

  // Work preferences & eligibility
  'isOver18','hasTransportation','hasDriversLicense',
  'willingOvertime','willingWeekends','willingRelocate','willingTravel',
  'canLift','willingBackgroundCheck','willingDrugTest',
  'schedulePreference','felonyRecord','felonyDetails',
  'smsConsent','languages',

  // Voluntary / EEO / WOTC
  'gender','ethnicity','race','veteranStatus','disabilityStatus',
  'snapBenefits','tanfBenefits','ssiBenefits','unemployed27weeks','vocationalRehab'
];

// Every Settings write goes through JafStorage, which marks the keys that
// sync (SYNC and ENCRYPT tiers) for the next push and records a deletion as a
// tombstone. DEVICE keys (API keys, Gmail accounts) are never marked, so they
// never leave this machine. The raw fallback only runs if storage.js failed
// to load.
const save = (patch) => (globalThis.JafStorage ? JafStorage.set(patch) : chrome.storage.local.set(patch));
const drop = (keys) => (globalThis.JafStorage ? JafStorage.remove(keys) : chrome.storage.local.remove(keys));

// ── Load saved values ────────────────────────────────────────────────────────
chrome.storage.local.get([...FIELDS, 'pdfBase64', 'pdfName'], (data) => {
  FIELDS.forEach(id => {
    const el = document.getElementById(id);
    if (el && data[id]) el.value = data[id];
  });

  const provider = data.aiProvider || 'gemini';
  setProvider(provider);

  // Restore stored PDF indicator
  if (data.pdfBase64 && data.pdfName) {
    showPdfStored(data.pdfName);
  }

  // Make sure the base PDF and Resume Text match the saved .tex (instant when cached).
  if (data.baseResumeTex) syncFromTex();
});

if (globalThis.JafResumeSource) JafResumeSource.mount(document.getElementById('resumeSourceSwitch'));

// ── Provider tab switching ────────────────────────────────────────────────────
function setProvider(provider) {
  ['groq','gemini','claude'].forEach(p => {
    const tab = document.getElementById('tab' + p.charAt(0).toUpperCase() + p.slice(1));
    const sec = document.getElementById(p + 'Section');
    if (tab) tab.classList.toggle('active', provider === p);
    if (sec) sec.style.display = provider === p ? 'block' : 'none';
  });
}

document.getElementById('tabGroq')?.addEventListener('click',   () => setProvider('groq'));
document.getElementById('tabGemini')?.addEventListener('click', () => setProvider('gemini'));
document.getElementById('tabClaude')?.addEventListener('click', () => setProvider('claude'));

// ── Toggle key visibility ─────────────────────────────────────────────────────
function toggleVisibility(inputId, btnId) {
  const inp = document.getElementById(inputId);
  const btn = document.getElementById(btnId);
  if (!inp || !btn) return;
  if (inp.type === 'password') { inp.type = 'text'; btn.textContent = 'Hide'; }
  else { inp.type = 'password'; btn.textContent = 'Show'; }
}

document.getElementById('toggleKey')?.addEventListener('click',       () => toggleVisibility('apiKey',    'toggleKey'));
document.getElementById('toggleGeminiKey')?.addEventListener('click', () => toggleVisibility('geminiKey', 'toggleGeminiKey'));
document.getElementById('toggleGroqKey')?.addEventListener('click',   () => toggleVisibility('groqKey',   'toggleGroqKey'));
document.getElementById('toggleCerebrasKey')?.addEventListener('click',  () => toggleVisibility('cerebrasKey',  'toggleCerebrasKey'));
document.getElementById('toggleOpenrouterKey')?.addEventListener('click', () => toggleVisibility('openrouterKey', 'toggleOpenrouterKey'));
document.getElementById('toggleDeepseekKey')?.addEventListener('click',   () => toggleVisibility('deepseekKey',   'toggleDeepseekKey'));

// ── PDF Upload ────────────────────────────────────────────────────────────────
const pdfUploadArea = document.getElementById('pdfUploadArea');
const pdfFileInput  = document.getElementById('pdfFile');

function showPdfStored(name) {
  document.getElementById('pdfUploadArea').style.display = 'none';
  document.getElementById('pdfStored').style.display = 'flex';
  document.getElementById('pdfStoredName').textContent = name;
}

function showPdfUpload() {
  document.getElementById('pdfUploadArea').style.display = 'block';
  document.getElementById('pdfStored').style.display = 'none';
  pdfFileInput.value = '';
}

// Click to open file picker
pdfUploadArea.addEventListener('click', () => pdfFileInput.click());

// Drag-and-drop
pdfUploadArea.addEventListener('dragover', (e) => {
  e.preventDefault();
  pdfUploadArea.classList.add('drag-over');
});
pdfUploadArea.addEventListener('dragleave', () => pdfUploadArea.classList.remove('drag-over'));
pdfUploadArea.addEventListener('drop', (e) => {
  e.preventDefault();
  pdfUploadArea.classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (file?.type === 'application/pdf') processPdf(file);
});

// File selected
pdfFileInput.addEventListener('change', () => {
  const file = pdfFileInput.files[0];
  if (file) processPdf(file);
});

function processPdf(file) {
  if (file.size > 5 * 1024 * 1024) {
    alert('PDF is too large (max 5MB). Please compress it or use a smaller file.');
    return;
  }

  const label = document.getElementById('pdfLabel');
  label.textContent = 'Reading PDF...';

  const reader = new FileReader();
  reader.onload = (e) => {
    // Store raw base64 (strip data URL prefix)
    const base64 = e.target.result.split(',')[1];
    save({ pdfBase64: base64, pdfName: file.name }).then(() => {
      showPdfStored(file.name);
      label.textContent = 'Click to upload your resume PDF';
    });
  };
  reader.readAsDataURL(file);
}

// Remove stored PDF
document.getElementById('clearPdf').addEventListener('click', () => {
  drop(['pdfBase64', 'pdfName']).then(() => {
    showPdfUpload();
  });
});

// ── Certifications ────────────────────────────────────────────────────────────
const certUploadArea = document.getElementById('certUploadArea');
const certFileInput  = document.getElementById('certFile');
let certifications = [];

function renderCertList() {
  const list = document.getElementById('certList');
  if (!certifications.length) {
    list.innerHTML = '<p style="font-size:12px;color:var(--ink-secondary);margin: 0;">No certifications uploaded yet.</p>';
    return;
  }
  list.innerHTML = '';
  certifications.forEach((cert, i) => {
    const row = document.createElement('div');
    row.className = 'pdf-stored';
    row.style.display = 'flex';
    row.innerHTML = `
      <span class="pdf-stored-icon"></span>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${cert.name}</span>
      <span style="font-size:11px;color:var(--ink-secondary);margin-right: var(--sp-2);">${Math.round(cert.base64.length * 0.75 / 1024)} KB</span>
      <button class="btn-danger-sm" data-idx="${i}">Remove</button>`;
    row.querySelector('button').addEventListener('click', () => removeCert(i));
    list.appendChild(row);
  });
}

function saveCerts() {
  // certNames feeds the AI profile so it knows which certifications exist
  const certNames = certifications.map(c => c.name.replace(/\.pdf$/i, '')).join(', ');
  save({ certifications, certNames }).then(renderCertList);
}

function removeCert(i) {
  certifications.splice(i, 1);
  saveCerts();
}

function processCertFiles(files) {
  const pdfs = Array.from(files).filter(f => f.type === 'application/pdf');
  if (!pdfs.length) return;
  let pending = pdfs.length;
  pdfs.forEach(file => {
    if (file.size > 5 * 1024 * 1024) {
      alert(`"${file.name}" is too large (max 5MB per file).`);
      if (--pending === 0) saveCerts();
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      const base64 = e.target.result.split(',')[1];
      // Replace if a cert with the same filename already exists
      const existing = certifications.findIndex(c => c.name === file.name);
      if (existing !== -1) certifications[existing] = { name: file.name, base64 };
      else certifications.push({ name: file.name, base64 });
      if (--pending === 0) saveCerts();
    };
    reader.readAsDataURL(file);
  });
}

certUploadArea.addEventListener('click', () => certFileInput.click());
certUploadArea.addEventListener('dragover', (e) => { e.preventDefault(); certUploadArea.classList.add('drag-over'); });
certUploadArea.addEventListener('dragleave', () => certUploadArea.classList.remove('drag-over'));
certUploadArea.addEventListener('drop', (e) => {
  e.preventDefault();
  certUploadArea.classList.remove('drag-over');
  processCertFiles(e.dataTransfer.files);
});
certFileInput.addEventListener('change', () => {
  processCertFiles(certFileInput.files);
  certFileInput.value = '';
});

chrome.storage.local.get('certifications', (d) => {
  certifications = d.certifications || [];
  renderCertList();
});

// ── References ────────────────────────────────────────────────────────────────
const REF_FIELDS = ['name', 'title', 'company', 'phone', 'email', 'relationship'];
const REF_LABELS = {
  name: 'Full Name', title: 'Job Title', company: 'Company',
  phone: 'Phone', email: 'Email', relationship: 'Your Relationship'
};
const REF_PLACEHOLDERS = {
  name: 'Reference Name', title: 'Associate Professor', company: 'CSU Fresno',
  phone: '555-010-0100', email: 'reference@example.com', relationship: 'Research Supervisor'
};

function buildRefCard(index, data = {}) {
  const card = document.createElement('div');
  card.className = 'ref-card';
  card.dataset.refIndex = index;

  const title = document.createElement('h3');
  title.textContent = `Reference ${index + 1}`;
  card.appendChild(title);

  const grid = document.createElement('div');
  grid.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap: var(--sp-3);';

  REF_FIELDS.forEach(field => {
    const wrap = document.createElement('div');
    const lbl = document.createElement('label');
    lbl.textContent = REF_LABELS[field];
    lbl.style.cssText = 'display:block;font-size:12px;font-weight:500;margin-bottom: var(--sp-1);color:var(--ink-secondary);';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.id = `ref${index}_${field}`;
    inp.placeholder = REF_PLACEHOLDERS[field];
    inp.value = data[field] || '';
    inp.style.cssText = 'width:100%;padding: var(--sp-2) var(--sp-3);border:1px solid var(--hairline);border-radius: var(--r-sm);font-size:12px;font-family:inherit;background:var(--surface);box-sizing:border-box;';
    wrap.appendChild(lbl);
    wrap.appendChild(inp);

    // Full-width for relationship
    if (field === 'relationship') wrap.style.gridColumn = '1 / -1';
    grid.appendChild(wrap);
  });

  card.appendChild(grid);
  return card;
}

function loadRefs() {
  chrome.storage.local.get('references', (d) => {
    const refs = d.references || [{}, {}, {}];
    const container = document.getElementById('refsContainer');
    container.innerHTML = '';
    refs.forEach((ref, i) => container.appendChild(buildRefCard(i, ref)));
  });
}

function getRefs() {
  return [0, 1, 2].map(i => {
    const ref = {};
    REF_FIELDS.forEach(field => {
      const el = document.getElementById(`ref${i}_${field}`);
      ref[field] = el ? el.value.trim() : '';
    });
    return ref;
  });
}

loadRefs();

// ── Connected Gmail Accounts ──────────────────────────────────────────────────
function renderConnectedAccounts(accounts) {
  const list   = document.getElementById('connectedAccountsList');
  const noMsg  = document.getElementById('noAccountsMsg');

  if (!accounts || accounts.length === 0) {
    list.innerHTML = '';
    list.appendChild(noMsg);
    noMsg.style.display = 'block';
    return;
  }

  noMsg.style.display = 'none';
  list.innerHTML = accounts.map((acc, i) => `
    <div style="display:flex;align-items:center;gap: var(--sp-3);padding: var(--sp-3) var(--sp-3);background:#f8f8f8;border:1px solid var(--hairline);border-radius: var(--r-md);">
      <span style="font-size:16px;"></span>
      <div style="flex:1;">
        <div style="font-size:13px;font-weight:600;">${acc.email}</div>
        ${acc.name && acc.name !== acc.email ? `<div style="font-size:11px;color:var(--ink-secondary);">${acc.name}</div>` : ''}
      </div>
      ${acc.isDefault ? '<span style="font-size:10px;background:#d1fae5;color:#065f46;padding: var(--sp-1) var(--sp-2);border-radius: var(--r-pill);font-weight:600;">Default</span>' : `<button class="btn-secondary" onclick="setDefaultAccount(${i})" style="padding: var(--sp-1) var(--sp-3);font-size:11px;">Set Default</button>`}
      <button onclick="removeAccount(${i})" style="padding: var(--sp-1) var(--sp-2);background:#fee2e2;color:#b91c1c;border:none;border-radius: var(--r-sm);font-size:11px;cursor:pointer;">Remove</button>
    </div>
  `).join('');
}

// Load accounts on page open
chrome.storage.local.get('gmailAccounts', (d) => {
  renderConnectedAccounts(d.gmailAccounts || []);
});

// Add account
document.getElementById('addAccountBtn').addEventListener('click', async () => {
  const statusEl = document.getElementById('addAccountStatus');
  const btn = document.getElementById('addAccountBtn');
  btn.disabled = true;
  btn.textContent = 'Connecting...';
  statusEl.textContent = '';

  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: 'DETECT_GMAIL_ACCOUNT' });
  } catch (e) {
    statusEl.textContent = '' + e.message;
    statusEl.style.color = '#b91c1c';
    btn.disabled = false; btn.textContent = '+ Connect Account'; return;
  }

  btn.disabled = false; btn.textContent = '+ Connect Account';

  if (result.error) {
    statusEl.textContent = '' + result.error;
    statusEl.style.color = '#b91c1c'; return;
  }

  chrome.storage.local.get('gmailAccounts', (d) => {
    const accounts = d.gmailAccounts || [];
    // Avoid duplicates
    if (accounts.some(a => a.email === result.email)) {
      statusEl.textContent = `${result.email} is already connected.`;
      statusEl.style.color = '#92400e'; return;
    }
    accounts.push({ email: result.email, name: result.name, isDefault: accounts.length === 0 });
    save({ gmailAccounts: accounts }).then(() => {
      renderConnectedAccounts(accounts);
      statusEl.textContent = `Connected ${result.email}`;
      statusEl.style.color = '#16a34a';
    });
  });
});

window.removeAccount = function(index) {
  chrome.storage.local.get('gmailAccounts', (d) => {
    const accounts = (d.gmailAccounts || []).filter((_, i) => i !== index);
    // If we removed the default, make first remaining the default
    if (accounts.length > 0 && !accounts.some(a => a.isDefault)) accounts[0].isDefault = true;
    save({ gmailAccounts: accounts }).then(() => renderConnectedAccounts(accounts));
  });
};

window.setDefaultAccount = function(index) {
  chrome.storage.local.get('gmailAccounts', (d) => {
    const accounts = d.gmailAccounts || [];
    accounts.forEach((a, i) => { a.isDefault = (i === index); });
    save({ gmailAccounts: accounts }).then(() => renderConnectedAccounts(accounts));
  });
};

// ── Redirect URI display ──────────────────────────────────────────────────────
const redirectUri = chrome.identity.getRedirectURL();
document.getElementById('redirectUriDisplay').textContent = redirectUri;

window.copyRedirectUri = () => {
  navigator.clipboard.writeText(redirectUri).then(() => {
    const el = document.getElementById('redirectUriDisplay');
    el.style.background = '#f0fdf4';
    setTimeout(() => { el.style.background = '#fff'; }, 1500);
  });
};

// ── Export / Import ───────────────────────────────────────────────────────────
const ALL_KEYS = [...FIELDS, 'pdfBase64', 'pdfName', 'aiProvider', 'references', 'certifications', 'certNames'];

document.getElementById('exportBtn').addEventListener('click', () => {
  chrome.storage.local.get(ALL_KEYS, (data) => {
    // Remove undefined keys
    Object.keys(data).forEach(k => { if (data[k] === undefined) delete data[k]; });

    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    const date = new Date().toISOString().slice(0, 10);
    a.href     = url;
    a.download = `job-filler-backup-${date}.json`;
    a.click();
    URL.revokeObjectURL(url);

    const s = document.getElementById('backupStatus');
    s.textContent = 'Exported! Save that file somewhere safe.';
    s.style.color = '#16a34a';
  });
});

document.getElementById('importBtn').addEventListener('click', () => {
  document.getElementById('importFile').click();
});

document.getElementById('importFile').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (ev) => {
    const s = document.getElementById('backupStatus');
    let data;
    try {
      data = JSON.parse(ev.target.result);
    } catch (_) {
      s.textContent = 'Invalid file — must be a .json backup file.';
      s.style.color = '#b91c1c'; return;
    }

    // Only the keys this page exports. A backup file is outside input: it
    // must not be able to write sync sessions, the crypto verifier or any
    // other internal key.
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      s.textContent = 'Invalid file — must be a .json backup file.';
      s.style.color = '#b91c1c'; return;
    }
    const allowed = new Set(ALL_KEYS);
    const patch = {};
    const skipped = [];
    for (const [k, v] of Object.entries(data)) (allowed.has(k) ? (patch[k] = v) : skipped.push(k));
    save(patch).then(() => {
      // Reload page to reflect imported values
      s.textContent = `Data imported!${skipped.length ? ` Ignored ${skipped.length} unknown field${skipped.length > 1 ? 's' : ''}.` : ''} Reloading settings...`;
      s.style.color = '#16a34a';
      setTimeout(() => location.reload(), 1200);
    });
  };
  reader.readAsText(file);
  e.target.value = ''; // reset so same file can be re-imported
});

// ── Save ──────────────────────────────────────────────────────────────────────
document.getElementById('saveBtn').addEventListener('click', () => {
  const data = {};
  FIELDS.forEach(id => {
    const el = document.getElementById(id);
    if (el) data[id] = el.value.trim();
  });

  // aiProvider (legacy fallback) mirrors the Quality model pick.
  data.aiProvider = data.qualityProvider || data.fastProvider || 'gemini';

  const status = document.getElementById('status');
  const KEYNAME = { claude: 'apiKey', gemini: 'geminiKey', groq: 'groqKey', cerebras: 'cerebrasKey', openrouter: 'openrouterKey', deepseek: 'deepseekKey' };
  const missing = [...new Set([data.fastProvider, data.qualityProvider])].filter(pv => pv && KEYNAME[pv] && !data[KEYNAME[pv]]);   // Claude Code needs no key

  data.references = getRefs();

  // Resume Text may be left empty when the .tex is saved: it is filled from it.
  if (!data.resume && data.baseResumeTex && globalThis.JafCheck) {
    data.resume = JafCheck.texToResumeText(data.baseResumeTex);
    data.resumeTexHash = JafCheck.textHash(data.resume);
    const resEl = document.getElementById('resume');
    if (resEl) resEl.value = data.resume;
  }

  chrome.storage.local.get('pdfBase64', (stored) => {
    if (!data.resume && !stored.pdfBase64 && !data.baseResumeTex) {
      status.textContent = 'Please paste your LaTeX source or resume text, or upload a resume PDF.';
      status.className = 'error'; return;
    }
    save(data).then(() => {
      if (data.baseResumeTex) syncFromTex();
      if (missing.length) {
        status.textContent = 'Saved — but add an API key for: ' + missing.join(', ');
        status.className = 'error';
      } else {
        status.textContent = 'Saved!';
        status.className = 'success';
      }
      setTimeout(() => { status.textContent = ''; }, 4000);
    });
  });
});


/* ──────────────────────────────────────────────────────────────────────────
   Autosave, section nav, and provider-scoped API key rows.

   Previously the only way to persist anything was one Save button at the
   bottom of a 967-line page with 82 controls. Editing a field near the top
   meant scrolling past everything to save it — or losing it silently.
   ────────────────────────────────────────────────────────────────────────── */

const KEYNAME_BY_PROVIDER = {
  claude: 'apiKey', gemini: 'geminiKey', groq: 'groqKey',
  cerebras: 'cerebrasKey', openrouter: 'openrouterKey', deepseek: 'deepseekKey'
};

// ── Save state indicator ───────────────────────────────────────────────────
let saveStateTimer = null;
function setSaveState(state, text) {
  const el = document.getElementById('saveState');
  const tx = document.getElementById('saveStateText');
  if (!el || !tx) return;
  el.classList.remove('saved', 'error');
  if (state) el.classList.add(state);
  tx.textContent = text;
  clearTimeout(saveStateTimer);
  if (state === 'saved') {
    saveStateTimer = setTimeout(() => {
      el.classList.remove('saved');
      tx.textContent = 'All changes saved';
    }, 2000);
  }
}

// ── Autosave on blur ───────────────────────────────────────────────────────
// The saved .tex is the single source of the base resume. When it changes,
// refresh Resume Text from it (unless you typed your own text there) and
// build its PDF now, so uploads and email attachments never wait on it.
async function syncFromTex() {
  const tex = (document.getElementById('baseResumeTex')?.value || '').trim();
  const status = document.getElementById('baseResumePdfStatus');
  if (!tex || !globalThis.JafCheck) { if (status) status.textContent = ''; return; }

  const st = await chrome.storage.local.get(['resume', 'resumeTexHash']);
  const current = String(st.resume || '').trim();
  if (!current || JafCheck.textHash(current) === st.resumeTexHash) {
    const text = JafCheck.texToResumeText(tex);
    if (text && text !== current) {
      await save({ resume: text, resumeTexHash: JafCheck.textHash(text) });
      const resEl = document.getElementById('resume');
      if (resEl) resEl.value = text;
    }
  }

  if (!status) return;
  // Built even when the switch is on Uploaded PDF, so switching back is instant.
  status.textContent = 'Building the PDF from your LaTeX source…';
  status.style.color = 'var(--ink-secondary)';
  const r = await chrome.runtime.sendMessage({ type: 'BASE_RESUME_PDF', from: 'tex' }).catch(e => ({ error: e.message }));
  if (r && r.pdfBase64 && r.source === 'tex') {
    status.textContent = '✓ PDF built from your LaTeX source and ready to upload.';
    status.style.color = 'var(--success)';
  } else {
    status.textContent = 'PDF not built yet. ' + ((r && r.error) || 'No response.') + ' It retries when you save or reopen Settings.';
    status.style.color = 'var(--danger)';
  }
}

// Writes only the field that changed, so it never trips the full-form
// resume validation that the explicit Save button still performs.
function autosaveField(id, el) {
  const patch = {};
  patch[id] = (el.type === 'checkbox') ? el.checked : el.value.trim();

  // aiProvider is a legacy mirror of the quality pick; keep it in step or
  // the popup reads a stale provider.
  if (id === 'qualityProvider' || id === 'fastProvider') {
    const q = document.getElementById('qualityProvider');
    const f = document.getElementById('fastProvider');
    patch.aiProvider = (q && q.value) || (f && f.value) || 'gemini';
  }

  setSaveState(null, 'Saving…');
  save(patch).then(() => {
    setSaveState('saved', 'Saved');
    if (id === 'baseResumeTex') syncFromTex();
  }, (err) => {
    setSaveState('error', 'Not saved — ' + ((err && err.message) || err));
  });
}

FIELDS.forEach(id => {
  const el = document.getElementById(id);
  if (!el) return;
  // blur, not input: saving on every keystroke would write to storage
  // dozens of times per field for no benefit.
  el.addEventListener('blur', () => autosaveField(id, el));
  if (el.tagName === 'SELECT') el.addEventListener('change', () => autosaveField(id, el));
});

// Another tab or the popup can change a field while Settings is open ("Update
// base resume", "Save to Resume Facts", Settings in a second tab, a sync
// pull). Show the new value, or Save / a blur here would write the stale copy
// back over it. A field being edited is left alone.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  for (const id of FIELDS) {
    const el = document.getElementById(id);
    if (!changes[id] || !el || document.activeElement === el) continue;
    if (el.type === 'checkbox') el.checked = Boolean(changes[id].newValue);
    else el.value = changes[id].newValue ?? '';
  }
});

// ── Provider-scoped API key rows ───────────────────────────────────────────
// Six password fields render as six identical rows of dots. Only the ones
// backing a selected provider are shown; the rest stay one click away and
// keep whatever is already saved in them.
function syncKeyRows() {
  const showAll = document.getElementById('showAllKeys');
  const forceAll = showAll && showAll.dataset.open === '1';
  const picked = new Set([
    document.getElementById('fastProvider')?.value,
    document.getElementById('qualityProvider')?.value
  ].filter(Boolean).map(p => KEYNAME_BY_PROVIDER[p]));

  let hidden = 0;
  Object.values(KEYNAME_BY_PROVIDER).forEach(keyId => {
    const input = document.getElementById(keyId);
    if (!input) return;
    const row = input.closest('.api-row');
    const label = row && row.previousElementSibling;
    const show = forceAll || picked.has(keyId) || (input.value || '').trim() !== '';
    if (row) row.style.display = show ? '' : 'none';
    if (label && label.tagName === 'LABEL') label.style.display = show ? '' : 'none';
    if (!show) hidden++;
  });
  if (showAll) {
    showAll.style.display = (hidden > 0 || forceAll) ? '' : 'none';
    showAll.textContent = forceAll ? 'Show only my providers' : `Show all API keys (${hidden} hidden)`;
  }
}

(function initKeyRows() {
  const first = document.getElementById('apiKey');
  const anchor = first && first.closest('.api-row');
  if (!anchor) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'showAllKeys';
  btn.className = 'btn-secondary';
  btn.style.cssText = 'margin-top:var(--sp-2);font-size:var(--text-xs);';
  btn.dataset.open = '0';
  btn.addEventListener('click', () => {
    btn.dataset.open = btn.dataset.open === '1' ? '0' : '1';
    syncKeyRows();
  });
  anchor.parentNode.appendChild(btn);   // sits after the last key row in the card
  ['fastProvider', 'qualityProvider'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', syncKeyRows);
  });
  syncKeyRows();
})();

// ── Section nav ────────────────────────────────────────────────────────────
(function buildSectionNav() {
  const nav = document.getElementById('sectionNav');
  if (!nav) return;
  const cards = Array.from(document.querySelectorAll('.content .card'));
  const links = [];

  cards.forEach((card, i) => {
    const h = card.querySelector('h2');
    if (!h) return;
    const id = 'sec-' + i;
    card.id = id;
    // Strip any trailing "Optional" badge text from the nav label.
    const label = Array.from(h.childNodes)
      .filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim() || h.textContent.trim();
    const a = document.createElement('a');
    a.href = '#' + id;
    a.textContent = label;
    a.addEventListener('click', (e) => {
      e.preventDefault();
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      history.replaceState(null, '', '#' + id);
    });
    nav.appendChild(a);
    links.push({ a, card });
  });

  // Highlight whichever section is nearest the top of the viewport.
  const io = new IntersectionObserver((entries) => {
    entries.forEach(en => {
      const link = links.find(l => l.card === en.target);
      if (!link) return;
      if (en.isIntersecting) {
        links.forEach(l => l.a.classList.remove('active'));
        link.a.classList.add('active');
      }
    });
  }, { rootMargin: '0px 0px -70% 0px', threshold: 0 });
  links.forEach(l => io.observe(l.card));
})();

// ── Token usage dashboard ─────────────────────────────────────────────────────
// Read-only over the usage log written by the background worker, plus the
// budget settings it reads back. Nothing here touches provider calls.
(() => {
  const U = globalThis.UsageTracking;
  if (!U || !document.getElementById('usageTiles')) return;

  const el = id => document.getElementById(id);
  const BUDGET_FIELDS = ['usageBudgetEnabled', 'usageBudgetScope', 'usageBudgetMetric', 'usageBudgetLimit', 'usageBudgetAction'];
  const PERIOD_LABELS = { today: 'Today', week: 'Last 7 days', month: 'Last 30 days', all: 'All time' };

  let records = [];

  const fmtTokens = value => Math.round(Number(value) || 0).toLocaleString();
  // A partial total is marked "≥" rather than rounded up into a confident
  // figure, so an unpriced model never reads as a complete cost.
  function fmtCost(totals) {
    if (!totals || !totals.calls) return '—';
    if (!totals.costKnown && !totals.costUsd) return 'No price data';
    const amount = totals.costUsd < 0.01 && totals.costUsd > 0 ? totals.costUsd.toFixed(4) : totals.costUsd.toFixed(2);
    return `${totals.costKnown ? '~' : '≥'}$${amount}`;
  }
  const label = (map, key) => map[key] || key;

  function renderTiles(summary) {
    el('usageTiles').innerHTML = Object.entries(PERIOD_LABELS).map(([key, name]) => {
      const totals = summary[key].totals;
      return `<div class="usage-tile">
        <div class="tile-label">${name}</div>
        <div class="tile-value">${fmtTokens(totals.totalTokens)}</div>
        <div class="tile-sub">${totals.calls} call${totals.calls === 1 ? '' : 's'} · ${fmtCost(totals)}</div>
      </div>`;
    }).join('');
  }

  function renderChart() {
    const series = U.dailySeries(records, 14);
    const peak = Math.max(1, ...series.map(day => day.totalTokens));
    const plot = el('usageChartPlot');
    const axis = el('usageChartAxis');
    const tip = el('usageTip');

    plot.innerHTML = series.map((day, index) => {
      const height = day.totalTokens ? Math.max(2, Math.round((day.totalTokens / peak) * 100)) : 2;
      return `<div class="usage-bar-slot" data-index="${index}" role="img"
        aria-label="${day.date}: ${fmtTokens(day.totalTokens)} tokens across ${day.calls} calls">
        <div class="usage-bar${day.totalTokens ? '' : ' is-empty'}" style="height:${height}%"></div></div>`;
    }).join('');

    // Label only the ends and the midpoint — a label under all 14 bars collides.
    axis.innerHTML = series.map((day, index) => {
      const show = index === 0 || index === series.length - 1 || index === Math.floor(series.length / 2);
      return `<span>${show ? day.date.slice(5) : ''}</span>`;
    }).join('');

    plot.querySelectorAll('.usage-bar-slot').forEach(slot => {
      slot.addEventListener('mouseenter', () => {
        const day = series[Number(slot.dataset.index)];
        tip.textContent = `${day.date} — ${fmtTokens(day.totalTokens)} tokens, ${day.calls} call${day.calls === 1 ? '' : 's'}, ${fmtCost(day)}`;
        tip.hidden = false;
        const chartBox = el('usageChart').getBoundingClientRect();
        const slotBox = slot.getBoundingClientRect();
        const left = slotBox.left - chartBox.left + slotBox.width / 2;
        tip.style.left = `${Math.max(0, Math.min(left - tip.offsetWidth / 2, chartBox.width - tip.offsetWidth))}px`;
        tip.style.top = '-8px';
      });
      slot.addEventListener('mouseleave', () => { tip.hidden = true; });
    });
  }

  function renderBreakdown(summary) {
    const period = el('usagePeriod').value;
    const slice = summary[period];

    const providerRows = Object.entries(slice.byProvider)
      .sort((a, b) => b[1].totalTokens - a[1].totalTokens)
      .map(([provider, totals]) => `<tr>
        <td>${label(U.PROVIDER_LABELS, provider)}</td>
        <td class="num">${totals.calls}</td>
        <td class="num">${fmtTokens(totals.inputTokens)}</td>
        <td class="num">${fmtTokens(totals.outputTokens)}</td>
        <td class="num">${fmtTokens(totals.totalTokens)}</td>
        <td class="num">${fmtCost(totals)}</td></tr>`).join('');
    el('usageProviderBody').innerHTML = providerRows
      || '<tr><td colspan="6" class="usage-empty">No calls in this period.</td></tr>';

    const featureRows = Object.entries(slice.byFeature)
      .sort((a, b) => b[1].totalTokens - a[1].totalTokens)
      .map(([feature, totals]) => `<tr>
        <td>${label(U.FEATURE_LABELS, feature)}</td>
        <td class="num">${totals.calls}</td>
        <td class="num">${fmtTokens(totals.totalTokens)}</td>
        <td class="num">${fmtCost(totals)}</td></tr>`).join('');
    el('usageFeatureBody').innerHTML = featureRows
      || '<tr><td colspan="4" class="usage-empty">No calls in this period.</td></tr>';
  }

  function renderRecent() {
    const recent = records.slice(-25).reverse();
    el('usageRecentBody').innerHTML = recent.map(record => `<tr>
      <td>${new Date(record.ts).toLocaleString()}</td>
      <td>${label(U.PROVIDER_LABELS, record.provider)}</td>
      <td>${record.model || '—'}</td>
      <td>${label(U.FEATURE_LABELS, record.feature)}</td>
      <td class="num">${fmtTokens(record.inputTokens)}</td>
      <td class="num">${fmtTokens(record.outputTokens)}</td>
      <td class="num">${Number.isFinite(record.costUsd) ? `$${record.costUsd.toFixed(4)}` : '—'}</td>
    </tr>`).join('') || '<tr><td colspan="7" class="usage-empty">No AI calls logged yet.</td></tr>';

    // A provider that changes its response shape would otherwise show up as a
    // silent zero; surfacing the count makes the gap visible instead.
    const missing = records.filter(record => record.usageMissing).length;
    el('usageMissingNote').textContent = missing
      ? `${missing} call${missing === 1 ? '' : 's'} returned no usage data and are logged with zero tokens — that provider may have changed its response format, so totals here are lower than the real spend.`
      : '';
  }

  function renderBudgetNote() {
    const enabled = el('usageBudgetEnabled').checked;
    const limit = Number(el('usageBudgetLimit').value) || 0;
    if (!enabled || limit <= 0) {
      el('usageBudgetNote').textContent = 'No budget is enforced. Scans run up to the posting cap set on the scan page.';
      return;
    }
    const metric = el('usageBudgetMetric').value === 'cost' ? `$${limit.toFixed(2)}` : `${limit.toLocaleString()} tokens`;
    const scope = el('usageBudgetScope').value === 'daily' ? 'across all calls made today' : 'per scan';
    const action = el('usageBudgetAction').value === 'block' ? 'be blocked from starting' : 'warn you but be allowed to start';
    el('usageBudgetNote').textContent = `Limit: ${metric} ${scope}. A scan estimated above it will ${action}, and a running scan stops at the next posting boundary once the limit is reached.`;
  }

  async function refresh() {
    records = await U.readLog();
    const summary = U.summarize(records);
    el('usagePriceDate').textContent = U.PRICING_REVIEWED;
    renderTiles(summary);
    renderChart();
    renderBreakdown(summary);
    renderRecent();
  }

  function download(filename, text, mime) {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const setStatus = text => {
    el('usageStatus').textContent = text;
    if (text) setTimeout(() => { el('usageStatus').textContent = ''; }, 4000);
  };

  const stamp = () => new Date().toISOString().slice(0, 10);

  el('usagePeriod').addEventListener('change', () => renderBreakdown(U.summarize(records)));
  el('usageRefresh').addEventListener('click', () => refresh().then(() => setStatus('Usage refreshed.')));
  el('usageExportCsv').addEventListener('click', () => {
    if (!records.length) return setStatus('Nothing to export yet.');
    download(`token-usage-${stamp()}.csv`, U.toCsv(records), 'text/csv');
    setStatus(`Exported ${records.length} records as CSV.`);
  });
  el('usageExportJson').addEventListener('click', () => {
    if (!records.length) return setStatus('Nothing to export yet.');
    download(`token-usage-${stamp()}.json`, JSON.stringify({
      exportedAt: new Date().toISOString(), pricingReviewed: U.PRICING_REVIEWED, records
    }, null, 2), 'application/json');
    setStatus(`Exported ${records.length} records as JSON.`);
  });
  el('usageReset').addEventListener('click', async () => {
    if (!confirm(`Delete all ${records.length} usage records? Export first if you want a copy — this cannot be undone.`)) return;
    await U.clearLog();
    await refresh();
    setStatus('Usage log cleared.');
  });

  // Budget fields persist on change, independent of the main Save button, so a
  // limit is never left un-saved while a scan is being started in another tab.
  BUDGET_FIELDS.forEach(id => {
    const field = el(id);
    if (!field) return;
    field.addEventListener('change', () => {
      const value = field.type === 'checkbox' ? field.checked
        : (field.type === 'number' ? Number(field.value) || 0 : field.value);
      save({ [id]: value }).then(() => {
        renderBudgetNote();
        setStatus('Budget settings saved.');
      });
    });
  });

  chrome.storage.local.get(BUDGET_FIELDS, stored => {
    const defaults = U.BUDGET_DEFAULTS;
    BUDGET_FIELDS.forEach(id => {
      const field = el(id);
      if (!field) return;
      const value = stored[id] !== undefined && stored[id] !== '' ? stored[id] : defaults[id];
      if (field.type === 'checkbox') field.checked = Boolean(value);
      else field.value = value;
    });
    renderBudgetNote();
  });

  refresh();
})();

// ── Site access (optional permissions, v1.58) ────────────────────────────────
// Job sites are optional host permissions; the side panel asks per site. This
// card grants or removes all of them at once, and owns the debugger opt-in
// used by the accessibility-label step of Fill.
(() => {
  const ALL_SITES = { origins: ['https://*/*', 'http://*/*'] };
  const DEBUGGER = { permissions: ['debugger'] };
  const $ = (id) => document.getElementById(id);
  if (!$('siteAccessCard') || !chrome.permissions) return;

  async function render() {
    const all = await chrome.permissions.contains(ALL_SITES).catch(() => false);
    const granted = (await chrome.permissions.getAll().catch(() => ({}))).origins || [];
    const required = new Set(chrome.runtime.getManifest().host_permissions || []);
    const sites = granted.filter(o => !required.has(o) && !ALL_SITES.origins.includes(o));
    $('siteAccessStatus').textContent = all
      ? 'Allowed on all sites.'
      : sites.length ? `Allowed on ${sites.length} site${sites.length > 1 ? 's' : ''}: ${sites.map(o => o.replace(/^https?:\/\//, '').replace(/\/\*$/, '')).join(', ')}.`
      : 'Not allowed on any job site yet. Chrome will ask when you first use the extension on a site.';
    $('siteAccessRemoveBtn').disabled = !all && !sites.length;
    const ax = await chrome.permissions.contains(DEBUGGER).catch(() => false);
    const st = await chrome.storage.local.get('axTreeEnabled');
    $('axTreeToggle').checked = ax && st.axTreeEnabled !== false;
  }

  $('siteAccessAllBtn').addEventListener('click', async () => {
    await chrome.permissions.request(ALL_SITES).catch(() => false);
    render();
  });
  $('siteAccessRemoveBtn').addEventListener('click', async () => {
    const granted = (await chrome.permissions.getAll()).origins || [];
    const required = new Set(chrome.runtime.getManifest().host_permissions || []);
    const origins = granted.filter(o => !required.has(o));
    if (origins.length) await chrome.permissions.remove({ origins }).catch(() => false);
    render();
  });
  $('axTreeToggle').addEventListener('change', async (e) => {
    if (e.target.checked) {
      const ok = await chrome.permissions.request(DEBUGGER).catch(() => false);
      await save({ axTreeEnabled: ok });
    } else {
      await save({ axTreeEnabled: false });
      await chrome.permissions.remove(DEBUGGER).catch(() => false);
    }
    render();
  });
  chrome.permissions.onAdded?.addListener(render);
  chrome.permissions.onRemoved?.addListener(render);
  render();
})();
