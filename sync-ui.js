// sync-ui.js — the Cloud Sync panel on the options page.
//
// Signed out is a fully supported state, not a degraded one: everything in the
// extension works without an account, and this panel is the only thing that
// changes. That is deliberate — a mandatory login would mean a paused free
// project or an expired token leaves you unable to fill an application.

(() => {
  const $ = (id) => document.getElementById(id);
  const show = (el, on) => { if (el) el.style.display = on ? '' : 'none'; };

  function say(message, kind = '') {
    const el = $('syncMsg');
    if (!el) return;
    el.textContent = message || '';
    el.dataset.kind = kind;
  }

  function busy(button, on, label) {
    if (!button) return;
    if (on) {
      button.dataset.label = button.textContent;
      button.textContent = label || 'Working…';
      button.disabled = true;
    } else {
      button.textContent = button.dataset.label || button.textContent;
      button.disabled = false;
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────
  async function render() {
    const configured = await JafAuth.isConfigured();
    const user = await JafAuth.currentUser();
    const signedIn = Boolean(user);

    show($('syncSetupBlock'), !configured);
    show($('syncAuthBlock'), configured && !signedIn);
    show($('syncActiveBlock'), configured && signedIn);

    if (configured) {
      const cfg = await JafAuth.getConfig();
      if ($('supabaseUrl') && !$('supabaseUrl').value) $('supabaseUrl').value = cfg.url;
    }
    if ($('syncRedirectUrl')) $('syncRedirectUrl').textContent = JafAuth.redirectUrl();

    if (!signedIn) return;

    $('syncAccountEmail').textContent = user.email || '(signed in)';

    const status = await JafSyncEngine.getStatus();
    const stamp = status.at ? new Date(status.at).toLocaleString() : 'never';
    const text = {
      ok: `Last synced ${stamp}`,
      syncing: 'Syncing…',
      offline: `Offline — last synced ${stamp}. Retrying automatically.`,
      error: `Sync problem: ${status.message || 'unknown'}`,
      conflict: 'Needs your decision — see below.',
      'signed-out': 'Signed out.'
    }[status.state] || `Last synced ${stamp}`;
    $('syncStatusLine').textContent = text;
    $('syncStatusLine').dataset.state = status.state || '';
    if (status.state === 'conflict' && status.conflict?.differences) showConflict(status.conflict);

    const enabled = await JafStorage.getValue('syncEnabled', true);
    if ($('syncEnabledToggle')) $('syncEnabledToggle').checked = Boolean(enabled);

    // Encryption sub-panel
    let setUp = false;
    try { setUp = await JafSyncSecure.isSetUp(); } catch (_) {}
    const unlocked = await JafCrypto.isUnlocked();
    show($('secureSetupBlock'), !setUp);
    show($('secureUnlockBlock'), setUp && !unlocked);
    show($('secureReadyBlock'), setUp && unlocked);
  }

  // ── Project setup ─────────────────────────────────────────────────────────
  $('syncSaveConfigBtn')?.addEventListener('click', async (e) => {
    busy(e.currentTarget, true, 'Saving…');
    try {
      await JafAuth.setConfig({ url: $('supabaseUrl').value, anonKey: $('supabaseAnonKey').value });
      say('Project saved. Now create an account or sign in.', 'ok');
      $('supabaseAnonKey').value = '';
      await render();
    } catch (error) {
      say(error.message, 'error');
    } finally { busy(e.currentTarget, false); }
  });

  // ── Auth ──────────────────────────────────────────────────────────────────
  $('syncSignInBtn')?.addEventListener('click', async (e) => {
    const email = $('syncEmail').value.trim();
    const password = $('syncPassword').value;
    if (!email || !password) return say('Email and password are both required.', 'error');

    busy(e.currentTarget, true, 'Signing in…');
    try {
      await JafAuth.signIn(email, password);
      $('syncPassword').value = '';
      say('Signed in. Running the first sync…', 'ok');
      await render();
      await runFirstSync();
    } catch (error) {
      say(error.message, 'error');
    } finally { busy(e.currentTarget, false); await render(); }
  });

  $('syncSignUpBtn')?.addEventListener('click', async (e) => {
    const email = $('syncEmail').value.trim();
    const password = $('syncPassword').value;
    if (!email || password.length < 8) {
      return say('Enter an email and a password of at least 8 characters.', 'error');
    }
    busy(e.currentTarget, true, 'Creating…');
    try {
      const result = await JafAuth.signUp(email, password);
      $('syncPassword').value = '';
      say(result.confirmationRequired
        ? `Account created. Check ${email} for a confirmation link, then sign in.`
        : 'Account created and signed in. Running the first sync…', 'ok');
      await render();
      if (!result.confirmationRequired) await runFirstSync();
    } catch (error) {
      say(error.message, 'error');
    } finally { busy(e.currentTarget, false); }
  });

  $('syncGoogleBtn')?.addEventListener('click', async (e) => {
    busy(e.currentTarget, true, 'Opening Google…');
    try {
      await JafAuth.signInWithGoogle();
      say('Signed in with Google. Running the first sync…', 'ok');
      await render();
      await runFirstSync();
    } catch (error) {
      say(error.message, 'error');
    } finally { busy(e.currentTarget, false); }
  });

  $('syncForgotBtn')?.addEventListener('click', async () => {
    const email = $('syncEmail').value.trim();
    if (!email) return say('Enter your email first.', 'error');
    try {
      await JafAuth.requestPasswordReset(email);
      say(`If an account exists for ${email}, a reset link is on its way.`, 'ok');
    } catch (error) { say(error.message, 'error'); }
  });

  $('syncSignOutBtn')?.addEventListener('click', async () => {
    await JafSyncEngine.signOutAndKeepLocal();
    say('Signed out. Everything on this device is untouched.', 'ok');
    await render();
  });

  // ── First sync and the conflict chooser ───────────────────────────────────
  async function runFirstSync(resolve = 'auto') {
    say('Backing up this device, then syncing…');
    try {
      const result = await JafSyncEngine.firstSync({ resolve });
      if (result.conflict) return showConflict(result.profile);
      show($('syncConflictBlock'), false);
      const jobs = result.jobs || {};
      say(`Synced. ${jobs.total ?? 0} jobs, ${result.profile?.fields ?? 0} profile fields.`, 'ok');
      await JafSyncEngine.start();
    } catch (error) {
      say(`First sync failed: ${error.message}. Nothing was changed on this device.`, 'error');
    }
    await render();
  }

  // Both sides have data and they differ. Never guess here — this is the one
  // place a wrong automatic choice destroys work the user cannot get back.
  function showConflict(profile) {
    show($('syncConflictBlock'), true);
    $('syncConflictSummary').textContent =
      `This device has ${profile.localCount} fields, the account has ${profile.remoteCount}, and ${profile.differences.length} differ.`;

    $('syncConflictList').innerHTML = profile.differences.slice(0, 40).map(d => `
      <tr>
        <td class="k">${escapeHtml(d.key)}</td>
        <td>${escapeHtml(preview(d.local)) || '<em>empty</em>'}</td>
        <td>${escapeHtml(preview(d.remote)) || '<em>empty</em>'}</td>
      </tr>`).join('');

    say('Choose which copy to keep.', 'warn');
  }

  const preview = (value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
    return text.length > 60 ? text.slice(0, 60) + '…' : text;
  };

  const escapeHtml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  $('syncKeepLocalBtn')?.addEventListener('click', () => runFirstSync('local'));
  $('syncKeepRemoteBtn')?.addEventListener('click', () => runFirstSync('remote'));

  // ── Manual controls ───────────────────────────────────────────────────────
  $('syncNowBtn')?.addEventListener('click', async (e) => {
    busy(e.currentTarget, true, 'Syncing…');
    const result = await JafSyncEngine.syncNow({ force: true });
    const errors = Object.entries(result).filter(([, v]) => v?.error);
    say(errors.length ? `${errors[0][0]}: ${errors[0][1].error}` : 'Synced.', errors.length ? 'error' : 'ok');
    busy(e.currentTarget, false);
    await render();
  });

  $('syncEnabledToggle')?.addEventListener('change', async (e) => {
    await JafStorage.set({ syncEnabled: e.target.checked });
    if (e.target.checked) { await JafSyncEngine.start(); say('Sync on.', 'ok'); }
    else { await JafSyncEngine.stop(); say('Sync paused. Local data is untouched.', 'ok'); }
  });

  $('syncBackupBtn')?.addEventListener('click', async () => {
    const json = await JafSyncEngine.exportBackupJson();
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `jaf-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    say('Backup downloaded.', 'ok');
  });

  // ── Encryption ────────────────────────────────────────────────────────────
  $('secureSetupBtn')?.addEventListener('click', async (e) => {
    const passphrase = $('securePassphrase').value;
    const confirm = $('securePassphrase2').value;
    if (passphrase !== confirm) return say('The two passphrases do not match.', 'error');

    busy(e.currentTarget, true, 'Deriving key…');
    try {
      const { recoveryCode } = await JafSyncSecure.setUp(passphrase);
      $('securePassphrase').value = '';
      $('securePassphrase2').value = '';
      $('secureRecoveryCode').textContent = recoveryCode;
      show($('secureRecoveryBlock'), true);
      say('Encryption on. Save the recovery code below — it is shown once.', 'warn');
      await JafSyncSecure.sync();
    } catch (error) {
      say(error.message, 'error');
    } finally { busy(e.currentTarget, false); await render(); }
  });

  $('secureUnlockBtn')?.addEventListener('click', async (e) => {
    busy(e.currentTarget, true, 'Unlocking…');
    try {
      await JafSyncSecure.unlock($('secureUnlockPassphrase').value);
      $('secureUnlockPassphrase').value = '';
      const result = await JafSyncSecure.sync();
      say(`Unlocked. ${result.pulled} encrypted items restored.`, 'ok');
    } catch (error) {
      say(error.message, 'error');
    } finally { busy(e.currentTarget, false); await render(); }
  });

  $('secureRecoveryBtn')?.addEventListener('click', async (e) => {
    busy(e.currentTarget, true, 'Checking…');
    try {
      await JafSyncSecure.unlockWithRecoveryCode($('secureRecoveryInput').value);
      $('secureRecoveryInput').value = '';
      const result = await JafSyncSecure.sync();
      say(`Recovered. ${result.pulled} encrypted items restored. Set a new passphrase you will remember.`, 'ok');
    } catch (error) {
      say(error.message, 'error');
    } finally { busy(e.currentTarget, false); await render(); }
  });

  $('secureLockBtn')?.addEventListener('click', async () => {
    await JafSyncSecure.lock();
    say('Locked. Your sensitive fields stay on this device but will not sync until you unlock.', 'ok');
    await render();
  });

  document.addEventListener('DOMContentLoaded', render);
  if (document.readyState !== 'loading') render();
})();
