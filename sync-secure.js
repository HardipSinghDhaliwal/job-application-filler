// sync-secure.js — the encrypted tier, on the wire.
//
// Four blobs rather than one, so a checkbox change in the EEO section does not
// force a re-upload of a 670 KB resume PDF:
//
//   pii              government identifiers + disclosure answers   ~1 KB
//   resume           resume text + LaTeX source                    5–30 KB
//   pdf              pdfBase64 + pdfName                           135–670 KB
//   tailoredHistory  50 past tailored versions                     400 KB–1 MB
//
// Everything here is ciphertext by the time it reaches JafApi. The server never
// sees a field name or a value from this tier.

(() => {
  if (globalThis.JafSyncSecure) return;

  const TABLE = 'secure_blobs';
  const META_TABLE = 'crypto_meta';

  // The blob → keys table lives in storage.js (one dirty flag per blob).
  const BLOBS = JafStorage.SECURE_BLOBS;

  // ── Setup, on this device, once ───────────────────────────────────────────
  async function isSetUp() {
    const user = await JafAuth.currentUser();
    if (!user?.id) return false;
    const rows = await JafApi.select(META_TABLE, `select=user_id&user_id=eq.${user.id}&limit=1`);
    return Boolean(rows?.length);
  }

  async function setUp(passphrase) {
    const user = await JafAuth.currentUser();
    if (!user?.id) throw new Error('Sign in first.');
    if (String(passphrase || '').length < 10) {
      throw new Error('Use at least 10 characters. This is the only thing standing between your SSN and anyone who gets into the database.');
    }

    const salt = JafCrypto.newSalt();
    const key = await JafCrypto.deriveKey(passphrase, salt);
    const verifier = await JafCrypto.makeVerifier(key);
    const recoveryCode = JafCrypto.generateRecoveryCode();
    const recovery = await JafCrypto.wrapKeyForRecovery(key, recoveryCode);

    await JafApi.upsert(META_TABLE, {
      user_id: user.id,
      salt,
      iterations: JafCrypto.ITERATIONS,
      verifier,
      recovery_salt: recovery.salt,
      recovery_wrapped: recovery.wrapped
    }, 'user_id');

    await JafCrypto.cacheKey(key);
    await chrome.storage.local.set({ secureSalt: salt, secureVerifier: verifier });

    // Shown once, never stored. If the user loses both this and the passphrase,
    // the encrypted tier is unrecoverable by anyone including us.
    return { recoveryCode };
  }

  // ── Unlock on a new device, or after a browser restart ────────────────────
  async function unlock(passphrase) {
    const user = await JafAuth.currentUser();
    if (!user?.id) throw new Error('Sign in first.');

    const rows = await JafApi.select(META_TABLE,
      `select=salt,iterations,verifier&user_id=eq.${user.id}&limit=1`);
    const meta = rows?.[0];
    if (!meta) throw new Error('No encryption passphrase has been set up on this account yet.');

    const key = await JafCrypto.deriveKey(passphrase, meta.salt, meta.iterations);
    if (!(await JafCrypto.checkVerifier(key, meta.verifier))) {
      // The verifier is what makes this message honest. Without it, a wrong
      // passphrase and a corrupt blob are indistinguishable.
      throw new Error('That passphrase does not match this account.');
    }

    await JafCrypto.cacheKey(key);
    await chrome.storage.local.set({ secureSalt: meta.salt, secureVerifier: meta.verifier });
    return true;
  }

  async function unlockWithRecoveryCode(code) {
    const user = await JafAuth.currentUser();
    if (!user?.id) throw new Error('Sign in first.');

    const rows = await JafApi.select(META_TABLE,
      `select=verifier,recovery_salt,recovery_wrapped&user_id=eq.${user.id}&limit=1`);
    const meta = rows?.[0];
    if (!meta?.recovery_wrapped) throw new Error('No recovery code is registered for this account.');

    let key;
    try {
      key = await JafCrypto.unwrapKeyFromRecovery(code, meta.recovery_salt, meta.recovery_wrapped);
    } catch (_) {
      throw new Error('That recovery code is not valid.');
    }
    if (!(await JafCrypto.checkVerifier(key, meta.verifier))) {
      throw new Error('That recovery code is not valid.');
    }
    await JafCrypto.cacheKey(key);
    return true;
  }

  const lock = () => JafCrypto.forgetKey();

  // ── Sync ──────────────────────────────────────────────────────────────────
  async function readBlob(name) {
    const stored = await JafStorage.get(BLOBS[name]);
    const out = {};
    for (const key of BLOBS[name]) {
      if (stored[key] !== undefined && stored[key] !== '') out[key] = stored[key];
    }
    return out;
  }

  // Per blob, per field. The row list is fetched without ciphertext; a blob's
  // ciphertext is downloaded only when it has to be merged (remote changed,
  // local changed, or nothing here yet). Each field keeps the newer edit
  // (sync-merge.js), so two devices editing different fields both keep their
  // change, and a deletion travels as a dated tombstone. resolve 'local' /
  // 'remote' is the first-sync chooser: one side wins wholesale.
  async function sync({ resolve = 'auto' } = {}) {
    const user = await JafAuth.currentUser();
    if (!user?.id) return { skipped: 'signed-out' };

    const key = await JafCrypto.cachedKey();
    // Locked is a normal state, not an error. The tracker and settings keep
    // syncing; only this tier waits for the passphrase.
    if (!key) return { skipped: 'locked' };

    const deviceId = await JafStorage.deviceId();
    const snap = await JafStorage.dirtySnapshot();
    const meta = await JafStorage.getMeta();

    const rows = await JafApi.select(TABLE, `select=name,updated_at&user_id=eq.${user.id}`) || [];
    const remoteByName = new Map(rows.map(r => [r.name, r]));

    let pushed = 0, pulled = 0, merged = 0;
    const failed = [];

    for (const name of Object.keys(BLOBS)) {
      // tailoredHistory syncs one row per run (sync-history.js), below.
      if (name === 'tailoredHistory') continue;
      const keys = BLOBS[name];
      const group = 'secure:' + name;
      const dirty = Boolean(snap[group]);
      const localData = await readBlob(name);
      const local = { data: localData, times: await JafStorage.getFieldTimes(keys) };
      const hasLocal = Object.keys(localData).length > 0 || Object.values(local.times).some(t => t.del);
      const remote = remoteByName.get(name);
      const lastPulled = meta[`secure_${name}_pulledAt`];
      const remoteIsNew = Boolean(remote) && (!lastPulled || remote.updated_at > lastPulled);

      const push = async (data, times) => {
        const stamp = new Date().toISOString();
        const ciphertext = await JafCrypto.encryptJson(key, JafMerge.pack(data, times));
        await JafApi.upsert(TABLE, {
          user_id: user.id, name, ciphertext, updated_at: stamp, device_id: deviceId
        }, 'user_id,name');
        // Our own write is not news on the next tick.
        await JafStorage.setMeta({ [`secure_${name}_pulledAt`]: stamp });
        pushed++;
      };

      try {
        if (!remote) {
          if (hasLocal) await push(local.data, local.times);
          await JafStorage.clearDirty(group, snap);
          continue;
        }
        if (!remoteIsNew && !dirty && hasLocal && resolve === 'auto') continue;

        const fetched = await JafApi.select(TABLE,
          `select=ciphertext,updated_at&user_id=eq.${user.id}&name=eq.${encodeURIComponent(name)}&limit=1`);
        let remotePayload;
        try {
          remotePayload = JafMerge.unpack(await JafCrypto.decryptJson(key, fetched?.[0]?.ciphertext));
        } catch (_) {
          // Written under a different key — a passphrase that was reset without
          // re-encrypting. Never silently drop it; surface it and move on.
          failed.push(name);
          continue;
        }

        if (resolve === 'local') { await push(local.data, local.times); await JafStorage.clearDirty(group, snap); continue; }

        const m = JafMerge.merge(keys, local, remotePayload, {
          tieRemote: resolve === 'remote' || (remoteIsNew && !dirty)
        });
        if (Object.keys(m.setLocal).length) await JafStorage.set(m.setLocal, { fromSync: true });
        if (m.removeLocal.length) await JafStorage.remove(m.removeLocal, { fromSync: true });
        await JafStorage.setFieldTimes(m.remoteTimes);
        if (m.newest) await JafStorage.observeStamp(m.newest);
        if (Object.keys(m.setLocal).length || m.removeLocal.length) pulled++;

        if (m.pushNeeded && resolve !== 'remote') { await push(m.data, m.times); merged++; }
        else await JafStorage.setMeta({ [`secure_${name}_pulledAt`]: fetched?.[0]?.updated_at || remote.updated_at });
        await JafStorage.clearDirty(group, snap);
      } catch (error) {
        if (error.offline) throw error;
        failed.push(name);
      }
    }

    let history = null;
    try {
      history = await JafSyncHistory.sync({ key, user, deviceId, listing: rows, snap });
    } catch (error) {
      if (error.offline) throw error;
      failed.push('tailoredHistory');
      history = { error: error.message };
    }

    return { pushed, pulled, merged, failed, history };
  }

  globalThis.JafSyncSecure = {
    BLOBS, isSetUp, setUp, unlock, unlockWithRecoveryCode, lock, sync, readBlob
  };
})();
