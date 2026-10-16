// sync-crypto.js — client-side encryption for the sensitive tier.
//
// What this protects: ssn, dateOfBirth, driversLicenseNumber, the EEO and WOTC
// disclosures, the resume and the resume PDF. A Social Security number and a
// driver's license number are identity-theft primitives; the disclosure answers
// carry the heaviest handling obligations of anything in the store. Putting
// them in a Postgres row readable from a web dashboard means one bad RLS policy
// or one compromised login exposes all of it in plaintext.
//
// So the server only ever holds ciphertext. The key is derived on this device
// from a passphrase that is never transmitted, and the server cannot decrypt,
// cannot test guesses, and cannot reset it.
//
// The cost, stated plainly because it is real: lose the passphrase and lose the
// encrypted tier. Setup issues a recovery code that wraps the same key; that
// code is the only other way back in.
//
// WebCrypto only. Nothing to inline, no library, no CSP issue.

(() => {
  if (globalThis.JafCrypto) return;

  const ITERATIONS = 600_000;          // PBKDF2-SHA256
  const KEY_BITS = 256;                // AES-GCM
  const IV_BYTES = 12;
  const SALT_BYTES = 16;
  const VERIFIER_PLAINTEXT = 'jaf-verifier-v1';
  const SESSION_KEY = 'secureKey';     // session area — dies with the browser

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  // ── base64 for arbitrary bytes ────────────────────────────────────────────
  // Chunked: String.fromCharCode(...bytes) blows the call stack on a 670 KB
  // resume PDF, which is exactly the payload this has to carry.
  function toB64(bytes) {
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }

  function fromB64(text) {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  // ── Key derivation ────────────────────────────────────────────────────────
  async function deriveKey(passphrase, saltB64, iterations = ITERATIONS) {
    const material = await crypto.subtle.importKey(
      'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: fromB64(saltB64), iterations, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: KEY_BITS },
      true,                                  // extractable: the recovery code needs to wrap it
      ['encrypt', 'decrypt']
    );
  }

  function newSalt() {
    return toB64(crypto.getRandomValues(new Uint8Array(SALT_BYTES)));
  }

  // ── Encrypt / decrypt ─────────────────────────────────────────────────────
  // Wire format is iv || ciphertext, base64. A fresh IV per call, which for
  // AES-GCM is not optional: reusing one with the same key breaks the cipher.
  async function encrypt(key, plaintext) {
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plaintext));
    const out = new Uint8Array(iv.length + body.byteLength);
    out.set(iv, 0);
    out.set(new Uint8Array(body), iv.length);
    return toB64(out);
  }

  async function decrypt(key, payloadB64) {
    const bytes = fromB64(payloadB64);
    const iv = bytes.subarray(0, IV_BYTES);
    const body = bytes.subarray(IV_BYTES);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, body);
    return dec.decode(plain);
  }

  const encryptJson = (key, value) => encrypt(key, JSON.stringify(value));
  const decryptJson = async (key, payload) => JSON.parse(await decrypt(key, payload));

  // ── Verifier ──────────────────────────────────────────────────────────────
  // A known plaintext encrypted under the derived key. It lets a new device
  // tell "wrong passphrase" from "corrupt data" — AES-GCM fails identically for
  // both — without the server learning anything it could test guesses against.
  const makeVerifier = (key) => encrypt(key, VERIFIER_PLAINTEXT);

  async function checkVerifier(key, verifier) {
    try { return (await decrypt(key, verifier)) === VERIFIER_PLAINTEXT; }
    catch (_) { return false; }
  }

  // ── Recovery code ─────────────────────────────────────────────────────────
  // 32 random bits of entropy in groups of four, wrapping the same AES key. If
  // the passphrase is forgotten this is the only way back to the data, which is
  // why setup makes the user acknowledge saving it somewhere outside the browser.
  const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no I/L/O/0/1

  function generateRecoveryCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    const chars = [...bytes].map(b => ALPHABET[b % ALPHABET.length]);
    return chars.join('').replace(/(.{5})(?=.)/g, '$1-');   // XXXXX-XXXXX-XXXXX-XXXXX
  }

  const normalizeRecoveryCode = (code) =>
    String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  // The recovery code is itself a passphrase over its own salt, and what it
  // encrypts is the raw AES key. Restoring derives from the code, unwraps the
  // key, and the user is back in without ever knowing the original passphrase.
  async function wrapKeyForRecovery(key, code) {
    const salt = newSalt();
    const wrappingKey = await deriveKey(normalizeRecoveryCode(code), salt);
    const raw = await crypto.subtle.exportKey('raw', key);
    return { salt, wrapped: await encrypt(wrappingKey, toB64(new Uint8Array(raw))) };
  }

  async function unwrapKeyFromRecovery(code, salt, wrapped) {
    const wrappingKey = await deriveKey(normalizeRecoveryCode(code), salt);
    const rawB64 = await decrypt(wrappingKey, wrapped);
    return crypto.subtle.importKey(
      'raw', fromB64(rawB64), { name: 'AES-GCM', length: KEY_BITS }, true, ['encrypt', 'decrypt']
    );
  }

  // ── Session key cache ─────────────────────────────────────────────────────
  // The derived key lives in the session area, so it survives popup opens and
  // service-worker restarts but dies when the browser closes. One passphrase
  // entry per browser session, not per sync.
  async function cacheKey(key) {
    const raw = await crypto.subtle.exportKey('raw', key);
    try { await chrome.storage.session.set({ [SESSION_KEY]: toB64(new Uint8Array(raw)) }); }
    catch (_) {}
  }

  async function cachedKey() {
    try {
      const d = await chrome.storage.session.get(SESSION_KEY);
      if (!d[SESSION_KEY]) return null;
      return await crypto.subtle.importKey(
        'raw', fromB64(d[SESSION_KEY]), { name: 'AES-GCM', length: KEY_BITS }, true, ['encrypt', 'decrypt']
      );
    } catch (_) { return null; }
  }

  async function forgetKey() {
    try { await chrome.storage.session.remove(SESSION_KEY); } catch (_) {}
  }

  const isUnlocked = async () => Boolean(await cachedKey());

  globalThis.JafCrypto = {
    ITERATIONS,
    deriveKey, newSalt,
    encrypt, decrypt, encryptJson, decryptJson,
    makeVerifier, checkVerifier,
    generateRecoveryCode, normalizeRecoveryCode, wrapKeyForRecovery, unwrapKeyFromRecovery,
    cacheKey, cachedKey, forgetKey, isUnlocked,
    toB64, fromB64
  };
})();
