// profile-builder.js — the candidate profile as prompt text, per task.
//
// Loadable from both worlds, like resume-check.js:
//   service worker  →  importScripts('profile-builder.js')
//   extension pages →  <script src="profile-builder.js"></script>
//   node tests      →  require('./profile-builder.js')
//
// profileText(profile, purpose, fields) — purpose is one of
//   'fill' | 'coverLetter' | 'soq' | 'score' | 'tailor' | 'email'.
// Only 'fill' may include ENCRYPT-tier answers (date of birth, licence,
// EEO, felony, WOTC), and only those a question on the form being filled
// asks for (matched on the scraped labels, names, options). Every other
// purpose gets identity, contact, address, work, education, eligibility
// and the resume — no sensitive lines at all.
//
// SSN is never sent to any AI provider. isSsnField() / ssnLocalFills() let
// the side panel fill SSN fields itself from the profile, or leave them for
// the candidate.

// ── Normalize a link/handle into a complete https:// URL (ATS validators
// reject bare domains like "LinkedIn.com/in/..."). LinkedIn gets www.; GitHub
// and generic domains just get https://. ──
function fullUrl(v) {
  if (!v) return '';
  let s = String(v).trim().replace(/^\/+/, '');
  if (/^https?:\/\//i.test(s)) return s.replace(/^https?:\/\/(www\.)?linkedin\.com/i, 'https://www.linkedin.com');
  s = s.replace(/^www\./i, '');
  if (/^linkedin\.com/i.test(s)) return 'https://www.' + s;
  if (/^github\.com/i.test(s))   return 'https://' + s;
  if (/\.[a-z]{2,}(\/|$)/i.test(s)) return 'https://' + s;
  return v;
}

// ── Resume source: the Settings/popup switch (LaTeX source | Uploaded PDF) ──
// One rule for every AI feature and every upload. profileText() leaves
// RESUME_SLOT where the resume goes; callProvider() fills it per the switch
// and the provider: in PDF mode Claude and Gemini read the PDF itself, every
// other provider gets the PDF's text; in LaTeX mode everyone gets the .tex's
// text (about 1.7k tokens vs 5-9k for a 3-page PDF on Claude).
// Mode 'text' is internal: the caller already put the exact resume text in
// profile.resume (a tailored draft being scored, the batch scan's text).
const RESUME_SLOT = '\u0000JAF_RESUME_TEXT\u0000';

// What each sensitive answer is called on real forms. Matched against a
// field's label, name, accessibility label, placeholder, options and (for
// radio groups) the question block.
const SENSITIVE_FIELD_PATTERNS = {
  dateOfBirth:          /date of birth|birth ?date|\bdob\b|\bbirthday\b/,
  driversLicenseNumber: /licen[cs]e (?:number|no\b|#)|driver'?s? licen|\bdl ?(?:number|no\b|#)/,
  driversLicenseExpiry: /licen[cs]e.{0,20}expir|expir.{0,20}licen[cs]e|driver'?s? licen/,
  gender:               /\bgender\b|\bsex\b/,
  ethnicity:            /ethnic|hispanic|latin[oax]/,
  race:                 /\brace\b|racial/,
  veteranStatus:        /veteran|military|armed forces/,
  disabilityStatus:     /disab/,
  felonyRecord:         /felon|convict|criminal|offen[cs]e/,
  felonyDetails:        /felon|convict|criminal|offen[cs]e/,
  snapBenefits:         /\bsnap\b|food stamp|supplemental nutrition/,
  tanfBenefits:         /\btanf\b|temporary assistance for needy/,
  ssiBenefits:          /\bssi\b|supplemental security income/,
  unemployed27weeks:    /unemploy/,
  vocationalRehab:      /vocational|rehabilitation/
};
const VOLUNTARY_KEYS = ['veteranStatus', 'disabilityStatus', 'snapBenefits', 'tanfBenefits', 'ssiBenefits', 'unemployed27weeks', 'vocationalRehab'];

function fieldText(f) {
  if (!f || typeof f !== 'object') return '';
  const opts = Array.isArray(f.options) ? f.options.map(o => (typeof o === 'string' ? o : (o && (o.text || o.label || o.value)) || '')) : [];
  const ctx = String(f.htmlContext || '').replace(/<[^>]*>/g, ' ');
  return [f.label, f.name, f.axLabel, f.placeholder, ...opts, ctx].filter(Boolean).join(' ').toLowerCase();
}

// The sensitive profile keys a set of scraped form fields asks for.
function sensitiveFieldsAsked(fields) {
  const asked = new Set();
  for (const f of Array.isArray(fields) ? fields : []) {
    if (f && (f.filled || String(f.idx || '').startsWith('ctx:'))) continue;   // already answered on the page
    const text = fieldText(f);
    if (!text) continue;
    for (const [key, re] of Object.entries(SENSITIVE_FIELD_PATTERNS)) if (re.test(text)) asked.add(key);
  }
  return asked;
}

// ── SSN: filled locally, never by an AI ─────────────────────────────────────
const SSN_FIELD_RE = /\bssn\b|social security|social insurance number/;
function isSsnField(f) {
  const own = [f && f.label, f && f.name, f && f.axLabel, f && f.placeholder].filter(Boolean).join(' ').toLowerCase();
  return SSN_FIELD_RE.test(own);
}

// { idx: value } for the SSN fields that can be filled from the saved SSN:
// one field takes the full number (digits only when the field holds exactly
// 9 characters or its placeholder has no dashes, else NNN-NN-NNNN); three
// fields sized 3/2/4 take the parts. Anything else is left for the candidate.
function ssnLocalFills(ssnFields, ssn) {
  const digits = String(ssn || '').replace(/\D/g, '');
  const out = {};
  if (digits.length !== 9 || !Array.isArray(ssnFields) || !ssnFields.length) return out;
  const sized = ssnFields.map(f => Number(f.maxChars) || 0);
  if (ssnFields.length === 3 && sized.join() === '3,2,4') {
    [digits.slice(0, 3), digits.slice(3, 5), digits.slice(5)].forEach((v, i) => { out[String(ssnFields[i].idx)] = v; });
    return out;
  }
  if (ssnFields.length === 1) {
    const f = ssnFields[0];
    const plain = Number(f.maxChars) === 9 || /^\d{9}$/.test(String(f.placeholder || '').trim()) || /^x{9}$/i.test(String(f.placeholder || '').trim());
    out[String(f.idx)] = plain ? digits : `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
  }
  return out;
}

// ── Profile summary (text) ────────────────────────────────────────────────────
function profileText(profile, purpose, fields = []) {
  // Sensitive lines this prompt may carry. Only a fill, and only for the
  // questions this form actually asks. SSN is never in the set.
  const allow = purpose === 'fill' ? sensitiveFieldsAsked(fields) : new Set();
  const has = (k) => allow.has(k);
  const ln = (k, text) => (has(k) ? text + '\n' : '');

  const city    = profile.city    || '';
  const state   = profile.state   || '';
  const zip     = profile.zipCode || '';
  const country = profile.country || '';
  const street  = profile.streetAddress || '';
  const locationShort = profile.location || [city, state].filter(Boolean).join(', ');

  // Legal name components
  const legalFirst = profile.legalFirstName || profile.fullName?.split(' ')[0] || '';
  const legalLast  = profile.legalLastName  || profile.fullName?.split(' ').slice(-1)[0] || '';
  const legalMiddle = profile.middleName || '';
  const suffix = profile.suffix || '';

  return `CANDIDATE PROFILE:

=== IDENTITY ===
- Full Name: ${profile.fullName || ''}
- Legal First Name: ${legalFirst}
- Legal Middle Name: ${legalMiddle || 'Not stated'}
- Legal Last Name: ${legalLast}
- Suffix: ${suffix || 'Not stated'}
${ln('dateOfBirth', `- Date of Birth: ${profile.dateOfBirth || ''}`)}${ln('gender', `- Gender: ${profile.gender || 'Not stated'}`)}${ln('ethnicity', `- Ethnicity: ${profile.ethnicity || ''}`)}${ln('race', `- Race: ${profile.race || 'Not stated'}`)}
=== CONTACT ===
- Email: ${profile.email || ''}
- Primary Phone: ${profile.phone || ''}
- Secondary Phone: ${profile.secondaryPhone || ''} (${profile.secondaryPhoneType || ''})
- LinkedIn: ${fullUrl(profile.linkedin)}
- Portfolio: ${fullUrl(profile.portfolio)}
- SMS Consent: ${profile.smsConsent || 'Not stated'}

=== ADDRESS ===
- Street Address: ${street}
- Apt/Suite: ${street.includes(',') ? street.split(',').slice(1).join(',').trim() : ''}
- City: ${city}
- State/Province: ${state}
- Zip/Postal Code: ${zip}
- County: ${profile.county || ''}
- Country: ${country}
- Location (short): ${locationShort}

${has('driversLicenseNumber') || has('driversLicenseExpiry') ? `=== IDENTIFICATION ===
${ln('driversLicenseNumber', `- Driver's License Number: ${profile.driversLicenseNumber || ''}`)}${ln('driversLicenseExpiry', `- Driver's License Expiry: ${profile.driversLicenseExpiry || ''}`)}
` : ''}=== WORK / JOB INFO ===
- Desired Job Title: ${profile.jobTitle || ''}
- Years of Experience: ${profile.yearsExp || ''}
- Desired Salary: ${profile.salary || ''}
- Work Authorization: ${profile.workAuth || ''}
- Certifications & Licenses: ${profile.certNames || 'Not stated'}
- Date Available to Start: ${profile.availableStartDate || 'Not stated'}
- Referral Source: ${profile.referralSource || ''}
- Referral Name: ${profile.referralName || ''}

=== EDUCATION ===
- Institution Type: ${profile.institutionType || ''}
- Institution Name: ${profile.institutionName || ''}
- Institution City: ${profile.institutionCity || ''}
- Institution State: ${profile.institutionState || ''}
- Degree: ${profile.degree || ''}
- Major: ${profile.major || ''}
- Minor: ${profile.minor || ''}
- Graduation Year: ${profile.graduationYear || ''}
- GPA: ${profile.gpa || ''}
- Graduated: ${profile.graduated || 'Not stated'}

=== ELIGIBILITY & WORK PREFERENCES ===
Use these EXACT answers for yes/no eligibility questions — do not guess.
- Are you 18 or older? ${profile.isOver18 || 'Not stated'}
- Reliable transportation? ${profile.hasTransportation || 'Not stated'}
- Valid driver's license? ${profile.hasDriversLicense || 'Not stated'}
- Willing to work overtime? ${profile.willingOvertime || 'Not stated'}
- Willing to work weekends? ${profile.willingWeekends || 'Not stated'}
- Willing to relocate? ${profile.willingRelocate || 'Not stated'}
- Willing to travel? ${profile.willingTravel || 'Not stated'}
- Can lift 50+ lbs? ${profile.canLift || 'Not stated'}
- Willing to submit to background check? ${profile.willingBackgroundCheck || 'Not stated'}
- Willing to submit to drug test? ${profile.willingDrugTest || 'Not stated'}
- Schedule preference: ${profile.schedulePreference || 'Not stated'}
${ln('felonyRecord', `- Felony conviction in past 7 years? ${profile.felonyRecord || 'Not stated'}`)}${ln('felonyDetails', `- Felony details (if any): ${profile.felonyDetails || 'Not stated'}`)}- Languages spoken: ${profile.languages || 'Not stated'}

${VOLUNTARY_KEYS.some(has) ? `=== VOLUNTARY / EEO / TAX CREDIT ===
${ln('veteranStatus', `- Veteran Status: ${profile.veteranStatus || 'Not stated'}`)}${ln('disabilityStatus', `- Disability Status: ${profile.disabilityStatus || 'Not stated'}`)}${ln('snapBenefits', `- Received SNAP benefits? ${profile.snapBenefits || 'Not stated'}`)}${ln('tanfBenefits', `- Received TANF payments? ${profile.tanfBenefits || 'Not stated'}`)}${ln('ssiBenefits', `- Received SSI benefits? ${profile.ssiBenefits || 'Not stated'}`)}${ln('unemployed27weeks', `- Unemployed 27+ consecutive weeks? ${profile.unemployed27weeks || 'Not stated'}`)}${ln('vocationalRehab', `- Referred by Vocational Rehabilitation? ${profile.vocationalRehab || 'Not stated'}`)}` : ''}${RESUME_SLOT}
${profile.instructions ? `\n=== SPECIAL INSTRUCTIONS ===\n${profile.instructions}` : ''}
${profile.references?.length ? `\n=== REFERENCES ===\n${profile.references.filter(r => r.name).map((r, i) =>
  `Reference ${i+1}: ${r.name} | ${r.title} at ${r.company} | Phone: ${r.phone} | Email: ${r.email} | Relationship: ${r.relationship}`
).join('\n')}` : ''}`;
}

const JafProfile = { profileText, sensitiveFieldsAsked, isSsnField, ssnLocalFills, fullUrl, RESUME_SLOT, SENSITIVE_FIELD_PATTERNS };
if (typeof module !== 'undefined' && module.exports) module.exports = JafProfile;
