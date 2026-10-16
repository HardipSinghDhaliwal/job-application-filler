// sync-auth.js — Supabase GoTrue over plain fetch.
//
// No SDK. Supabase's auth API is REST, so email/password sign-in is one POST
// and there is nothing for Manifest V3 to object to. (This is the reason the
// architecture picked Supabase over Firebase: the Firebase Auth SDK injects
// remote <script> tags, which MV3 forbids and the Web Store rejects.)
//
// Token handling:
//   refresh token → chrome.storage.local  (survives browser restart)
//   access token  → chrome.storage.session (dies with the browser)
// The service worker sleeps, so nothing can live in a setTimeout; the engine
// refreshes on a chrome.alarms tick instead.

(() => {
  if (globalThis.JafAuth) return;

  const SESSION_KEY = 'syncSession';   // { refreshToken, userId, email, expiresAt }
  const ACCESS_KEY  = 'syncAccess';    // { token, expiresAt } — session area
  const CONFIG_KEY  = 'syncConfig';    // { url, anonKey }
  const REFRESH_SKEW_MS = 60_000;      // refresh a minute before expiry

  let refreshInFlight = null;

  // ── Config ────────────────────────────────────────────────────────────────
  // The project URL and anon key are entered on the options page rather than
  // baked in, so this ships without anyone's project details. The anon key is
  // public by design — it identifies the project, it grants nothing. RLS is
  // what protects rows.
  async function getConfig() {
    const d = await chrome.storage.local.get(CONFIG_KEY);
    const cfg = d[CONFIG_KEY] || {};
    if (!cfg.url || !cfg.anonKey) return null;
    return { url: String(cfg.url).replace(/\/+$/, ''), anonKey: cfg.anonKey };
  }

  async function setConfig({ url, anonKey }) {
    const clean = String(url || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(clean)) {
      throw new Error('That does not look like a Supabase project URL. Expected https://<project>.supabase.co');
    }
    if (!String(anonKey || '').trim()) throw new Error('The anon key is required.');
    await chrome.storage.local.set({ [CONFIG_KEY]: { url: clean, anonKey: String(anonKey).trim() } });
  }

  async function isConfigured() {
    return Boolean(await getConfig());
  }

  // ── Session state ─────────────────────────────────────────────────────────
  async function getSession() {
    const d = await chrome.storage.local.get(SESSION_KEY);
    return d[SESSION_KEY] || null;
  }

  async function setSession(session) {
    await chrome.storage.local.set({ [SESSION_KEY]: session });
  }

  async function clearSession() {
    await chrome.storage.local.remove(SESSION_KEY);
    try { await chrome.storage.session.remove(ACCESS_KEY); } catch (_) {}
  }

  async function isSignedIn() {
    return Boolean((await getSession())?.refreshToken);
  }

  async function currentUser() {
    const s = await getSession();
    return s ? { id: s.userId, email: s.email } : null;
  }

  // ── HTTP ──────────────────────────────────────────────────────────────────
  async function authFetch(path, { method = 'POST', body, token } = {}) {
    const cfg = await getConfig();
    if (!cfg) throw new Error('Cloud sync is not configured yet.');

    const headers = { apikey: cfg.anonKey, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    let response;
    try {
      response = await fetch(`${cfg.url}/auth/v1${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch (_) {
      // Distinguish "no network" from "server said no" — the caller shows very
      // different messages, and a paused free project looks like the former.
      const error = new Error('Could not reach the sync server. Check your connection, or whether the Supabase project is paused.');
      error.offline = true;
      throw error;
    }

    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}

    if (!response.ok) {
      const message = json?.error_description || json?.msg || json?.message || json?.error
        || `Sign-in failed (HTTP ${response.status}).`;
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }
    return json;
  }

  function storeTokens(payload, fallbackEmail) {
    const expiresAt = Date.now() + (Number(payload.expires_in) || 3600) * 1000;
    const session = {
      refreshToken: payload.refresh_token,
      userId: payload.user?.id || null,
      email: payload.user?.email || fallbackEmail || '',
      expiresAt
    };
    return Promise.all([
      setSession(session),
      chrome.storage.session.set({ [ACCESS_KEY]: { token: payload.access_token, expiresAt } })
        .catch(() => {})
    ]).then(() => session);
  }

  // ── Sign up / in / out ────────────────────────────────────────────────────
  async function signUp(email, password) {
    const payload = await authFetch('/signup', { body: { email, password } });
    // With email confirmation on, signup returns a user but no session. That
    // is not an error — it means "go click the link", and the caller says so.
    if (!payload?.access_token) {
      return { confirmationRequired: true, email };
    }
    await storeTokens(payload, email);
    return { confirmationRequired: false, email };
  }

  async function signIn(email, password) {
    const payload = await authFetch('/token?grant_type=password', {
      body: { email, password }
    });
    return storeTokens(payload, email);
  }

  async function signOut() {
    // Best-effort server-side revoke; the local clear is what matters and must
    // happen even when the network is down.
    try {
      const token = await peekAccessToken();
      if (token) await authFetch('/logout', { body: {}, token });
    } catch (_) {}
    await clearSession();
  }

  async function requestPasswordReset(email) {
    await authFetch('/recover', { body: { email } });
  }

  // ── Google, via chrome.identity ───────────────────────────────────────────
  // launchWebAuthFlow, not signInWithPopup: the extension's own redirect URL
  // means no external page has to be hosted and nothing loads remote code.
  // Register the returned URL in Supabase → Authentication → URL Configuration.
  function redirectUrl() {
    return chrome.identity.getRedirectURL();
  }

  async function signInWithGoogle() {
    const cfg = await getConfig();
    if (!cfg) throw new Error('Cloud sync is not configured yet.');

    const authUrl = `${cfg.url}/auth/v1/authorize`
      + `?provider=google&redirect_to=${encodeURIComponent(redirectUrl())}`;

    const returned = await chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true });
    if (!returned) throw new Error('Google sign-in was cancelled.');

    // Supabase returns tokens in the fragment.
    const fragment = new URLSearchParams(returned.split('#')[1] || '');
    const refresh = fragment.get('refresh_token');
    const access  = fragment.get('access_token');
    if (!refresh || !access) {
      throw new Error(fragment.get('error_description') || 'Google sign-in did not return a session.');
    }

    const expiresAt = Date.now() + (Number(fragment.get('expires_in')) || 3600) * 1000;
    await setSession({ refreshToken: refresh, userId: null, email: '', expiresAt });
    try { await chrome.storage.session.set({ [ACCESS_KEY]: { token: access, expiresAt } }); } catch (_) {}

    // The fragment carries no profile, so fill in id and email from /user.
    try {
      const user = await authFetch('/user', { method: 'GET', token: access });
      await setSession({ refreshToken: refresh, userId: user?.id || null, email: user?.email || '', expiresAt });
    } catch (_) {}

    return currentUser();
  }

  // ── Access tokens ─────────────────────────────────────────────────────────
  async function peekAccessToken() {
    try {
      const d = await chrome.storage.session.get(ACCESS_KEY);
      const entry = d[ACCESS_KEY];
      if (entry?.token && entry.expiresAt > Date.now() + REFRESH_SKEW_MS) return entry.token;
    } catch (_) {}
    return null;
  }

  // The single entry point every API call uses. Returns a valid token or null
  // when signed out — callers treat null as "skip this sync", never as an error.
  async function getAccessToken() {
    const cached = await peekAccessToken();
    if (cached) return cached;

    const session = await getSession();
    if (!session?.refreshToken) return null;

    // Collapse concurrent refreshes: several sync tasks can wake at once and
    // Supabase rotates the refresh token, so a second parallel call would be
    // presenting one that has already been spent.
    if (!refreshInFlight) {
      refreshInFlight = (async () => {
        try {
          const payload = await authFetch('/token?grant_type=refresh_token', {
            body: { refresh_token: session.refreshToken }
          });
          await storeTokens(payload, session.email);
          return payload.access_token;
        } catch (error) {
          // A rejected refresh token means the session is genuinely dead, so
          // clear it. A network failure means try again later — clearing there
          // would sign the user out every time their wifi dropped.
          if (!error.offline && error.status && error.status < 500) await clearSession();
          return null;
        } finally {
          refreshInFlight = null;
        }
      })();
    }
    return refreshInFlight;
  }

  globalThis.JafAuth = {
    getConfig, setConfig, isConfigured,
    signUp, signIn, signOut, signInWithGoogle, requestPasswordReset,
    isSignedIn, currentUser, getSession, clearSession,
    getAccessToken, redirectUrl
  };
})();
