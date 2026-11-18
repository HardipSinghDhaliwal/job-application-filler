// sync-engine.js — orchestration. Runs in the service worker.
//
// The contract the whole design rests on: chrome.storage.local stays the source
// of truth for every read. No UI code ever awaits the network. The tracker, the
// popup and the options page read exactly as they did before sync existed, so
// the extension is fully functional offline, signed out, or with the Supabase
// project paused.
//
// Writes go local first and mark their group dirty. This drains the dirty set
// on an alarm. If a push fails the group stays dirty and retries, so a failed
// sync can never lose a local write.

(() => {
  if (globalThis.JafSyncEngine) return;

  const ALARM = 'jaf-sync';
  const PERIOD_MINUTES = 15;
  const BACKUP_PREFIX = 'preSyncBackup_';

  let running = false;

  const nowIso = () => new Date().toISOString();

  async function setStatus(patch) {
    const meta = await JafStorage.getMeta();
    await JafStorage.setMeta({ status: { ...(meta.status || {}), ...patch } });
  }

  async function getStatus() {
    return (await JafStorage.getMeta()).status || {};
  }

  // ── Migration: the pre-sync backup ────────────────────────────────────────
  // Nothing destructive happens before a restorable snapshot exists. This is
  // the only legitimate get-everything in the codebase, and it never leaves the
  // machine — it is a local restore point, not an upload.
  async function ensureBackup() {
    const meta = await JafStorage.getMeta();
    if (meta.backupKey) return meta.backupKey;

    const snapshot = await JafStorage.snapshot();
    const key = BACKUP_PREFIX + nowIso().replace(/[:.]/g, '-');
    await chrome.storage.local.set({ [key]: { takenAt: nowIso(), data: snapshot } });
    await JafStorage.setMeta({ backupKey: key });
    return key;
  }

  async function exportBackupJson() {
    const meta = await JafStorage.getMeta();
    const key = meta.backupKey || await ensureBackup();
    const d = await chrome.storage.local.get(key);
    return JSON.stringify(d[key], null, 2);
  }

  async function restoreBackup() {
    const meta = await JafStorage.getMeta();
    if (!meta.backupKey) throw new Error('No pre-sync backup exists on this device.');
    const d = await chrome.storage.local.get(meta.backupKey);
    const data = d[meta.backupKey]?.data;
    if (!data) throw new Error('The backup is empty or unreadable.');
    await chrome.storage.local.set(data);
    return Object.keys(data).length;
  }

  // ── First sign-in ─────────────────────────────────────────────────────────
  // Lists always merge — the union rules are non-destructive by construction,
  // so the tracker never needs to ask. Only the profile singleton can genuinely
  // conflict, and that returns { conflict } rather than guessing.
  async function firstSync({ resolve = 'auto' } = {}) {
    await ensureBackup();

    const profile = await JafSyncSettings.syncProfile({ resolve });
    if (profile.conflict) {
      await setStatus({ state: 'conflict', at: nowIso() });
      return { conflict: true, profile };
    }

    const jobs = await JafSyncJobs.sync({ full: true });
    const usage = await JafSyncSettings.syncUsage();
    const secure = await JafSyncSecure.sync({ resolve });

    await JafStorage.setMeta({ migratedAt: nowIso() });
    await setStatus({ state: 'ok', at: nowIso() });
    return { conflict: false, profile, jobs, usage, secure };
  }

  // ── Routine sync ──────────────────────────────────────────────────────────
  async function syncNow({ force = false } = {}) {
    if (running) return { skipped: 'already-running' };
    if (!(await JafAuth.isConfigured())) return { skipped: 'not-configured' };
    if (!(await JafAuth.isSignedIn())) return { skipped: 'signed-out' };
    if (!(await JafStorage.getValue('syncEnabled', true))) return { skipped: 'disabled' };

    running = true;
    await setStatus({ state: 'syncing', at: nowIso() });

    const result = {};
    try {
      const meta = await JafStorage.getMeta();
      if (!meta.migratedAt) {
        running = false;
        return firstSync();
      }

      // Each store is independent. One failing must not stop the others, so
      // every section catches its own error and reports it.
      const attempt = async (name, fn) => {
        try { result[name] = await fn(); }
        catch (error) { result[name] = { error: error.message, offline: Boolean(error.offline) }; }
      };

      // Every store runs every tick regardless of the dirty set, because sync
      // is bidirectional: a clean local store still needs to pull whatever the
      // other device did. The dirty flag decides push-vs-pull *inside* each
      // one, it does not decide whether to run.
      await attempt('jobs',    () => JafSyncJobs.sync());
      await attempt('profile', () => JafSyncSettings.syncProfile());
      await attempt('usage',   () => JafSyncSettings.syncUsage());
      await attempt('secure',  () => JafSyncSecure.sync());

      const errors = Object.values(result).filter(r => r?.error);
      const offline = errors.some(e => e.offline);
      // A profile conflict (only possible for data from before per-field
      // times) used to be reported as 'ok', and the profile then never synced
      // again. Show it: Settings opens the chooser from this status.
      const conflict = !errors.length && result.profile?.conflict ? result.profile : null;
      await setStatus({
        state: errors.length ? (offline ? 'offline' : 'error') : conflict ? 'conflict' : 'ok',
        at: nowIso(),
        message: errors[0]?.error || '',
        conflict
      });
      return result;
    } catch (error) {
      await setStatus({ state: 'error', at: nowIso(), message: error.message });
      return { error: error.message };
    } finally {
      running = false;
    }
  }

  // ── Scheduling ────────────────────────────────────────────────────────────
  // Alarms, not timers: the service worker sleeps and a setInterval dies with it.
  async function start() {
    await chrome.alarms.create(ALARM, { periodInMinutes: PERIOD_MINUTES, delayInMinutes: 1 });
  }

  async function stop() {
    await chrome.alarms.clear(ALARM);
  }

  function attachListeners() {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === ALARM) syncNow();
    });
    // A browser restart is the most likely moment for the other device to have
    // moved on, so pull before the user touches anything.
    chrome.runtime.onStartup?.addListener(() => syncNow());
  }

  // ── Sign out ──────────────────────────────────────────────────────────────
  // Signing out is not a delete. Local data stays exactly where it is; only
  // the session, the derived key and the sync cursors go.
  async function signOutAndKeepLocal() {
    await stop();
    await JafSyncSecure.lock();
    await JafAuth.signOut();
    await JafStorage.setMeta({ jobsCursor: null, usageCursor: null, usagePulledAt: null,
                              profilePulledAt: null, migratedAt: null, status: { state: 'signed-out' } });
  }

  globalThis.JafSyncEngine = {
    syncNow, firstSync, start, stop, attachListeners,
    ensureBackup, exportBackupJson, restoreBackup,
    getStatus, setStatus, signOutAndKeepLocal, ALARM
  };
})();
