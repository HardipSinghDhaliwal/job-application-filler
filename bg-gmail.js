// bg-gmail.js — Gmail: OAuth token, account detection, sending, Gmail sync
//
// Part of the service worker: background.js loads it with importScripts.
// Moved verbatim from background.js in v1.56.0.

// ── GMAIL SYNC: Auto-detect application emails ─────────────────────────────────
async function handleSyncGmail(profile) {
  let token;
  try {
    const scope = 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly';
    // Use the syncFromEmail if specified, otherwise prompt
    token = await getGmailToken(scope, profile.syncFromEmail || null);
  } catch (e) {
    throw new Error('Gmail sign-in failed: ' + e.message);
  }

  // Search Gmail for ALL application-related emails (paginate through all results)
  const query = encodeURIComponent(
    'subject:(application OR "thank you for applying" OR "we received your application" OR "application received" OR "application confirmation" OR interview OR "we regret" OR "not moving forward" OR "next steps" OR "job offer")'
  );

  let messages = [];
  let pageToken = null;
  do {
    const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${query}&maxResults=500${pageToken ? '&pageToken=' + pageToken : ''}`;
    const listRes = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!listRes.ok) throw new Error('Failed to search Gmail. Try again.');
    const listJson = await listRes.json();
    messages = messages.concat(listJson.messages || []);
    pageToken = listJson.nextPageToken || null;
  } while (pageToken);

  if (messages.length === 0) return { applications: [] };

  // Fetch metadata for ALL messages (in parallel batches of 20 to avoid rate limits)
  const BATCH = 20;
  let allDetails = [];
  for (let i = 0; i < messages.length; i += BATCH) {
    const chunk = messages.slice(i, i + BATCH);
    const chunkDetails = await Promise.all(chunk.map(async ({ id }) => {
      const res = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=From`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) return null;
      const json = await res.json();
      const headers = json.payload?.headers || [];
      const get = name => headers.find(h => h.name === name)?.value || '';
      return { subject: get('Subject'), date: get('Date'), from: get('From'), snippet: json.snippet || '' };
    }));
    allDetails = allDetails.concat(chunkDetails);
  }

  const validDetails = allDetails.filter(Boolean);

  // Use AI to parse emails — send in batches of 50 to stay within token limits
  const provider = profile.fastProvider || profile.aiProvider || 'gemini';
  const parseSystem = `You are a job application tracker. Given a list of email subjects, senders, and snippets, identify which ones relate to job applications and extract structured data.

${UNTRUSTED_DATA_RULE}

Return ONLY a valid JSON array. Each item should be:
{
  "company": <company name, inferred from sender domain or subject>,
  "jobTitle": <job title if mentioned, otherwise "">,
  "status": <"Applied"|"Interview"|"Offer"|"Rejected"|"Withdrawn">,
  "date": <ISO date string YYYY-MM-DD, inferred from the Date header>,
  "notes": <brief note about what happened, e.g. "Application confirmation received">
}

Rules:
- Only include emails that clearly relate to a job application
- Skip newsletters, promotional emails, and unrelated messages
- "Applied" = confirmation of application received
- "Interview" = interview invitation or scheduling
- "Offer" = job offer received
- "Rejected" = rejection or "not moving forward"
- If unsure of status, default to "Applied"
- Return [] if no application emails found
Return ONLY the JSON array.`;

  const AI_BATCH = 50;
  let allApps = [];
  for (let i = 0; i < validDetails.length; i += AI_BATCH) {
    const chunk = validDetails.slice(i, i + AI_BATCH);
    const parseUser = `Parse these emails into job application records:\n\n${untrusted('EMAILS', JSON.stringify(chunk, null, 2))}`;
    try {
      let parseResult;
      parseResult = await callProvider(provider, profile, parseSystem, parseUser, true, null, 'gmail-sync');

      const apps = parseJSON(parseResult.text);
      if (Array.isArray(apps)) allApps = allApps.concat(apps);
    } catch (_) { /* skip failed batch */ }
  }

  return { applications: allApps };
}

