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

  const BLOBS = {
    pii: [
      'ssn', 'dateOfBirth', 'driversLicenseNumber', 'driversLicenseExpiry',
      'gender', 'ethnicity', 'race', 'veteranStatus', 'disabilityStatus',
      'felonyRecord', 'felonyDetails', 'snapBenefits', 'tanfBenefits',
      'ssiBenefits', 'unemployed27weeks', 'vocationalRehab'
    ],
    resume: ['resume', 'baseResumeTex', 'resumeFacts', 'resumeTexHash'],
    pdf: ['pdfBase64', 'pdfName'],
    tailoredHistory: ['tailoredHistory']
  };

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

  async function sync({ resolve = 'auto' } = {}) {
    const user = await JafAuth.currentUser();
    if (!user?.id) return { skipped: 'signed-out' };

    const key = await JafCrypto.cachedKey();
    // Locked is a normal state, not an error. The tracker and settings keep
    // syncing; only this tier waits for the passphrase.
    if (!key) return { skipped: 'locked' };

    const deviceId = await JafStorage.deviceId();
    const dirty = (await JafStorage.getDirty()).has('secure');
    const meta = await JafStorage.getMeta();

    const rows = await JafApi.select(TABLE, `select=*&user_id=eq.${user.id}`) || [];
    const remoteByName = new Map(rows.map(r => [r.name, r]));

    let pushed = 0, pulled = 0, failed = [];

    for (const name of Object.keys(BLOBS)) {
      const local = await readBlob(name);
      const hasLocal = Object.keys(local).length > 0;
      const remote = remoteByName.get(name);
      const lastPulled = meta[`secure_${name}_pulledAt`];
      const remoteIsNew = remote && (!lastPulled || remote.updated_at > lastPulled);

      const push = async () => {
        if (!hasLocal) return;
        const ciphertext = await JafCrypto.encryptJson(key, local);
        await JafApi.upsert(TABLE, {
          user_id: user.id, name, ciphertext,
          updated_at: new Date().toISOString(), device_id: deviceId
        }, 'user_id,name');
        pushed++;
      };

      const pull = async () => {
        let data;
        try {
          data = await JafCrypto.decryptJson(key, remote.ciphertext);
        } catch (_) {
          // Written under a different key — a passphrase that was reset without
          // re-encrypting. Never silently drop it; surface it and move on.
          failed.push(name);
          return;
        }
        const allowed = new Set(BLOBS[name]);
        const patch = {};
        for (const [k, v] of Object.entries(data)) if (allowed.has(k)) patch[k] = v;
        if (Object.keys(patch).length) await JafStorage.set(patch, { fromSync: true });
        await JafStorage.setMeta({ [`secure_${name}_pulledAt`]: remote.updated_at });
        pulled++;
      };

      if (resolve === 'local')  { await push(); continue; }
      if (resolve === 'remote') { if (remote) await pull(); continue; }

      if (!remote)                    { await push(); continue; }
      if (!hasLocal)                  { await pull(); continue; }
      if (remoteIsNew && !dirty)      { await pull(); continue; }
      if (dirty)                      { await push(); continue; }
    }

    if (!failed.length) await JafStorage.clearDirty('secure');
    return { pushed, pulled, failed };
  }

  globalThis.JafSyncSecure = {
    BLOBS, isSetUp, setUp, unlock, unlockWithRecoveryCode, lock, sync, readBlob
  };
})();
