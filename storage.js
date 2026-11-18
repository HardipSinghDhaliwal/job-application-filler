// storage.js — the one place that knows what is stored and where it may go.
//
// Loadable from both worlds, same pattern as usage-tracking.js:
//   service worker  →  importScripts('storage.js')
//   extension pages →  <script src="storage.js"></script>
//
// Why this exists: before this module, 135 storage keys were read and written
// from nine files with no shared vocabulary. Renaming the tracker store from
// `applications` to `jobs` in v1.48 left Autopilot writing to the dead key for
// weeks without anything noticing. A single accessor with the key table as
// DATA makes that class of drift a startup assertion instead of a silent bug.
//
// The tier on each key is the sync contract:
//   sync     plaintext row in Postgres, protected by RLS + TLS
//   encrypt  AES-GCM on this device before upload; server holds ciphertext
//   device   never leaves the machine it was entered on
//   local    derived / ephemeral; regenerates itself, nothing to sync
//
// Nothing here talks to the network. This stage is storage vocabulary only.

(() => {
  if (globalThis.JafStorage) return;

  const SYNC    = 'sync';
  const ENCRYPT = 'encrypt';
  const DEVICE  = 'device';
  const LOCAL   = 'local';

  // ── The key table ─────────────────────────────────────────────────────────
  // group is what the key travels with when it syncs:
  //   profile   one row per user, last-write-wins
  //   settings  same row as profile, but never sensitive
  //   jobs      one row per entry, merged
  //   usage     append-only records
  //   secure    the encrypted blob
  //   (none)    not synced
  const KEYS = {
    // ── Identity & contact ────────────────────────────────── sync/profile ──
    fullName:            { tier: SYNC, group: 'profile' },
    legalFirstName:      { tier: SYNC, group: 'profile' },
    middleName:          { tier: SYNC, group: 'profile' },
    legalLastName:       { tier: SYNC, group: 'profile' },
    suffix:              { tier: SYNC, group: 'profile' },
    email:               { tier: SYNC, group: 'profile' },
    phone:               { tier: SYNC, group: 'profile' },
    secondaryPhone:      { tier: SYNC, group: 'profile' },
    secondaryPhoneType:  { tier: SYNC, group: 'profile' },
    streetAddress:       { tier: SYNC, group: 'profile' },
    city:                { tier: SYNC, group: 'profile' },
    state:               { tier: SYNC, group: 'profile' },
    zipCode:             { tier: SYNC, group: 'profile' },
    county:              { tier: SYNC, group: 'profile' },
    country:             { tier: SYNC, group: 'profile' },
    location:            { tier: SYNC, group: 'profile' },
    linkedin:            { tier: SYNC, group: 'profile' },
    portfolio:           { tier: SYNC, group: 'profile' },
    referralSource:      { tier: SYNC, group: 'profile' },
    referralName:        { tier: SYNC, group: 'profile' },

    // ── Education ─────────────────────────────────────────── sync/profile ──
    institutionType:     { tier: SYNC, group: 'profile' },
    institutionName:     { tier: SYNC, group: 'profile' },
    institutionCity:     { tier: SYNC, group: 'profile' },
    institutionState:    { tier: SYNC, group: 'profile' },
    degree:              { tier: SYNC, group: 'profile' },
    graduationYear:      { tier: SYNC, group: 'profile' },
    graduated:           { tier: SYNC, group: 'profile' },
    major:               { tier: SYNC, group: 'profile' },
    minor:               { tier: SYNC, group: 'profile' },
    gpa:                 { tier: SYNC, group: 'profile' },

    // ── Work history & preferences ────────────────────────── sync/profile ──
    jobTitle:            { tier: SYNC, group: 'profile' },
    yearsExp:            { tier: SYNC, group: 'profile' },
    salary:              { tier: SYNC, group: 'profile' },
    workAuth:            { tier: SYNC, group: 'profile' },
    availableStartDate:  { tier: SYNC, group: 'profile' },
    schedulePreference:  { tier: SYNC, group: 'profile' },
    isOver18:            { tier: SYNC, group: 'profile' },
    hasTransportation:   { tier: SYNC, group: 'profile' },
    hasDriversLicense:   { tier: SYNC, group: 'profile' },
    willingOvertime:     { tier: SYNC, group: 'profile' },
    willingWeekends:     { tier: SYNC, group: 'profile' },
    willingRelocate:     { tier: SYNC, group: 'profile' },
    willingTravel:       { tier: SYNC, group: 'profile' },
    willingBackgroundCheck: { tier: SYNC, group: 'profile' },
    willingDrugTest:     { tier: SYNC, group: 'profile' },
    canLift:             { tier: SYNC, group: 'profile' },
    smsConsent:          { tier: SYNC, group: 'profile' },
    languages:           { tier: SYNC, group: 'profile' },
    certifications:      { tier: SYNC, group: 'profile' },
    certNames:           { tier: SYNC, group: 'profile' },
    references:          { tier: SYNC, group: 'profile' },
    instructions:        { tier: SYNC, group: 'profile' },

    // ── Government identifiers ───────────────────────────── encrypt/secure ─
    // Identity-theft primitives. These never travel in plaintext.
    ssn:                    { tier: ENCRYPT, group: 'secure' },
    dateOfBirth:            { tier: ENCRYPT, group: 'secure' },
    driversLicenseNumber:   { tier: ENCRYPT, group: 'secure' },
    driversLicenseExpiry:   { tier: ENCRYPT, group: 'secure' },

    // ── EEO / WOTC disclosures ───────────────────────────── encrypt/secure ─
    // Voluntary-disclosure answers. Heaviest handling obligations of anything
    // in the store; encrypted for the same reason as the identifiers above.
    gender:              { tier: ENCRYPT, group: 'secure' },
    ethnicity:           { tier: ENCRYPT, group: 'secure' },
    race:                { tier: ENCRYPT, group: 'secure' },
    veteranStatus:       { tier: ENCRYPT, group: 'secure' },
    disabilityStatus:    { tier: ENCRYPT, group: 'secure' },
    felonyRecord:        { tier: ENCRYPT, group: 'secure' },
    felonyDetails:       { tier: ENCRYPT, group: 'secure' },
    snapBenefits:        { tier: ENCRYPT, group: 'secure' },
    tanfBenefits:        { tier: ENCRYPT, group: 'secure' },
    ssiBenefits:         { tier: ENCRYPT, group: 'secure' },
    unemployed27weeks:   { tier: ENCRYPT, group: 'secure' },
    vocationalRehab:     { tier: ENCRYPT, group: 'secure' },

    // ── Resume ───────────────────────────────────────────── encrypt/secure ─
    resume:              { tier: ENCRYPT, group: 'secure' },
    baseResumeTex:       { tier: ENCRYPT, group: 'secure' },
    resumeFacts:         { tier: ENCRYPT, group: 'secure' },
    resumeTexHash:       { tier: ENCRYPT, group: 'secure' },   // Resume Text was generated from the .tex
    pdfBase64:           { tier: ENCRYPT, group: 'secure', large: true },
    pdfName:             { tier: ENCRYPT, group: 'secure' },
    tailoredHistory:     { tier: ENCRYPT, group: 'secure', large: true },   // entries carry the instructions used

    // ── Extension settings ───────────────────────────────── sync/settings ──
    theme:               { tier: SYNC, group: 'settings' },
    aiProvider:          { tier: SYNC, group: 'settings' },
    qualityProvider:     { tier: SYNC, group: 'settings' },
    fastProvider:        { tier: SYNC, group: 'settings' },
    resumeSource:        { tier: SYNC, group: 'settings' },   // 'tex' | 'pdf' — which resume everything uses
    cerebrasModel:       { tier: SYNC, group: 'settings' },
    openrouterModel:     { tier: SYNC, group: 'settings' },
    deepseekModel:       { tier: SYNC, group: 'settings' },
    smartApplyEnabled:   { tier: SYNC, group: 'settings' },
    smartResumeEnabled:  { tier: SYNC, group: 'settings' },
    smartCLEnabled:      { tier: SYNC, group: 'settings' },
    axTreeEnabled:       { tier: SYNC, group: 'settings' },
    savedSoqPrompt:      { tier: SYNC, group: 'settings' },
    tailorInstructionPresets: { tier: SYNC, group: 'settings' },   // [{id, text, on}] reusable tailoring instructions
    autopilotConfig:     { tier: SYNC, group: 'settings' },
    usageBudgetEnabled:  { tier: SYNC, group: 'settings' },
    usageBudgetScope:    { tier: SYNC, group: 'settings' },
    usageBudgetMetric:   { tier: SYNC, group: 'settings' },
    usageBudgetLimit:    { tier: SYNC, group: 'settings' },
    usageBudgetAction:   { tier: SYNC, group: 'settings' },

    // ── Job tracker ───────────────────────────────────────── sync/jobs ─────
    jobs:                { tier: SYNC, group: 'jobs' },

    // ── Token usage ───────────────────────────────────────── sync/usage ────
    // Counts and costs only, never prompt or response content. Syncs because
    // a device-local log makes a daily budget cap per-machine, so two devices
    // silently double the ceiling.
    usageLog:            { tier: SYNC, group: 'usage', large: true },

    // ── Credentials — never leave this device ─────────────── device ────────
    apiKey:              { tier: DEVICE },
    geminiKey:           { tier: DEVICE },
    groqKey:             { tier: DEVICE },
    cerebrasKey:         { tier: DEVICE },
    openrouterKey:       { tier: DEVICE },
    deepseekKey:         { tier: DEVICE },
    gmailClientId:       { tier: DEVICE },
    gmailAccounts:       { tier: DEVICE },

    // ── Derived, ephemeral, or device-scoped ──────────────── local ─────────
    compileCache:            { tier: LOCAL },
    lastCompileLog:          { tier: LOCAL },
    jobScanState:            { tier: LOCAL },
    jobScanPendingAutofill:  { tier: LOCAL, area: 'session' },
    smartApplyStatus:        { tier: LOCAL },
    pendingQuickLog:         { tier: LOCAL },
    lastTailoredResume:      { tier: LOCAL },
    lastTailoredLatex:       { tier: LOCAL },
    lastTailoredFormat:      { tier: LOCAL },
    lastTailorCL:            { tier: LOCAL },
    lastTailorScores:        { tier: LOCAL },
    lastTailorCheck:         { tier: LOCAL },
    baseResumePdf:           { tier: LOCAL },   // {key, pdfBase64} compiled from baseResumeTex
    lastCoverLetterStyle:    { tier: LOCAL },
    lastSOQ:                 { tier: LOCAL },
    savedJobDesc:            { tier: LOCAL },
    savedCoverDesc:          { tier: LOCAL },
    savedTailorDesc:         { tier: LOCAL },
    tailorInstructionsDraft: { tier: LOCAL },   // the Instructions box; personal details, so it never leaves this device
    lastTailorInstructions:  { tier: LOCAL },   // {text, hash, report, compare, baseUpdate, decision} for the last run
    savedRecipient:          { tier: LOCAL },
    // Autopilot runtime. A synced queue would have two devices auto-applying
    // to the same posting, so run state stays where the run happens.
    autopilotState:          { tier: LOCAL },
    autopilotLog:            { tier: LOCAL },
    jobQueue:                { tier: LOCAL },
    // Sync machinery itself, all device-scoped by definition.
    syncEnabled:             { tier: LOCAL },
    syncSession:             { tier: LOCAL },
    syncMeta:                { tier: LOCAL },
    syncConfig:              { tier: LOCAL },
    syncDeviceId:            { tier: LOCAL },
    secureSalt:              { tier: LOCAL },
    secureVerifier:          { tier: LOCAL }
  };

  // Retired keys. Reading one is a bug — v1.48 renamed the tracker store and
  // Autopilot kept writing to the old name, which is exactly what this guards.
  const RETIRED = {
    applications: 'jobs'
  };

  // ── Introspection ─────────────────────────────────────────────────────────
  const allKeys      = () => Object.keys(KEYS);
  const tierOf       = (key) => KEYS[key]?.tier || null;
  const groupOf      = (key) => KEYS[key]?.group || null;
  const isKnown      = (key) => Object.hasOwn(KEYS, key);
  const keysInTier   = (tier) => allKeys().filter(k => KEYS[k].tier === tier);
  const keysInGroup  = (group) => allKeys().filter(k => KEYS[k].group === group);
  const syncableKeys = () => allKeys().filter(k => KEYS[k].tier === SYNC || KEYS[k].tier === ENCRYPT);

  // Every field the AI needs to fill a form, and nothing else. This is the
  // replacement for `chrome.storage.local.get(null)`, which handed callers all
  // six provider keys, the 650 KB usage log and the multi-megabyte PDF cache.
  const PROFILE_FIELDS = [...keysInGroup('profile'), ...keysInGroup('secure')];

  function areaFor(key) {
    return KEYS[key]?.area === 'session' ? 'session' : 'local';
  }

  function warnUnknown(where, keys) {
    const unknown = keys.filter(k => !isKnown(k));
    for (const key of unknown) {
      if (Object.hasOwn(RETIRED, key)) {
        console.error(
          `[JafStorage] ${where}: "${key}" was retired. Use "${RETIRED[key]}".`
        );
      } else {
        console.warn(`[JafStorage] ${where}: "${key}" is not in the key table.`);
      }
    }
    return unknown;
  }

  // ── Accessors ─────────────────────────────────────────────────────────────
  // Deliberately promise-only. The callback forms scattered through the old
  // code are what made write ordering impossible to reason about.

  function normalizeKeys(keys) {
    if (typeof keys === 'string') return [keys];
    if (Array.isArray(keys)) return keys;
    throw new TypeError('JafStorage.get needs a key or an array of keys. ' +
      'There is no get-everything form — use JafStorage.getProfile() or name the keys.');
  }

  async function get(keys) {
    const list = normalizeKeys(keys);
    warnUnknown('get', list);
    const local   = list.filter(k => areaFor(k) !== 'session');
    const session = list.filter(k => areaFor(k) === 'session');
    const out = {};
    if (local.length) Object.assign(out, await chrome.storage.local.get(local));
    if (session.length) {
      try { Object.assign(out, await chrome.storage.session.get(session)); }
      catch (_) { /* session area unavailable in some contexts */ }
    }
    return out;
  }

  // Read one key and get the value back directly rather than an object.
  async function getValue(key, fallback = undefined) {
    const d = await get(key);
    return d[key] === undefined ? fallback : d[key];
  }

  async function set(values, options = {}) {
    const keys = Object.keys(values);
    warnUnknown('set', keys);
    const local = {}, session = {};
    for (const key of keys) {
      (areaFor(key) === 'session' ? session : local)[key] = values[key];
    }
    if (Object.keys(local).length) await chrome.storage.local.set(local);
    if (Object.keys(session).length) {
      try { await chrome.storage.session.set(session); } catch (_) {}
    }
    // Anything that syncs gets queued for push. The queue is drained by the
    // sync engine; with no engine loaded this is a no-op that costs one write.
    if (!options.fromSync) await markDirty(keys.filter(k => {
      const tier = tierOf(k);
      return tier === SYNC || tier === ENCRYPT;
    }));
  }

  async function remove(keys) {
    const list = normalizeKeys(keys);
    const local   = list.filter(k => areaFor(k) !== 'session');
    const session = list.filter(k => areaFor(k) === 'session');
    if (local.length) await chrome.storage.local.remove(local);
    if (session.length) {
      try { await chrome.storage.session.remove(session); } catch (_) {}
    }
  }

  // Every profile field the form filler needs, with no credentials and no bulk
  // caches. Values default to '' so callers can read fields uniformly.
  async function getProfile(extra = []) {
    const wanted = [...new Set([...PROFILE_FIELDS, ...extra])];
    const stored = await get(wanted);
    const profile = {};
    for (const key of wanted) profile[key] = stored[key] === undefined ? '' : stored[key];
    return profile;
  }

  // ── Dirty tracking ────────────────────────────────────────────────────────
  // A local write marks its group dirty. The sync engine pushes dirty groups
  // and clears them only after the server confirms, so a failed push retries
  // instead of losing the write.
  let dirtyQueue = Promise.resolve();

  function markDirty(keys) {
    if (!keys || !keys.length) return dirtyQueue;
    const groups = [...new Set(keys.map(groupOf).filter(Boolean))];
    if (!groups.length) return dirtyQueue;
    dirtyQueue = dirtyQueue.then(async () => {
      const d = await chrome.storage.local.get('syncMeta');
      const meta = d.syncMeta || {};
      const dirty = new Set(meta.dirty || []);
      groups.forEach(g => dirty.add(g));
      meta.dirty = [...dirty];
      await chrome.storage.local.set({ syncMeta: meta });
    }).catch(() => {});
    return dirtyQueue;
  }

  async function getDirty() {
    const d = await chrome.storage.local.get('syncMeta');
    return new Set(d.syncMeta?.dirty || []);
  }

  async function clearDirty(groups) {
    dirtyQueue = dirtyQueue.then(async () => {
      const d = await chrome.storage.local.get('syncMeta');
      const meta = d.syncMeta || {};
      const dirty = new Set(meta.dirty || []);
      (Array.isArray(groups) ? groups : [groups]).forEach(g => dirty.delete(g));
      meta.dirty = [...dirty];
      await chrome.storage.local.set({ syncMeta: meta });
    }).catch(() => {});
    return dirtyQueue;
  }

  async function getMeta() {
    const d = await chrome.storage.local.get('syncMeta');
    return d.syncMeta || {};
  }

  async function setMeta(patch) {
    const meta = await getMeta();
    await chrome.storage.local.set({ syncMeta: { ...meta, ...patch } });
  }

  // ── Device identity ───────────────────────────────────────────────────────
  // Stamped on rows so a device can tell its own writes from the other one's.
  async function deviceId() {
    const d = await chrome.storage.local.get('syncDeviceId');
    if (d.syncDeviceId) return d.syncDeviceId;
    const id = 'dev_' + crypto.randomUUID().slice(0, 12);
    await chrome.storage.local.set({ syncDeviceId: id });
    return id;
  }

  // ── Full snapshot, for the pre-sync backup ────────────────────────────────
  // The one place a get-everything is legitimate: capturing a restore point
  // before the first upload. Credentials are included because this never
  // leaves the machine — it is a local backup, not an upload.
  async function snapshot() {
    return chrome.storage.local.get(allKeys());
  }

  globalThis.JafStorage = {
    SYNC, ENCRYPT, DEVICE, LOCAL,
    KEYS, RETIRED, PROFILE_FIELDS,
    allKeys, tierOf, groupOf, isKnown, keysInTier, keysInGroup, syncableKeys,
    get, getValue, set, remove, getProfile,
    markDirty, getDirty, clearDirty, getMeta, setMeta,
    deviceId, snapshot
  };
})();
