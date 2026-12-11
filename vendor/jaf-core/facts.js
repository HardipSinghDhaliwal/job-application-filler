// facts.js — the candidate's answers, read only from what they saved.
//
// buildFacts(profile) turns the extension's stored profile into named facts
// the mapping layers use. Nothing here has a default: a fact the profile does
// not state is absent, and the field it would answer stays empty and is
// listed for the candidate. The few derived facts (first name from the full
// name, "No" to sponsorship from "U.S. citizen") follow from the candidate's
// own words; each says what it was derived from.
//
// Sensitivity:
//   local      never leaves the device: filled on the page only (SSN)
//   sensitive  filled from the profile when a form asks; never sent to an AI
//   (default)  may be sent to the AI as context for leftover questions

(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JafCore = Object.assign(root.JafCore || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const M = (typeof module === 'object' && module.exports) ? require('./match') : root.JafCore;
  const { US_STATES } = M.JafMatch;

  const str = (v) => (v == null ? '' : String(v).trim());
  const fullUrl = (u) => { const s = str(u); if (!s) return ''; return /^https?:\/\//i.test(s) ? s : 'https://' + s.replace(/^\/+/, ''); };

  const LOCAL = new Set(['ssn']);
  const SENSITIVE = new Set(['ssn', 'dateOfBirth', 'driversLicenseNumber', 'driversLicenseExpiry', 'gender', 'ethnicity',
    'race', 'veteranStatus', 'disabilityStatus', 'pronouns', 'felonyRecord', 'felonyDetails', 'hispanicLatino']);

  // Countries other than the U.S. that a work-authorization note might name.
  const OTHER_COUNTRY = /\b(canad|mexic|india|china|uk\b|united kingdom|brit|german|france|french|irish|ireland|austral|japan|brazil|philippin|korea|singapore|europe|eu\b|israel|nigeria|pakistan)/;

  function workAuthFacts(profile, usBased) {
    const wa = str(profile.workAuth).toLowerCase();
    // "U.S. citizen", "US Citizen", "U.S.Citizen", "USCitizen" … and a plain
    // "Citizen" from someone whose profile is in the U.S., naming no other country.
    const citizen = /(u\.?\s?s\.?\s?a?\.?|united\s*states|american)\s*citizen|citizen\s*of\s*the\s*(u\.?s|united\s*states)/.test(wa)
      || (usBased && /\bcitizen(ship)?\b/.test(wa) && !/\bnon[- ]?citizen|not\s+a\s+citizen/.test(wa) && !OTHER_COUNTRY.test(wa));
    const resident = /green card|permanent resident|\blpr\b/.test(wa);
    const noSponsor = /(not|never|no|n't|without|won't)\b[^.]{0,40}sponsor/.test(wa);
    const wantsSponsor = !noSponsor && /\b(require|need)s?\b[^.]{0,30}sponsor|\bh-?1b\b|\bopt\b|\bcpt\b|\bvisa\b/.test(wa);
    const authorized = citizen || resident || (/authori[sz]ed to work/.test(wa) && !/not authori[sz]ed/.test(wa));
    return {
      authorizedUS: str(profile.authorizedUS) || (authorized ? 'Yes' : ''),
      needsSponsorship: str(profile.needsSponsorship) || (citizen || resident || noSponsor ? 'No' : wantsSponsor ? 'Yes' : ''),
      usCitizen: str(profile.usCitizen) || (citizen ? 'Yes' : resident ? 'No' : '')
    };
  }

  function buildFacts(profile = {}) {
    const p = profile;
    const full = str(p.fullName) || [str(p.legalFirstName), str(p.legalLastName)].filter(Boolean).join(' ');
    const parts = full.split(/\s+/).filter(Boolean);
    const first = str(p.legalFirstName) || (parts.length > 1 ? parts[0] : '');
    const last = str(p.legalLastName) || (parts.length > 1 ? parts[parts.length - 1] : '');
    const state = str(p.state);
    const stateFull = US_STATES[state.toUpperCase()] || state;
    const usState = Boolean(US_STATES[state.toUpperCase()]) || Object.values(US_STATES).includes(state);
    const city = str(p.city);
    const portfolio = fullUrl(p.portfolio);
    const github = fullUrl(p.github) || (/github\.com/i.test(portfolio) ? portfolio : '');
    const langs = str(p.languages).split(/[,;/]|\band\b/).map(s => s.trim()).filter(Boolean);

    const f = {
      fullName: full, firstName: first, lastName: last, middleName: str(p.middleName), suffix: str(p.suffix),
      legalName: [str(p.legalFirstName), str(p.middleName), str(p.legalLastName)].filter(Boolean).join(' ') || full,
      preferredName: str(p.preferredName) || first,
      email: str(p.email), phone: str(p.phone), secondaryPhone: str(p.secondaryPhone),
      street: str(p.streetAddress), city, state, stateFull, zip: str(p.zipCode), county: str(p.county),
      country: str(p.country) || (usState ? 'United States' : ''),
      inUS: usState || /^(united states|usa|us|u\.s\.)$/i.test(str(p.country)) ? 'Yes' : (str(p.country) ? 'No' : ''),
      location: str(p.location).replace(/\s+,/g, ',').replace(/\s{2,}/g, ' ') || (city && state ? `${city}, ${state}` : city),
      linkedin: fullUrl(p.linkedin), portfolio, github, website: portfolio,
      currentCompany: str(p.currentCompany), currentTitle: str(p.currentTitle),
      desiredTitle: str(p.jobTitle), yearsExp: str(p.yearsExp), salary: str(p.salary),
      startDate: str(p.availableStartDate), referralSource: str(p.referralSource), referralName: str(p.referralName),
      school: str(p.institutionName), schoolCity: str(p.institutionCity), schoolState: str(p.institutionState),
      degree: str(p.degree), major: str(p.major), minor: str(p.minor), gradYear: str(p.graduationYear), gpa: str(p.gpa),
      graduated: str(p.graduated),
      workAuth: str(p.workAuth), ...workAuthFacts(p, usState || /^(united states|usa|us|u\.s\.)$/i.test(str(p.country))),
      over18: str(p.isOver18), hasTransportation: str(p.hasTransportation), hasDriversLicense: str(p.hasDriversLicense),
      willingOvertime: str(p.willingOvertime), willingWeekends: str(p.willingWeekends), willingRelocate: str(p.willingRelocate),
      willingTravel: str(p.willingTravel), canLift: str(p.canLift), willingBackgroundCheck: str(p.willingBackgroundCheck),
      willingDrugTest: str(p.willingDrugTest), schedulePreference: str(p.schedulePreference), smsConsent: str(p.smsConsent),
      languages: langs.length ? langs : '',
      gender: str(p.gender), ethnicity: str(p.ethnicity), race: str(p.race), veteranStatus: str(p.veteranStatus),
      disabilityStatus: str(p.disabilityStatus), pronouns: str(p.pronouns), hispanicLatino: str(p.hispanicLatino),
      felonyRecord: str(p.felonyRecord), felonyDetails: str(p.felonyDetails),
      dateOfBirth: str(p.dateOfBirth), driversLicenseNumber: str(p.driversLicenseNumber),
      driversLicenseExpiry: str(p.driversLicenseExpiry), ssn: str(p.ssn)
    };
    for (const k of Object.keys(f)) if (f[k] === '' || f[k] == null) delete f[k];
    return f;
  }

  const isLocal = (k) => LOCAL.has(k);
  const isSensitive = (k) => SENSITIVE.has(k);

  // What the AI may see: every non-sensitive fact.
  function factsForAI(facts) {
    const out = {};
    for (const [k, v] of Object.entries(facts)) if (!SENSITIVE.has(k)) out[k] = v;
    return out;
  }

  return { JafFacts: { buildFacts, factsForAI, isLocal, isSensitive, fullUrl } };
});
