// bg-fill.js — form fill: the AI step for fields the profile rules could not place
//
// Part of the service worker: background.js loads it with importScripts.
//
// Since v1.59 the fill itself runs in the side panel with the shared engine
// (vendor/jaf-core, see panel-fill.js). The engine fills every field it can
// from the saved profile, then asks the AI only about the leftovers. It
// builds that prompt itself: short field keys, non-sensitive facts only (no
// SSN, date of birth, license number or EEO answers), page text inside an
// untrusted block, and answers checked against the field on the way back.
// This file only relays the prompt to the chosen provider, so the API keys
// stay in the worker and the resume (text or PDF) is attached the usual way.

// The engine puts RESUME_SLOT where the resume goes; callProvider fills it.
async function handleEngineAI(system, user) {
  if (typeof system !== 'string' || typeof user !== 'string') throw new Error('bad fill request');
  if (system.length > 120000 || user.length > 120000) throw new Error('fill request too large');
  const KEYS = ['apiKey', 'geminiKey', 'groqKey', 'cerebrasKey', 'openrouterKey', 'deepseekKey',
    'cerebrasModel', 'openrouterModel', 'deepseekModel', 'aiProvider', 'qualityProvider', 'fastProvider',
    'resume', 'resumeSource', 'baseResumeTex', 'pdfBase64'];
  const profile = await chrome.storage.local.get(KEYS);
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';
  const res = await callProvider(provider, profile, system, user, true, undefined, 'form-fill');
  return { text: (res && res.text) || '' };
}