// ── Shared OAuth helper ───────────────────────────────────────────────────────
async function getGmailToken(scope = 'https://www.googleapis.com/auth/gmail.send', fromEmail = null) {
  const stored = await new Promise(r => chrome.storage.local.get('gmailClientId', r));
  const clientId = stored.gmailClientId?.trim();
  if (!clientId) {
    throw new Error('No Gmail Client ID found. Go to ⚙️ Settings → Gmail Email Feature and paste your OAuth2 Client ID.');
  }

  const redirectUri = chrome.identity.getRedirectURL();
  const params = {
    client_id:     clientId,
    response_type: 'token',
    redirect_uri:  redirectUri,
    scope,
  };
  // login_hint pre-selects the account silently — no account-picker shown
  if (fromEmail) {
    params.login_hint = fromEmail;
  } else {
    params.prompt = 'select_account';
  }

  const authUrl = 'https://accounts.google.com/o/oauth2/auth?' + new URLSearchParams(params);

  return new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true }, (redirectUrl) => {
      if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
      const match = redirectUrl?.match(/access_token=([^&]+)/);
      if (match) resolve(decodeURIComponent(match[1]));
      else reject(new Error('Could not get access token.'));
    });
  });
}

// ── Detect / Connect a Gmail account ─────────────────────────────────────────
async function detectGmailAccount(clientId) {
  // Temporarily override clientId just for this detection flow
  const stored = await new Promise(r => chrome.storage.local.get('gmailClientId', r));
  if (!clientId) clientId = stored.gmailClientId?.trim();
  if (!clientId) throw new Error('No Gmail Client ID set. Add it in Settings first.');

  const redirectUri = chrome.identity.getRedirectURL();
  const authUrl = 'https://accounts.google.com/o/oauth2/auth?' + new URLSearchParams({
    client_id:     clientId,
    response_type: 'token',
    redirect_uri:  redirectUri,
    scope:         'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/userinfo.email',
    prompt:        'select_account'  // always show picker so user can choose any account
  });

  const token = await new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true }, (redirectUrl) => {
      if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
      const match = redirectUrl?.match(/access_token=([^&]+)/);
      if (match) resolve(decodeURIComponent(match[1]));
      else reject(new Error('Could not get access token.'));
    });
  });

  // Fetch email address from userinfo
  const res = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) throw new Error('Could not fetch account info.');
  const info = await res.json();
  return { email: info.email, name: info.name || info.email };
}

// ── SEND EMAIL via Gmail API ──────────────────────────────────────────────────
async function handleSendEmail({ to, subject, body, pdfBase64, pdfName, coverLetterText, coverLetterName, extraAttachments, fromEmail }) {
  // Use login_hint if a specific "from" account is selected
  const scope = 'https://www.googleapis.com/auth/gmail.send';
  let token;
  try {
    token = await getGmailToken(scope, fromEmail || null);
  } catch (e) {
    throw new Error('Gmail sign-in failed: ' + e.message);
  }

  const boundary = 'bnd_' + Math.random().toString(36).slice(2);

  // Build plain-text body part
  const bodyB64 = btoa(unescape(encodeURIComponent(body)));

  let mime = [
    'MIME-Version: 1.0',
    `To: ${to}`,
    `Subject: ${subject}`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    bodyB64,
  ].join('\r\n');

  // Attach resume PDF if provided
  if (pdfBase64) {
    mime += '\r\n' + [
      `--${boundary}`,
      'Content-Type: application/pdf',
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${pdfName || 'resume.pdf'}"`,
      '',
      pdfBase64,
    ].join('\r\n');
  }

  // Attach cover letter as plain text file if provided
  if (coverLetterText) {
    const clB64 = btoa(unescape(encodeURIComponent(coverLetterText)));
    mime += '\r\n' + [
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${coverLetterName || 'Cover_Letter.txt'}"`,
      '',
      clB64,
    ].join('\r\n');
  }

  // Attach any extra files (e.g. certifications)
  if (Array.isArray(extraAttachments)) {
    for (const att of extraAttachments) {
      if (!att?.base64) continue;
      mime += '\r\n' + [
        `--${boundary}`,
        `Content-Type: ${att.mime || 'application/pdf'}`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${att.name || 'attachment.pdf'}"`,
        '',
        att.base64,
      ].join('\r\n');
    }
  }

  mime += `\r\n--${boundary}--`;

  // Base64url encode
  const encodedMime = btoa(unescape(encodeURIComponent(mime)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ raw: encodedMime })
  });

  if (!res.ok) {
    if (res.status === 401) {
      await new Promise(r => chrome.identity.removeCachedAuthToken({ token }, r));
      throw new Error('Auth expired — please try sending again.');
    }
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Gmail API error ${res.status}`);
  }

  return { success: true };
}
