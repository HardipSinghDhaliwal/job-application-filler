// panel-fill.js — Fill with the shared engine (vendor/jaf-core)
//
// Part of the side panel (popup.html), loaded after the jaf-core files and
// before the wiring. The engine decides; this file is its host in Chrome:
//   collect  inject page-collect.js + page-apply.js into every frame of the
//            tab and list each frame's fields (ids are "<frameId>::<id>", so
//            two frames never share one)
//   apply    one field in its own frame, then read it back
//   ai       the worker's JAF_AI message (bg-fill.js); keys stay there
//
// jafEngineFill(tabId, { frameIds, onStep }) → the engine's report:
//   { filled, needsYou, failed, rounds, aiError, undo }

const JAF_FILL_PROFILE_KEYS = [
  'fullName', 'legalFirstName', 'middleName', 'legalLastName', 'suffix', 'preferredName', 'email', 'phone',
  'secondaryPhone', 'linkedin', 'portfolio', 'github', 'streetAddress', 'city', 'state', 'zipCode', 'country',
  'location', 'county', 'currentCompany', 'currentTitle', 'jobTitle', 'yearsExp', 'salary', 'workAuth',
  'authorizedUS', 'needsSponsorship', 'usCitizen', 'availableStartDate', 'referralSource', 'referralName',
  'institutionName', 'institutionCity', 'institutionState', 'degree', 'major', 'minor', 'graduationYear', 'gpa',
  'graduated', 'isOver18', 'hasTransportation', 'hasDriversLicense', 'willingOvertime', 'willingWeekends',
  'willingRelocate', 'willingTravel', 'canLift', 'willingBackgroundCheck', 'willingDrugTest', 'schedulePreference',
  'smsConsent', 'languages', 'gender', 'ethnicity', 'race', 'veteranStatus', 'disabilityStatus', 'pronouns',
  'hispanicLatino', 'felonyRecord', 'felonyDetails', 'dateOfBirth', 'driversLicenseNumber', 'driversLicenseExpiry',
  'ssn', 'resumeFacts', 'answerBank'
];
const JAF_ENGINE_FILES = ['vendor/jaf-core/page-collect.js', 'vendor/jaf-core/page-apply.js'];

// "Q: …\nA: …" blocks, blank-line separated (Settings → Answer bank).
function jafParseAnswerBank(text) {
  return String(text || '').split(/\n\s*\n/).map(block => {
    const q = (block.match(/^\s*Q:\s*([\s\S]*?)(?=^\s*A:|$)/m) || [])[1];
    const a = (block.match(/^\s*A:\s*([\s\S]*)$/m) || [])[1];
    return q && a ? { q: q.trim(), a: a.trim() } : null;
  }).filter(Boolean);
}

// CAPTCHA widgets are never read or filled (their inner fields are not questions).
const JAF_CAPTCHA_FRAME = /hcaptcha\.com|recaptcha|google\.com\/recaptcha|challenges\.cloudflare\.com|turnstile|arkoselabs|funcaptcha|captcha/i;

async function jafFrameIds(tabId) {
  try {
    const frames = await chrome.webNavigation.getAllFrames({ tabId });
    if (frames && frames.length) return frames.filter(f => /^(https?:|about:|data:)/.test(f.url || '') && !JAF_CAPTCHA_FRAME.test(f.url || '')).map(f => f.frameId);
  } catch (_) {}
  return [0];
}

function jafEngineHost(tabId, opts = {}) {
  const local = (id) => id.slice(id.indexOf('::') + 2);
  const inFrame = async (frameId, func, args) => {
    const [res] = await jafExecuteScript({ target: { tabId, frameIds: [frameId] }, func, args: args || [] });
    return res ? res.result : undefined;
  };
  return {
    async collect() {
      const ids = opts.frameIds || await jafFrameIds(tabId);
      const out = [];
      await Promise.all(ids.map(async (frameId) => {
        try {
          await jafExecuteScript({ target: { tabId, frameIds: [frameId] }, files: JAF_ENGINE_FILES });
          const r = await inFrame(frameId, () => globalThis.JafPage.collect());
          if (r && r.fields) out.push({ frame: frameId, url: r.url, fields: r.fields.map(f => ({ ...f, id: frameId + '::' + f.id })) });
        } catch (_) { /* a frame without access, or gone */ }
      }));
      out.sort((a, b) => a.frame - b.frame);
      return out;
    },
    apply(field, value, hint) {
      return inFrame(field.frame, (id, v, h) => globalThis.JafPage.apply(id, v, h), [local(field.id), value, hint || {}]);
    },
    read(field) {
      return inFrame(field.frame, (id) => globalThis.JafPage.read(id), [local(field.id)]).catch(() => undefined);
    },
    async unlock() {
      for (const frameId of opts.frameIds || await jafFrameIds(tabId)) {
        try {
          await jafExecuteScript({ target: { tabId, frameIds: [frameId] }, files: JAF_ENGINE_FILES });
          await inFrame(frameId, () => globalThis.JafPage.unlockAgreements());
        } catch (_) {}
      }
    },
    peek(field) {
      return inFrame(field.frame, (id) => globalThis.JafPage.peekOptions(id), [local(field.id)]).catch(() => []);
    },
    async ai(system, user) {
      const r = await chrome.runtime.sendMessage({ type: 'JAF_AI', system, user });
      if (!r || r.error) throw new Error((r && r.error) || 'no reply from the AI');
      return r.text;
    },
    log(e) { if (opts.onStep) opts.onStep(e); },
    control: opts.control
  };
}

