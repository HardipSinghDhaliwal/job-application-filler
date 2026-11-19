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

async function jafFrameIds(tabId) {
  try {
    const frames = await chrome.webNavigation.getAllFrames({ tabId });
    if (frames && frames.length) return frames.filter(f => /^(https?:|about:|data:)/.test(f.url || '')).map(f => f.frameId);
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
  const { savedTailorDesc } = await chrome.storage.local.get('savedTailorDesc');
  const host = jafEngineHost(tabId, opts);
  return JafCore.JafFill.run(host, profile, {
    resumeSlot: RESUME_SLOT,
    resumeFacts: profile.resumeFacts || '',
    answerBank: jafParseAnswerBank(profile.answerBank),
    jobDescription: savedTailorDesc || ''
  });
}

// One status line from a report.
function jafFillSummary(rep, extra = '') {
  const n = rep.filled.length;
  const needs = [...rep.failed, ...rep.needsYou].sort((a, b) => Number(b.required) - Number(a.required));
  const head = `✅ ${n} field${n !== 1 ? 's' : ''} filled${extra}.`;
  const ai = rep.aiError ? ` ⚠️ AI step failed (${rep.aiError}); only profile answers were filled.` : '';
  const written = rep.filled.filter(f => f.written);
  const wrote = written.length ? ` ✍️ Written for you, read before submitting: ${written.slice(0, 4).map(f => f.label.slice(0, 40)).join(' · ')}.` : '';
  if (!needs.length) return head + wrote + ' Review before submitting.' + ai;
  const shown = needs.slice(0, 6).map(x => `${x.label.slice(0, 50)}${x.required ? ' *' : ''} (${x.reason})`).join(' · ');
  const more = needs.length > 6 ? ` (+${needs.length - 6} more)` : '';
  return `${head}${wrote} ⚠️ Still needs you: ${shown}${more}${ai}`;
}
