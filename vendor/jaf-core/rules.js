// rules.js — mapping layers 1 and 2: which profile fact answers a field.
//
// Layer 1, ATS adapters: fields the big applicant-tracking systems name the
//   same way on every company's form (Greenhouse id="first_name", Lever
//   name="urls[LinkedIn]", Workday data-automation-id=…). Exact, so first.
// Layer 2, label rules: the field's question text, matched against a table.
//   Rules are deliberately narrow; a question they do not clearly cover goes
//   to layer 3 (the AI, ai.js) or stays empty for the candidate.
//
// Also here: the questions no layer may answer on its own (consents,
// attestations and signatures, bot checks), and auxiliary inputs that are
// not questions at all (the country search box inside a phone widget).

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JafCore = Object.assign(root.JafCore || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // ── Layer 1 ──────────────────────────────────────────────────────────────
  // key: 'id:' element id, 'name:' name attribute, 'auto:' data-automation-id,
  // 'path:' Ashby data-field-path. A trailing * matches a prefix (repeating
  // education rows: school--0, school--1 …).
  const ADAPTERS = [
    { ats: 'greenhouse', test: /greenhouse\.io|grnh\.se|gh_jid=|boards\.greenhouse/i, map: {
      'id:first_name': 'firstName', 'id:last_name': 'lastName', 'id:preferred_name': 'preferredName', 'id:email': 'email',
      'id:phone': 'phone', 'id:country': 'country', 'id:candidate-location': 'location',
      'id:school--*': 'school', 'id:degree--*': 'degree', 'id:discipline--*': 'major',
      'id:gender': 'gender', 'id:hispanic_ethnicity': 'hispanicLatino', 'id:veteran_status': 'veteranStatus',
      'id:disability_status': 'disabilityStatus', 'id:race': 'race'
    } },
    { ats: 'lever', test: /lever\.co/i, map: {
      'name:name': 'fullName', 'name:email': 'email', 'name:phone': 'phone', 'name:org': 'currentCompany',
      'id:location-input': 'location', 'name:location': 'location',
      'name:urls[LinkedIn]': 'linkedin', 'name:urls[GitHub]': 'github', 'name:urls[Portfolio]': 'portfolio',
      'name:eeo[gender]': 'gender', 'name:eeo[race]': 'race', 'name:eeo[veteran]': 'veteranStatus', 'name:eeo[disability]': 'disabilityStatus'
    } },
    { ats: 'ashby', test: /ashbyhq\.com/i, map: {
      'path:_systemfield_name': 'fullName', 'path:_systemfield_email': 'email', 'path:_systemfield_phone': 'phone',
      'path:_systemfield_location': 'location', 'path:_systemfield_eeoc_gender': 'gender',
      'path:_systemfield_eeoc_race': 'race', 'path:_systemfield_eeoc_veteran_status': 'veteranStatus',
      'path:_systemfield_eeoc_disability_status': 'disabilityStatus',
      'id:_systemfield_name': 'fullName', 'id:_systemfield_email': 'email'
    } },
    { ats: 'workday', test: /myworkdayjobs\.com|workday\.com|wd\d+\./i, map: {
      'auto:legalNameSection_firstName': 'firstName', 'auto:legalNameSection_lastName': 'lastName',
      'auto:legalNameSection_middleName': 'middleName', 'auto:preferredNameSection_firstName': 'preferredName',
      'auto:addressSection_addressLine1': 'street', 'auto:addressSection_city': 'city',
      'auto:addressSection_postalCode': 'zip', 'auto:addressSection_countryRegion': 'state',
      'auto:addressSection_countyRegion': 'county', 'auto:countryDropdown': 'country',
      'auto:email': 'email', 'auto:phone-number': 'phone', 'auto:phoneNumber': 'phone',
      'auto:linkedinQuestion': 'linkedin'
    } },
    { ats: 'icims', test: /icims\.com/i, map: {
      'name:*PersonProfileFields.FirstName': 'firstName', 'name:*PersonProfileFields.LastName': 'lastName',
      'name:*PersonProfileFields.Email': 'email', 'name:*PersonProfileFields.Phone': 'phone',
      'name:*PersonProfileFields.AddressStreet1': 'street', 'name:*PersonProfileFields.AddressCity': 'city',
      'name:*PersonProfileFields.AddressZip': 'zip'
    } },
    { ats: 'smartrecruiters', test: /smartrecruiters\.com/i, map: {
      'id:first-name-input': 'firstName', 'id:last-name-input': 'lastName', 'id:email-input': 'email',
      'id:confirm-email-input': 'email', 'id:linkedin-input': 'linkedin', 'id:phone-number': 'phone',
      'id:location-input': 'location'
    } },
    { ats: 'paycom', test: /paycomonline\.net|paycom\.com/i, map: {
      'name:firstname': 'firstName', 'name:lastname': 'lastName', 'name:email': 'email',
      'name:phone': 'phone', 'name:zip': 'zip', 'name:city': 'city'
    } }
  ];

  const keyMatches = (pattern, actual) => {
    if (!actual) return false;
    if (pattern.startsWith('*')) return actual.endsWith(pattern.slice(1));
    if (pattern.endsWith('*')) return actual.startsWith(pattern.slice(0, -1));
    return actual === pattern;
  };

  function atsFor(url) {
    const a = ADAPTERS.find(x => x.test.test(String(url || '')));
    return a ? a.ats : null;
  }

  // Layer 1: the fact an ATS's own field name stands for, or null.
  function adapterFact(field, url) {
    const ad = ADAPTERS.find(x => x.test.test(String(url || '')));
    if (!ad) return null;
    const h = field.hint || {};
    for (const [k, fact] of Object.entries(ad.map)) {
      const [kind, pat] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
      const actual = kind === 'id' ? h.elId : kind === 'name' ? h.name : kind === 'auto' ? h.automationId : h.fieldPath;
      if (keyMatches(pat, actual)) return fact;
    }
    return null;
  }

  // ── Layer 2 ──────────────────────────────────────────────────────────────
  // Tested in order against the question text (lowercased). `not` excludes,
  // `kinds` limits to field kinds, `choice` marks yes/no facts.
  const TEXT = ['text', 'email', 'tel', 'url', 'number', 'combobox', 'textarea', 'select', 'date'];
  // "Will you require / need sponsorship" asks about the need; "authorized ... without the need for sponsorship" asks about authorization.
  const NEEDS_SPONSOR = /\b(require|need)s? (visa |employment |immigration )?sponsor|\bwill you\b[^?]*\bsponsor/;
  const RULES = [
    { re: /^(legal )?first name|^given name|^first$/, fact: 'firstName', kinds: TEXT },
    { re: /^(legal )?last name|^surname|^family name|^last$/, fact: 'lastName', kinds: TEXT },
    { re: /^middle name/, fact: 'middleName', kinds: TEXT },
    { re: /preferred (first )?name|name you'?d prefer|what would you like (us|to be) (to )?call(ed)?|nickname/, fact: 'preferredName', kinds: TEXT },
    { re: /^(your |full |legal |candidate )*name$|^(full |legal )name\b/, fact: 'fullName', kinds: TEXT },
    { re: /e-?mail/, not: /referr|manager|supervisor|reference/, fact: 'email', kinds: TEXT },
    { re: /\b(phone|mobile|cell)\b/, not: /type|extension|ext\.|country|referr|reference|manager/, fact: 'phone', kinds: TEXT },
    { re: /linkedin/, fact: 'linkedin', kinds: TEXT },
    { re: /github/, fact: 'github', kinds: TEXT },
    { re: /portfolio|personal (web)?site|^website$|^web ?site\b|^personal url/, fact: 'portfolio', kinds: TEXT },
    { re: /^(street )?address( line)? ?1?$|^street( address)?$|^address$/, fact: 'street', kinds: TEXT },
    { re: /^city$|^city ?\/ ?town|^town$/, fact: 'city', kinds: TEXT },
    { re: /^(state|province|state ?\/ ?province|region)$/, fact: 'state', kinds: TEXT },
    { re: /^(zip|postal)( ?\/ ?postal)?( code)?$|^zip ?code/, fact: 'zip', kinds: TEXT },
    { re: /^county$/, fact: 'county', kinds: TEXT },
    { re: /^country( of residence)?$|current country of residence|country (in which|where) you (are|live)|country you are located/, not: /phone|code|citizenship/, fact: 'country', kinds: TEXT },
    { re: /^(current )?location( \(city\))?$|^location$|^what is your (current )?location\??$|where (are you|do you) (currently )?(located|live|based)|plan on working from|^city,? state/, not: /willing|relocat|prefer/, fact: 'location', kinds: TEXT },
    { re: /(currently )?(located|based|living|reside|residing) in the (u\.?s\.?|united states)|do you (currently )?(live|reside) in the (u\.?s|united states)/, fact: 'inUS', choice: true },
    { re: /^(current |present |most recent )?(company|employer)( name)?$|^name of (your )?(current )?(company|employer)$|^who is your current employer/, fact: 'currentCompany', kinds: TEXT },
    { re: /^(school|university|college|institution)( name)?$|^school name|university (you|are you)|which university/, fact: 'school', kinds: TEXT },
    { re: /^degree( type| level)?$|highest (level of )?(education|degree)/, fact: 'degree', kinds: TEXT },
    { re: /^(major|discipline|field of study|area of study)$/, fact: 'major', kinds: TEXT },
    { re: /graduation (year|date)|year (of graduation|graduated)/, fact: 'gradYear', kinds: TEXT },
    { re: /^gpa\b|grade point/, fact: 'gpa', kinds: TEXT },
    { re: /(authori[sz]ed|eligible|permitted)\b[^?]{0,40}\bwork|legally (able )?to work|right to work/, not: NEEDS_SPONSOR, fact: 'authorizedUS', choice: true, usOnly: true },
    { re: /sponsor/, fact: 'needsSponsorship', choice: true, usOnly: true },
    { re: /\b(18|eighteen)\b.*(years|older|age)|of legal (working )?age|at least 18/, fact: 'over18', choice: true },
    { re: /are you an? (u\.?s\.?|united states) citizen|citizen of the (u\.?s|united states)/, fact: 'usCitizen', choice: true },
    { re: /reliable (means of )?transportation/, fact: 'hasTransportation', choice: true },
    { re: /(do you have|possess|hold) a (valid )?driver'?s licen[cs]e/, fact: 'hasDriversLicense', choice: true },
    { re: /driver'?s licen[cs]e (number|#|no\b)/, fact: 'driversLicenseNumber', kinds: TEXT },
    { re: /willing to (work )?overtime/, fact: 'willingOvertime', choice: true },
    { re: /willing to work (on )?weekends/, fact: 'willingWeekends', choice: true },
    { re: /willing to relocate/, not: /\bto (the )?[a-z ]+ (area|region)\b/, fact: 'willingRelocate', choice: true },
    { re: /willing to travel/, fact: 'willingTravel', choice: true },
    { re: /background check/, not: /felon|convicted/, fact: 'willingBackgroundCheck', choice: true },
    { re: /drug (test|screen)/, fact: 'willingDrugTest', choice: true },
    { re: /languages?( skills?)?\b/, not: /programming|coding/, fact: 'languages', kinds: ['multi', 'text', 'textarea'] },
    { re: /\bpronouns?\b/, fact: 'pronouns' },
    { re: /hispanic|latin[oa]/, fact: 'hispanicLatino' },
    { re: /\bgender\b|\bsex\b/, not: /identity|orientation/, fact: 'gender' },
    { re: /\brace\b|ethnicit/, fact: 'race' },
    { re: /veteran/, fact: 'veteranStatus' },
    { re: /disabilit/, fact: 'disabilityStatus' },
    { re: /social security|\bssn\b/, fact: 'ssn', kinds: ['text', 'tel', 'number'] },
    { re: /date of birth|birth ?date|\bdob\b/, fact: 'dateOfBirth', kinds: ['text', 'date'] },
    { re: /how did you (hear|find|learn)|referral source|where did you (hear|find)|source of (this )?application/, fact: 'referralSource' },
    { re: /desired (salary|pay|compensation)|salary (expectation|requirement)|expected (salary|compensation|pay)/, fact: 'salary', kinds: TEXT },
    { re: /available (start )?date|date (you are )?available|earliest start|when can you start/, fact: 'startDate', kinds: TEXT }
  ];

  // Countries other than the U.S. named in a work-authorization question make
  // the candidate's U.S. answers irrelevant (Palantir asks about Singapore).
  const OTHER_COUNTRY = /\b(singapore|canada|canadian|united kingdom|\buk\b|britain|british|australia|india|germany|france|ireland|japan|mexico|brazil|netherlands|israel|china|europe|eu\b|switzerland|sweden|denmark|spain|poland|korea|philippines|new zealand)\b/;

  // Workday's self-identify page asks under a paragraph, not a question: the
  // choices ("Yes, I have a disability …") are what name it.
  function isDisabilityGroup(field) {
    return (field.kind === 'multi' || field.kind === 'radio') && (field.options || []).some(o => /\bdisabilit/i.test(typeof o === 'string' ? o : o.label));
  }

  function ruleFact(field) {
    if (isDisabilityGroup(field)) return { fact: 'disabilityStatus', choice: false };
    const q = String(field.label || '').toLowerCase().trim();
    if (!q) return null;
    for (const r of RULES) {
      if (!r.re.test(q)) continue;
      if (r.not && r.not.test(q)) continue;
      if (r.kinds && !r.kinds.includes(field.kind)) continue;
      if (r.usOnly && OTHER_COUNTRY.test(q)) return { fact: null, rule: r.fact, reason: 'asks about another country' };
      return { fact: r.fact, choice: !!r.choice };
    }
    return null;
  }

  // ── Questions only the candidate answers ─────────────────────────────────
  const HOLD = [
    { re: /figure out the (correct )?secret|\bdecode\b|captcha|are you (a )?human|not a (ro)?bot|prove (that )?you('| a)re/, reason: 'a bot check: answer it yourself' },
    { re: /\bi (hereby )?(certify|attest|affirm|declare)|under penalty|true,? (and )?(complete|correct|accurate)|e-?signature|electronic(ally)? sign|\bsignature\b|sign here|type your (full )?(legal )?name (to|as)/, reason: 'an attestation or signature: yours to give' },
    { re: /\bconsent\b|\bi agree\b|agree to|acknowledg|terms (of|and)|privacy (policy|notice)|marketing|opt[- ]?in|subscribe|text messages?|\bsms\b|whatsapp|notetaker|future (job )?opportunit|other (job )?opportunit|(consider|keep) me (for|in mind for) (other|future)|talent (community|network|pool)|contact me about/, reason: 'a consent: yours to give' }
  ];
  // What kind of hold: 'bot' (never answered), 'attest' (certify / sign),
  // 'consent' (agree, acknowledge, terms, privacy), 'optin' (marketing,
  // texts, future opportunities: a preference, not an acknowledgement).
  // Being considered for other roles helps a job seeker; marketing does not.
  const CAREER_OPT_IN = /(consider|keep) me (for|in mind for) (other|future)|other (job )?opportunit|future (job )?(opportunit|opening|role)|talent (community|network|pool)/;
  const OPT_IN = /marketing|newsletter|promotional|opt[- ]?in|subscribe|text messages?|\bsms\b|whatsapp|contact me about/;
  function holdKind(field) {
    const q = String(field.label || '').toLowerCase();
    if (HOLD[0].re.test(q)) return 'bot';
    if (HOLD[1].re.test(q)) return 'attest';
    if (CAREER_OPT_IN.test(q) && !/marketing|newsletter|promotional|\bsms\b|text messages?|whatsapp/.test(q)) return 'career';
    if (HOLD[2].re.test(q)) return OPT_IN.test(q) ? 'optin' : 'consent';
    return null;
  }

  function holdReason(field, facts) {
    const q = String(field.label || '').toLowerCase();
    for (const h of HOLD) if (h.re.test(q)) {
      if (/\bsms\b|text messages?/.test(q) && facts && facts.smsConsent) return null;   // the candidate saved an answer
      return h.reason;
    }
    return null;
  }

  // Inputs that are part of a widget, not a question.
  function isAuxiliary(field) {
    const q = String(field.label || '').trim().toLowerCase();
    const h = field.hint || {};
    if (field.kind === 'search') return true;
    if (/^(search|filter|type to search|search\.{3})$/.test(q)) return true;
    if (/^employee id\b/.test(q)) return true;       // "if applicable": left blank
    if (/(^|[-_])iti[-_]|intl-tel|country-?code-?search/i.test(h.elId || '')) return true;
    return false;
  }

  return { JafRules: { ADAPTERS, RULES, atsFor, adapterFact, ruleFact, isDisabilityGroup, holdReason, holdKind, isAuxiliary } };
});