async function jafEngineFill(tabId, opts = {}) {
  const profile = await chrome.storage.local.get(JAF_FILL_PROFILE_KEYS);
  // The posting grabbed in Tailor (📋 Grab from Page): context for answers
  // such as why this role. The engine sends it as data, never instructions.
  const { savedTailorDesc, autoAgree } = await chrome.storage.local.get(['savedTailorDesc', 'autoAgree']);
  const host = jafEngineHost(tabId, opts);
  return JafCore.JafFill.run(host, profile, {
    resumeSlot: RESUME_SLOT,
    resumeFacts: profile.resumeFacts || '',
    answerBank: jafParseAnswerBank(profile.answerBank),
    jobDescription: savedTailorDesc || '',
    autoAgree: autoAgree === true            // the candidate's "Agree & sign for me" setting
  });
}

// One status line from a report.
function jafFillSummary(rep, extra = '') {
  const n = rep.filled.length;
  const needs = [...rep.failed, ...rep.needsYou].sort((a, b) => Number(b.required) - Number(a.required));
  const head = `${n} field${n !== 1 ? 's' : ''} filled${extra}.`;
  const ai = rep.aiError ? ` AI step failed (${rep.aiError}); only profile answers were filled.` : '';
  const agreed = rep.filled.filter(f => f.agreed);
  const signed = agreed.length ? ` Agreed and signed for you: ${agreed.slice(0, 4).map(f => f.label.slice(0, 40)).join(' · ')}${agreed.length > 4 ? ` (+${agreed.length - 4} more)` : ''}.` : '';
  const written = rep.filled.filter(f => f.written);
  const wrote = written.length ? ` Written for you, read before submitting: ${written.slice(0, 4).map(f => f.label.slice(0, 40)).join(' · ')}.` : '';
  if (!needs.length) return head + wrote + signed + ' Review before submitting.' + ai;
  const shown = needs.slice(0, 6).map(x => `${x.label.slice(0, 50)}${x.required ? ' *' : ''} (${x.reason})`).join(' · ');
  const more = needs.length > 6 ? ` (+${needs.length - 6} more)` : '';
  return `${head}${wrote}${signed} Still needs you: ${shown}${more}${ai}`;
}

// ── Every page, not just this one ────────────────────────────────────────────
// After a page is filled: decide whether to go on (a Next/Continue button,
// nothing left that only the candidate can answer) or stop and say why; then
// click Next and wait until the next page is there. Never clicks Submit.

// What the page offers next, across frames: buttons and stop signals.
async function jafScanTab(tabId) {
  const out = { buttons: [], signals: { captcha: false, password: false, signature: false, errors: [] }, url: '' };
  for (const frameId of await jafFrameIds(tabId)) {
    try {
      await jafExecuteScript({ target: { tabId, frameIds: [frameId] }, files: JAF_ENGINE_FILES });
      const [r] = await jafExecuteScript({ target: { tabId, frameIds: [frameId] }, func: () => globalThis.JafPage.scan() });
      const s = r && r.result;
      if (!s) continue;
      if (frameId === 0) out.url = s.url;
      out.buttons.push(...s.buttons.map(b => ({ ...b, frame: frameId })));
      for (const k of ['captcha', 'password', 'signature']) out.signals[k] = out.signals[k] || s.signals[k];
      out.signals.errors.push(...s.signals.errors);
    } catch (_) {}
  }
  return out;
}

// A fingerprint of the page: address and the set of fields on it.
async function jafPageSignature(tabId) {
  try {
    const [r] = await jafExecuteScript({ target: { tabId, frameIds: [0] },
      func: () => location.href + '|' + [...document.querySelectorAll('input,select,textarea')].filter(e => e.type !== 'hidden').map(e => e.name || e.id || e.type).join(',') });
    return r ? r.result : '';
  } catch (_) { return ''; }
}

