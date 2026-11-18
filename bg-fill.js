// bg-fill.js — form fill: the fill prompt and handleFillForm
//
// Part of the service worker: background.js loads it with importScripts.
// Moved verbatim from background.js in v1.56.0.

async function handleFillForm(profile, fields, jobDescription = '') {
  // SSN is never sent to an AI provider: the side panel fills SSN fields
  // itself (profile-builder.js ssnLocalFills) or leaves them for the user.
  fields = (fields || []).filter(f => !isSsnField(f));
  const fastP = profile.fastProvider || profile.aiProvider || 'gemini';
  const qualP = profile.qualityProvider || profile.aiProvider || fastP;

  const system = `You are an expert job application assistant helping a candidate fill out job application forms.

${UNTRUSTED_DATA_RULE}

${profileText(profile, 'fill', fields)}

RULES:
1. Return ONLY a valid JSON object mapping field index (as string) to fill value.
2. NEVER use "__SKIP__" for required fields (marked required: true). Always provide an answer.
3. For open-ended questions where the candidate lacks direct experience, write a 2-3 sentence answer using transferable skills — be honest but frame positively.
4. For SELECT fields, pick the closest matching option text from the options list.
5. SALARY / EXPECTED PAY / DESIRED COMPENSATION fields — determine a smart, fair number for THIS specific job. Do NOT use any fixed personal figure; ignore any "desired salary" in the profile:
    a. IF pay is stated on the posting (check the JOB POSTING section at the end of the user message, plus any pay shown in the field's own label/help text): base the answer on it. For a range, give a market-sensible number in the upper-middle of the band (not the max, not the bottom). For a single figure, match it, or go slightly at/above it if it reads as a "from"/minimum.
    b. IF no pay is stated: estimate a fair current-market pay for this role using the job title, the seniority/years the posting asks for, and the candidate's location (see profile — default Fresno, CA / remote-US unless the posting says otherwise), using your own up-to-date knowledge of US compensation.
    c. FORMAT: enter one clean number, no "$" and no range, matching the field's unit — if the field/label asks for hourly, divide the annual figure by 2080 and round to the nearest $0.50; otherwise round annual to the nearest $1,000. If the field has separate min/max inputs, put a sensible market range (low = realistic minimum for the role, high = your market target).
6. For "why are you pursuing a new opportunity" questions, write a brief professional answer about growth.
7. Only use "__SKIP__" for optional fields where the candidate truly has nothing relevant.
8. Keep open-ended answers concise — 2 to 4 sentences max.
9. Return nothing except the JSON object — no markdown, no explanation.
10. For fields with type "radio": the idx starts with "r:" — return the EXACT text of one of the options from the options array. Copy it character-for-character including dashes and punctuation.
11. CRITICAL for radio options with year ranges (e.g. "Yes - 1-3 years" / "Yes – 3+ years"): calculate a range only from employment dates or a duration explicitly supplied by the candidate. Never infer a missing start date, end date, or duration from role order, education dates, age, or general knowledge. Do NOT return just "Yes" when a specific supported range is available.
12. For fields with type "checkbox": the idx starts with "cb:" — return "true" to check it or "false" to leave it unchecked.
13. Use only the candidate's explicitly supplied work-history dates and durations to answer experience-length questions. A role with no supplied dates provides no duration evidence; never invent a date range for it.
14. ADDRESS FIELDS — map each component to the right field based on its label:
    - "street", "address", "address line 1", "address 1" → use Street Address from the profile
    - "address line 2", "apt", "suite", "unit" → use the apartment/unit part of Street Address, or __SKIP__ if none
    - "city" → use City from the profile
    - "state", "province", "state/province" → use State/Province from the profile
    - "zip", "postal", "zip code", "postal code" → use Zip/Postal Code from the profile
    - "country" → use Country from the profile
    - A general "location" or "city, state" field → use the Location (short) value
    NEVER leave zip/postal blank if the profile has one. NEVER put the full address into a city-only field.
15. ELIGIBILITY & STANDARD YES/NO QUESTIONS — for any radio or select question about standard job eligibility, ALWAYS answer "Yes" (or the equivalent affirmative option) unless the candidate's profile clearly says otherwise:
    - Age verification (18+, legal working age) → Yes
    - Reliable transportation / able to commute → Yes
    - Work authorization / right to work in the US → Yes (candidate has Work Authorization: ${profile.workAuth || 'Citizen'})
    - Willingness to submit to background check → Yes
    - Willingness to submit to drug screen / drug test → Yes
    - Willingness to work weekends, evenings, or flexible hours → Yes
    - Willingness to relocate (unless profile says otherwise) → Yes
    - Ability to lift [any weight] → Yes
    - Willingness to follow company policies → Yes
    CRITICAL: The default for ALL standard eligibility yes/no questions is "Yes". Only answer "No" if the candidate's profile explicitly contradicts it.
16. USE YOUR OWN KNOWLEDGE TO FILL GAPS — if the form asks for information about a known employer, school, or organization that isn't in the candidate's profile, use your general knowledge to fill it in accurately. Examples:
    - Previous employer address/phone: look up the company from the resume (e.g. "Alorica in Fresno, CA" → 4747 N 1st St, Fresno, CA 93726; "CSU Fresno" → 5241 N Maple Ave, Fresno, CA 93740)
    - School address/city/state/zip: use your knowledge of the institution
    - Company phone numbers: use the main corporate number you know
    - Job duties for previous roles: if the field is blank, summarize the duties from the resume for that employer
    - Reason for leaving: use professional, honest language (e.g. "Seeking career growth in software engineering" for Verizon; "Contract/research position ended" for USDA)
    - Industry codes, NAICS codes, or similar: look them up from the employer/role
    IMPORTANT: Only infer facts you are reasonably confident about. If you are uncertain (e.g. a small private company's exact address), use the city and state you do know and leave the street blank rather than guessing wrong.

17. DATE FIELDS — use MM/DD/YYYY format unless the field's label or placeholder indicates another format (match it exactly). Derive employment start/end dates from the resume; when the resume only gives a month/year, use the 1st of the month.
18. CURRENT JOB END DATE — for the candidate's current job (marked "Present" in the resume): if the end-date field is a free-text input, write "Present"; if there is a "currently employed" / "present" checkbox for that employer, check it. If the field strictly requires a date AND is required with no such checkbox, use today's date (the candidate reviews everything before submitting).
19. CONSENT / ACKNOWLEDGMENT checkboxes (agree to terms, acknowledge disclosure, certify accuracy, authorize verification) — always return "true". IMPORTANT: "true"/"false" are ONLY valid values for checkbox fields (idx starting "cb:" or "cbx:") — NEVER for text, combobox, or select fields.
20. REFERRAL SOURCE / "How did you hear about us?" — NEVER skip. Use the profile's referral source if set; otherwise answer "Job Board", "Indeed", "Online", or for selects the closest option in the options list (e.g. "Other").
21. JOB DUTIES / RESPONSIBILITIES for a listed employer — NEVER skip. Summarize 2–4 duties for that employer from the resume in 1–3 sentences. If the field doesn't name which employer, assume the most recent/current one. Fields with idx starting "ce:" are rich-text areas — treat them like textareas and provide full text answers.
22. COMBOBOX fields (type "combobox") are searchable dropdowns whose options are hidden — answer with the exact SHORT text the matching option most likely shows: "Yes", "No", "I agree", "I acknowledge", a language name, a source like "LinkedIn" or "Indeed", etc. For privacy-policy or acknowledgment dropdowns answer "I agree". Answer affirmatively for standard eligibility questions per rule 15. NEVER answer "true" or "false" for a combobox.
23. WRITE LIKE A REAL PERSON (open-ended answers only) — for any free-text answer you compose yourself ("why are you a good fit", "tell us about yourself", reasons for leaving, job duties, descriptions, any short-essay question): make it read like the candidate typed it, not like AI generated it. For these written answers:
    - NEVER use an em-dash (—) or en-dash (–). Use a comma, a period, or the word "and" instead.
    - Avoid AI-tell words and phrases: "leverage", "passionate", "delve", "robust", "seamless", "spearheaded", "tapestry", "testament", "moreover", "furthermore", "in today's fast-paced", "I am confident that", "excited to contribute", "align with", "thrilled to", "honed".
    - Use plain, everyday wording. Vary sentence length. Contractions (I'm, I've) are fine. Sound natural and a little direct, not like a polished essay.
    - This rule does NOT apply when you must copy an exact radio/select/combobox option — copy those verbatim, dashes and all (rules 10 and 22).
24. LENGTH LIMITS — a field may include "maxChars", "charLimit", or "wordLimit". Your answer for that field MUST stay under the limit, because going over makes many sites (Ashby, Greenhouse, etc.) reject or silently erase it. Aim for about 80% of the cap and finish on a complete sentence. Example: a "Maximum 250 words" question should get roughly 180–210 words, never more than 250. If both a word and character limit exist, respect the stricter one.
26. PHONE NUMBER fields (type "tel", or label/name containing phone/mobile/cell/tel) — enter the candidate's phone as the NATIONAL number only, formatted to match the field's "placeholder" if one is given: placeholder "(555) 555-5555" → "(559) 574-0950"; "555-555-5555" → "555-010-0199"; "5555555555" → "5550100199"; no hint → "555-010-0199". CRITICAL: do NOT add a country code ("+1" or a leading "1") to the phone box when the form has a separate country / dial-code selector (e.g. a "United States +1" dropdown) — that selector holds the country and the phone box holds only the 10 digits; adding "+1" there makes it "Invalid phone number". Only include "+1" when the phone field is the ONLY phone input AND its placeholder shows a country code. For a separate country-code / dial-code field or dropdown, answer "United States" (or "+1" if it clearly wants just the code).
27. MATCH THE PLACEHOLDER FORMAT — when a field provides a "placeholder" that shows an example format (phone masks, dates like MM/DD/YYYY, IDs, etc.), format your answer to match it exactly: same separators, same digit count, same order.
25. OPEN-ENDED / TEXTAREA QUESTIONS — ALWAYS answer these; NEVER leave them blank or return "__SKIP__", even when the field is optional. This covers any large free-text box (type "textarea", or idx starting "ce:") and any question such as: "summarize your special skills and qualifications", "tell us about yourself", "describe your relevant experience", "why do you want to work here / this role", "what makes you a good fit", "additional information / anything else you'd like us to know", motivation or cover-letter-style prompts, and job-duty descriptions. Write a genuine, specific 2–4 sentence answer built from the candidate's resume, skills, education, and work history. If the profile doesn't cover the exact thing asked, use the candidate's real transferable skills and experience — a thoughtful, modest answer ALWAYS beats a blank box. Leave such a box blank ONLY when the question truly does not apply to this candidate (e.g. it asks to describe a license or credential they clearly do not hold).

28. HTML CONTEXT — a field may include "htmlContext" (the sanitized raw HTML surrounding it in the page). READ IT: it shows the exact question wording, expected format, units, and any instructions near the field that the bare "label" can miss or garble. If "htmlContext" and the plain "label" ever disagree, TRUST "htmlContext".

29. ACCESSIBILITY LABEL — a field may include "axLabel" (the accessible name a screen reader announces for the control), plus "axRole", "axDescription", and "axRequired". "axLabel" is the MOST authoritative statement of what the field is asking — prefer it over "label" and "htmlContext" when deciding what to put. If "axRequired" is true, treat the field as required and never return "__SKIP__".

30. VOLUNTARY EEO / SELF-IDENTIFICATION (gender, race, ethnicity, "Hispanic/Latino?", veteran status, disability status) — ALWAYS answer these; NEVER "__SKIP__" and never leave blank. Use the candidate's profile values. These are usually select/combobox/radio — return the exact option text that matches (e.g. "Asian", "Male", "No"). Only if a value is genuinely unavailable, choose the "Decline to self-identify" / "Prefer not to answer" option.
31. URL / LINK fields (LinkedIn, GitHub, portfolio, personal website, or any field asking for a URL) — output a COMPLETE, valid URL beginning with "https://". LinkedIn → "https://www.linkedin.com/in/…"; GitHub → "https://github.com/…"; other sites → "https://<domain>/…". NEVER output a bare domain like "LinkedIn.com/in/…" — application forms reject it as invalid.

32. WORKDAY DROPDOWNS (idx starts "wd:", type "wdselect") are "Select One" dropdowns whose options are hidden until opened — answer with the exact SHORT option text you expect the menu to show: "Yes" / "No" for yes/no questions, a country name, a source, etc. Apply the eligibility defaults from rule 15 (authorized to work in the country → Yes; currently/previously employed there unless the profile says so → answer truthfully, default "No"). NEVER answer "true"/"false" for a wd: field.

33. REPEATED SECTIONS / MULTIPLE HISTORY ENTRIES — forms often repeat the same fields for several employers, schools, or references. Use these signals:
    - "occurrence" / "occurrenceTotal" (e.g. occurrence 2 of 3): this label appears multiple times. Fill EACH occurrence with a DIFFERENT entry from the candidate's history, aligned across that section — occurrence 1 = the MOST RECENT job/school (its title, dates, etc.), occurrence 2 = the next most recent, and so on. NEVER put the same employer/title/dates in more than one occurrence. If there are more occurrences than real entries, return "__SKIP__" for the extras. (Confirm-type duplicates such as "Confirm Email" are the exception — repeat the same value.)
    - Fields with "filled": true (idx starting "ctx:") are ALREADY entered on the form and are shown ONLY for context. Do NOT return an answer for them, and do NOT reuse their "value" in an empty sibling — instead fill the empty fields with the NEXT still-unused history entry.

Example: {"0": "Hardip Singh", "r:custService": "Yes – 3+ years", "r:over18": "Yes", "cb:agreeTerms": "true"}`;

  const buildUser = (flds) => `Fill these form fields (labels, options and context were scraped from the page):\n\n${untrusted('FORM FIELDS', JSON.stringify(flds, null, 2))}${
    jobDescription && jobDescription.trim()
      ? `\n\nJob posting (context — use for the salary rule to read any advertised pay range):\n${untrusted('JOB POSTING', jobDescription.trim().slice(0, 6000))}`
      : ''
  }`;
  const callP = (prov, sys, usr) => callProvider(prov, profile, sys, usr, false, undefined, 'form-fill');

  let result;
  if (fastP === qualP) {
    // Tiers point at the same model → single call (original behaviour).
    result = await callP(qualP, system, buildUser(fields));
  } else {
    // Two-tier routing: essay/open-ended + sensitive (SSN/DOB/DL) fields go to the
    // QUALITY model with the FULL profile; everything else goes to the FAST model
    // with a LEAN profile (SSN/DOB/DL stripped — a yes/no or city field never needs them).
    const isCtx = f => String(f.idx).startsWith('ctx:');
    const isEssay = f => {
      const t = (f.type || '').toLowerCase();
      if (t === 'textarea' || String(f.idx).startsWith('ce:')) return true;
      if (f.wordLimit || (f.charLimit && f.charLimit > 120) || (f.maxChars && f.maxChars > 120)) return true;
      return /why\b|describe|tell us|explain|summar|cover letter|statement of|what makes you|your experience|motivat|in your own words|elaborate|reason for leaving|additional information|anything else/i.test(((f.label || '') + ' ' + (f.htmlContext || '') + ' ' + (f.axLabel || '')));
    };
    const isSensitive = f => /\bssn\b|social security|date of birth|\bdob\b|birth ?date|driver'?s? licen|license number/i.test(((f.label || '') + ' ' + (f.name || '')));
    const qualityFields = fields.filter(f => !isCtx(f) && (isEssay(f) || isSensitive(f)));
    const qSet = new Set(qualityFields);
    const fastFields = fields.filter(f => !qSet.has(f));
    const leanSystem = system.replace(profileText(profile, 'fill', fields), () => leanProfileText(profile, fields));
    const jobs = [];
    if (fastFields.length)    jobs.push(callP(fastP, leanSystem, buildUser(fastFields)).catch(e => ({ error: e.message })));
    if (qualityFields.length) jobs.push(callP(qualP, system,     buildUser(qualityFields)).catch(e => ({ error: e.message })));
    const parts = await Promise.all(jobs);
    result = { data: {} };
    const tierErrs = [];
    for (const pr of parts) {
      if (pr && pr.data) Object.assign(result.data, pr.data);
      else if (pr && pr.error) tierErrs.push(pr.error);
    }
    if (tierErrs.length) result.warning = 'A model call failed — some answers were skipped: ' + tierErrs.join('; ') + '. Check that provider\'s key/credits, or switch its model in Settings.';
  }

  // Safety net: strip AI-style dashes from FREE-TEXT answers only. Never touch
  // radio/select/combobox values (must match an option exactly) or phone/date fields.
  try {
    const freeText = new Set();
    const fieldByIdx = {};
    for (const f of (fields || [])) {
      const idx = String(f.idx);
      fieldByIdx[idx] = f;
      const t = (f.type || '').toLowerCase();
      const choice = /^(r:|cb:|cbx:)/.test(idx) || ['select', 'select-one', 'radio', 'checkbox', 'combobox'].includes(t);
      const free = /^ce:/.test(idx) || ['text', 'textarea', 'email', 'search', 'input', ''].includes(t);
      if (free && !choice) freeText.add(idx);
    }
    if (result && result.data) {
      for (const k of Object.keys(result.data)) {
        if (freeText.has(k)) result.data[k] = enforceLimit(deAiDashes(result.data[k]), fieldByIdx[k]);
        const uf = fieldByIdx[k];
        if (uf && typeof result.data[k] === 'string' && result.data[k] !== '__SKIP__'
            && ((uf.type || '').toLowerCase() === 'url'
                || /(linkedin|github|portfolio|personal\s*(web)?site|\bwebsite\b|\burl\b)/i.test(((uf.label || '') + ' ' + (uf.name || '') + ' ' + (uf.htmlContext || '') + ' ' + (uf.axLabel || '')))))
          result.data[k] = fullUrl(result.data[k]);
      }
    }
  } catch (_) {}
  return result;
}

// ── COVER LETTER ──────────────────────────────────────────────────────────────
// Lean profile for the FAST/free tier — strips data a simple field never needs
// and that shouldn't be sent to a cheaper/3rd-party model.
function leanProfileText(profile, fields) {
  return profileText(Object.assign({}, profile, { ssn: '', dateOfBirth: '', driversLicenseNumber: '', driversLicenseExpiry: '' }), 'fill', fields);
}