// Go on, or stop with the reason. rep is the page's fill report.
async function jafNextStep(tabId, rep) {
  const scan = await jafScanTab(tabId);
  const { autoAgree } = await chrome.storage.local.get('autoAgree');
  const lastPage = !scan.buttons.some(b => b.kind === 'next') && scan.buttons.some(b => b.kind === 'submit');
  if (scan.signals.captcha) return { stop: lastPage ? 'Last page: solve the CAPTCHA, check everything, then press Submit yourself.' : 'This page has a CAPTCHA: solve it yourself, then press Fill again to continue.', final: lastPage };
  if (scan.signals.password || scan.buttons.some(b => b.kind === 'account')) return { stop: 'This is a sign-in or account page: sign in yourself, then press Fill again.' };
  if (scan.signals.signaturePad) return { stop: 'This page needs a signature drawn by hand: sign it, then press Fill again.' };
  if ((scan.signals.signature && autoAgree !== true) || rep.needsYou.some(n => /attestation|signature/.test(n.reason))) return { stop: 'This page asks for your signature or attestation: that one is yours (or turn on "Agree & sign for me"). Then press Fill again.' };
  if (rep.aiError) return { stop: 'The AI step failed on this page; press Fill again to retry it.' };
  const blockers = [...rep.failed.filter(f => f.required), ...rep.needsYou.filter(n => n.required || /low confidence/.test(n.reason))];
  if (blockers.length) return { stop: `${blockers.length} required field${blockers.length > 1 ? 's' : ''} on this page need${blockers.length > 1 ? '' : 's'} you. Fill ${blockers.length > 1 ? 'them' : 'it'}, then press Fill again to continue.` };
  const next = scan.buttons.find(b => b.kind === 'next' && !b.disabled);
  const submit = scan.buttons.find(b => b.kind === 'submit');
  if (!next) return { stop: submit ? 'This is the last page: check everything, then press Submit yourself.' : '', final: true };
  return { next };
}

// Click Next and wait (up to 20 s) for a different page that has settled.
async function jafGoNext(tabId, btn) {
  const before = await jafPageSignature(tabId);
  await new Promise(r => setTimeout(r, 300));
  try {
    await jafExecuteScript({ target: { tabId, frameIds: [btn.frame] }, files: JAF_ENGINE_FILES });
    await jafExecuteScript({ target: { tabId, frameIds: [btn.frame] }, func: (id) => globalThis.JafPage.clickButton(id), args: [btn.id] });
  } catch (_) {}
  const t0 = Date.now();
  let last = '', since = Date.now();
  while (Date.now() - t0 < 20000) {
    await new Promise(r => setTimeout(r, 400));
    let status = 'complete';
    try { status = (await chrome.tabs.get(tabId)).status; } catch (_) {}
    const sig = await jafPageSignature(tabId);
    if (!sig || status !== 'complete' || sig !== last) { last = sig; since = Date.now(); continue; }
    if (Date.now() - since >= 800) {
      if (sig !== before) return { ok: true };
      const scan = await jafScanTab(tabId);
      return { ok: false, message: scan.signals.errors.length
        ? 'The page reports: ' + scan.signals.errors.slice(0, 3).join(' · ')
        : `Clicked "${btn.text}" but the page did not move on. Check it, then press Fill again.` };
    }
  }
  return { ok: false, message: 'The next page did not finish loading. Check it, then press Fill again.' };
}

// Is there an empty file input on this page (any frame)? In an open
// application pop-up (LinkedIn Easy Apply), its "Upload resume" button counts:
// the input only exists once that is pressed.
async function jafPageWantsFile(tabId) {
  try {
    const res = await jafExecuteScript({ target: { tabId, allFrames: true },
      func: () => {
        const modal = [...document.querySelectorAll('dialog[open],[role=dialog][aria-modal="true"]')].filter(d => d.getClientRects().length).pop();
        if (modal) {
          if (modal.getAttribute('data-jaf-resume') === '1') return false;   // already uploaded into it
          return [...modal.querySelectorAll('input[type=file]')].some(i => !i.files || !i.files.length)
            || [...modal.querySelectorAll('button,label,[role=button]')].some(b => /^\s*upload (a |your )?(resume|cv)\s*$/i.test(b.innerText || ''));
        }
        return [...document.querySelectorAll('input[type=file]')].some(i => !i.files || !i.files.length);
      } });
    return res.some(r => r.result === true);
  } catch (_) { return false; }
}
