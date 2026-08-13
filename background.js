// Background service worker — handles all AI provider calls (Claude, Gemini, Groq)
importScripts('bg-lib.js'); // shared PDF generators + page injectors (Smart Apply)

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'FILL_FORM') {
    handleFillForm(msg.profile, msg.fields, msg.jobDescription)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'GENERATE_EMAIL') {
    handleGenerateEmail(msg.profile, msg.jobDescription, msg.recipientEmail)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'SEND_EMAIL') {
    handleSendEmail(msg)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'GENERATE_COVER_LETTER') {
    handleCoverLetter(msg.profile, msg.jobDescription, msg.style || 'A')
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'ANALYZE_JOB') {
    handleAnalyzeJob(msg.profile, msg.jobDescription)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'SYNC_GMAIL') {
    handleSyncGmail(msg.profile)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'DETECT_GMAIL_ACCOUNT') {
    detectGmailAccount(msg.clientId)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'GENERATE_FOLLOWUP') {
    handleGenerateFollowup(msg.profile, msg.application)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'SEND_FOLLOWUP') {
    handleSendEmail(msg)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'GENERATE_TAILORED_RESUME') {
    handleTailorResume(msg.profile, msg.jobDescription, msg.format || 'text', msg.fixKeywords || null, msg.currentDraft || null)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'COMPILE_LATEX') {
    handleCompileLatex(msg.source)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'GENERATE_SOQ') {
    handleGenerateSOQ(msg.profile, msg.jobDescription, msg.soqPrompt)
      .then(result => sendResponse(result))
      .catch(err   => sendResponse({ error: err.message }));
    return true;
  }

  if (msg.type === 'SMART_APPLY') {
    handleSmartApply(msg.tabId, msg.jobDescription, msg.profile, { includeResume: msg.includeResume, includeCoverLetter: msg.includeCoverLetter })
      .catch(err => chrome.storage.local.set({
        smartApplyStatus: { state: 'error', error: err.message, ts: Date.now() }
      }));
    sendResponse({ started: true });
    return false;
  }
});

// ── Profile summary (text) ────────────────────────────────────────────────────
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

function profileText(profile) {
  const city    = profile.city    || '';
  const state   = profile.state   || '';
  const zip     = profile.zipCode || '';
  const country = profile.country || 'United States';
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
- Legal Middle Name: ${legalMiddle || 'None / No middle name'}
- Legal Last Name: ${legalLast}
- Suffix: ${suffix || 'None'}
- Date of Birth: ${profile.dateOfBirth || ''}
- SSN: ${profile.ssn || ''}
- Gender: ${profile.gender || 'Male'}
- Ethnicity: ${profile.ethnicity || ''}
- Race: ${profile.race || 'Asian'}

=== CONTACT ===
- Email: ${profile.email || ''}
- Primary Phone: ${profile.phone || ''}
- Secondary Phone: ${profile.secondaryPhone || ''} (${profile.secondaryPhoneType || ''})
- LinkedIn: ${fullUrl(profile.linkedin)}
- Portfolio: ${fullUrl(profile.portfolio)}
- SMS Consent: ${profile.smsConsent || 'Yes'}

=== ADDRESS ===
- Street Address: ${street}
- Apt/Suite: ${street.includes(',') ? street.split(',').slice(1).join(',').trim() : ''}
- City: ${city}
- State/Province: ${state}
- Zip/Postal Code: ${zip}
- County: ${profile.county || ''}
- Country: ${country}
- Location (short): ${locationShort}

=== IDENTIFICATION ===
- Driver's License Number: ${profile.driversLicenseNumber || ''}
- Driver's License Expiry: ${profile.driversLicenseExpiry || ''}

=== WORK / JOB INFO ===
- Desired Job Title: ${profile.jobTitle || ''}
- Years of Experience: ${profile.yearsExp || ''}
- Desired Salary: ${profile.salary || ''}
- Work Authorization: ${profile.workAuth || ''}
- Certifications & Licenses: ${profile.certNames || 'None listed'}
- Date Available to Start: ${profile.availableStartDate || 'Immediately'}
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
- Graduated: ${profile.graduated || 'Yes'}

=== ELIGIBILITY & WORK PREFERENCES ===
Use these EXACT answers for yes/no eligibility questions — do not guess.
- Are you 18 or older? ${profile.isOver18 || 'Yes'}
- Reliable transportation? ${profile.hasTransportation || 'Yes'}
- Valid driver's license? ${profile.hasDriversLicense || 'Yes'}
- Willing to work overtime? ${profile.willingOvertime || 'Yes'}
- Willing to work weekends? ${profile.willingWeekends || 'Yes'}
- Willing to relocate? ${profile.willingRelocate || 'Yes'}
- Willing to travel? ${profile.willingTravel || 'Yes'}
- Can lift 50+ lbs? ${profile.canLift || 'Yes'}
- Willing to submit to background check? ${profile.willingBackgroundCheck || 'Yes'}
- Willing to submit to drug test? ${profile.willingDrugTest || 'Yes'}
- Schedule preference: ${profile.schedulePreference || 'Full-time'}
- Felony conviction in past 7 years? ${profile.felonyRecord || 'No'}
- Felony details (if any): ${profile.felonyDetails || 'N/A'}
- Languages spoken: ${profile.languages || 'English'}

=== VOLUNTARY / EEO / TAX CREDIT ===
- Veteran Status: ${profile.veteranStatus || 'I am not a protected veteran'}
- Disability Status: ${profile.disabilityStatus || 'No, I do not have a disability and have not had one in the past'}
- Received SNAP benefits? ${profile.snapBenefits || 'No'}
- Received TANF payments? ${profile.tanfBenefits || 'No'}
- Received SSI benefits? ${profile.ssiBenefits || 'No'}
- Unemployed 27+ consecutive weeks? ${profile.unemployed27weeks || 'No'}
- Referred by Vocational Rehabilitation? ${profile.vocationalRehab || 'No'}
${profile.resume ? `\n=== RESUME TEXT ===\n${profile.resume}` : ''}
${profile.instructions ? `\n=== SPECIAL INSTRUCTIONS ===\n${profile.instructions}` : ''}
${profile.references?.length ? `\n=== REFERENCES ===\n${profile.references.filter(r => r.name).map((r, i) =>
  `Reference ${i+1}: ${r.name} | ${r.title} at ${r.company} | Phone: ${r.phone} | Email: ${r.email} | Relationship: ${r.relationship}`
).join('\n')}` : ''}`;
}

// Remove the em-dash (—) / en-dash (–) "AI tells" from written prose and replace
// with natural punctuation. Only for free text — never touches regular hyphens (-)
// used in phone numbers, dates, or copied dropdown options.
function deAiDashes(s) {
  if (typeof s !== 'string') return s;
  return s.replace(/\s*[—–]\s*/g, ', ').replace(/ ,/g, ',').replace(/,\s*,/g, ',');
}

// Hard-enforce a field's length cap so the site can't reject/erase an over-limit
// answer. Trims to a clean sentence/word boundary. Only for free-text answers.
function enforceLimit(text, field) {
  if (typeof text !== 'string' || !field) return text;
  let t = text.trim();
  const cutToSentence = (s, floor) => {
    const p = Math.max(s.lastIndexOf('.'), s.lastIndexOf('!'), s.lastIndexOf('?'));
    return (p > s.length * floor) ? s.slice(0, p + 1) : s;
  };
  if (field.wordLimit > 0) {
    const words = t.split(/\s+/);
    if (words.length > field.wordLimit) t = cutToSentence(words.slice(0, field.wordLimit).join(' '), 0.6);
  }
  const cl = field.charLimit || field.maxChars;
  if (cl > 0 && t.length > cl) {
    t = t.slice(0, cl);
    const sp = t.lastIndexOf(' ');
    if (sp > cl * 0.7) t = t.slice(0, sp);
    t = cutToSentence(t, 0.6);
  }
  return t.trim();
}

// ── Parse JSON from AI response ───────────────────────────────────────────────
function parseJSON(text) {
  const cleaned = text.replace(/```json?\n?/g, '').replace(/```/g, '').trim();
  try { return JSON.parse(cleaned); } catch (_) {}
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (match) return JSON.parse(match[0]);
  throw new Error('Could not parse AI response. Please try again.');
}

// ── FILL FORM ─────────────────────────────────────────────────────────────────
// ── Generic OpenAI-compatible chat caller (Groq/Cerebras/OpenRouter/DeepSeek all
// speak this format) ──
async function callOpenAICompat(url, key, model, extraHeaders, system, user, rawText = false) {
  const res = await fetch(url, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` }, extraHeaders || {}),
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      max_tokens: 4096,
      temperature: 0.2
    })
  });
  if (!res.ok) {
    let msg = '';
    try { const e = await res.json(); msg = (e.error && (e.error.message || e.error)) || e.message || ''; }
    catch (_) { try { msg = (await res.text()).slice(0, 150); } catch (__) {} }
    throw new Error(`${msg || res.statusText || 'request failed'} (HTTP ${res.status}, model: ${model})`);
  }
  const json = await res.json();
  const text = (json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || '';
  if (rawText) return { text: text.trim() };
  return { data: parseJSON(text) };
}

// ── Provider dispatch — one place that knows every model. `raw`=true returns
// {text}; otherwise {data} (parsed JSON). `pdf` overrides the resume PDF. ──
function callProvider(provider, profile, system, user, raw = false, pdf) {
  const p = provider || 'gemini';
  const pdfB = pdf === undefined ? profile.pdfBase64 : pdf;
  const need = (k, name) => { if (!profile[k]) throw new Error(`No ${name} API key — set it in ⚙️ Settings.`); };
  if (p === 'claude')     { need('apiKey', 'Claude');       return callClaude(profile.apiKey, system, user, pdfB, raw); }
  if (p === 'groq')       { need('groqKey', 'Groq');        return callGroq(profile.groqKey, system, user, raw); }
  if (p === 'cerebras')   { need('cerebrasKey', 'Cerebras'); return callOpenAICompat('https://api.cerebras.ai/v1/chat/completions', profile.cerebrasKey, profile.cerebrasModel || 'gpt-oss-120b', null, system, user, raw); }
  if (p === 'openrouter') { need('openrouterKey', 'OpenRouter'); return callOpenAICompat('https://openrouter.ai/api/v1/chat/completions', profile.openrouterKey, profile.openrouterModel || 'meta-llama/llama-3.3-70b-instruct:free', { 'HTTP-Referer': 'https://ai-job-filler.local', 'X-Title': 'AI Job Application Filler' }, system, user, raw); }
  if (p === 'deepseek')   { need('deepseekKey', 'DeepSeek'); return callOpenAICompat('https://api.deepseek.com/chat/completions', profile.deepseekKey, profile.deepseekModel || 'deepseek-chat', null, system, user, raw); }
  need('geminiKey', 'Gemini');
  return callGemini(profile.geminiKey, system, user, pdfB, raw);
}

async function handleFillForm(profile, fields, jobDescription = '') {
  const fastP = profile.fastProvider || profile.aiProvider || 'gemini';
  const qualP = profile.qualityProvider || profile.aiProvider || fastP;

  const system = `You are an expert job application assistant helping a candidate fill out job application forms.

${profileText(profile)}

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
11. CRITICAL for radio options with year ranges (e.g. "Yes - 1-3 years" / "Yes – 3+ years"): calculate from the resume dates which range is correct. Do NOT return just "Yes" — pick the specific option.
12. For fields with type "checkbox": the idx starts with "cb:" — return "true" to check it or "false" to leave it unchecked.
13. Use the candidate's work history dates to accurately answer experience questions (e.g. Verizon 2019–2022 = ~3.5 years customer service = "Yes – 3+ years").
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
26. PHONE NUMBER fields (type "tel", or label/name containing phone/mobile/cell/tel) — enter the candidate's phone as the NATIONAL number only, formatted to match the field's "placeholder" if one is given: placeholder "(555) 555-5555" → "(559) 574-0950"; "555-555-5555" → "559-574-0950"; "5555555555" → "5595740950"; no hint → "559-574-0950". CRITICAL: do NOT add a country code ("+1" or a leading "1") to the phone box when the form has a separate country / dial-code selector (e.g. a "United States +1" dropdown) — that selector holds the country and the phone box holds only the 10 digits; adding "+1" there makes it "Invalid phone number". Only include "+1" when the phone field is the ONLY phone input AND its placeholder shows a country code. For a separate country-code / dial-code field or dropdown, answer "United States" (or "+1" if it clearly wants just the code).
27. MATCH THE PLACEHOLDER FORMAT — when a field provides a "placeholder" that shows an example format (phone masks, dates like MM/DD/YYYY, IDs, etc.), format your answer to match it exactly: same separators, same digit count, same order.
25. OPEN-ENDED / TEXTAREA QUESTIONS — ALWAYS answer these; NEVER leave them blank or return "__SKIP__", even when the field is optional. This covers any large free-text box (type "textarea", or idx starting "ce:") and any question such as: "summarize your special skills and qualifications", "tell us about yourself", "describe your relevant experience", "why do you want to work here / this role", "what makes you a good fit", "additional information / anything else you'd like us to know", motivation or cover-letter-style prompts, and job-duty descriptions. Write a genuine, specific 2–4 sentence answer built from the candidate's resume, skills, education, and work history. If the profile doesn't cover the exact thing asked, use the candidate's real transferable skills and experience — a thoughtful, modest answer ALWAYS beats a blank box. Leave such a box blank ONLY when the question truly does not apply to this candidate (e.g. it asks to describe a license or credential they clearly do not hold).

28. HTML CONTEXT — a field may include "htmlContext" (the sanitized raw HTML surrounding it in the page). READ IT: it shows the exact question wording, expected format, units, and any instructions near the field that the bare "label" can miss or garble. If "htmlContext" and the plain "label" ever disagree, TRUST "htmlContext".

29. ACCESSIBILITY LABEL — a field may include "axLabel" (the accessible name a screen reader announces for the control), plus "axRole", "axDescription", and "axRequired". "axLabel" is the MOST authoritative statement of what the field is asking — prefer it over "label" and "htmlContext" when deciding what to put. If "axRequired" is true, treat the field as required and never return "__SKIP__".

30. VOLUNTARY EEO / SELF-IDENTIFICATION (gender, race, ethnicity, "Hispanic/Latino?", veteran status, disability status) — ALWAYS answer these; NEVER "__SKIP__" and never leave blank. Use the candidate's profile values (this candidate's Race is "Asian" unless the profile says otherwise). These are usually select/combobox/radio — return the exact option text that matches (e.g. "Asian", "Male", "No"). Only if a value is genuinely unavailable, choose the "Decline to self-identify" / "Prefer not to answer" option.
31. URL / LINK fields (LinkedIn, GitHub, portfolio, personal website, or any field asking for a URL) — output a COMPLETE, valid URL beginning with "https://". LinkedIn → "https://www.linkedin.com/in/…"; GitHub → "https://github.com/…"; other sites → "https://<domain>/…". NEVER output a bare domain like "LinkedIn.com/in/…" — application forms reject it as invalid.

32. WORKDAY DROPDOWNS (idx starts "wd:", type "wdselect") are "Select One" dropdowns whose options are hidden until opened — answer with the exact SHORT option text you expect the menu to show: "Yes" / "No" for yes/no questions, a country name, a source, etc. Apply the eligibility defaults from rule 15 (authorized to work in the country → Yes; currently/previously employed there unless the profile says so → answer truthfully, default "No"). NEVER answer "true"/"false" for a wd: field.

33. REPEATED SECTIONS / MULTIPLE HISTORY ENTRIES — forms often repeat the same fields for several employers, schools, or references. Use these signals:
    - "occurrence" / "occurrenceTotal" (e.g. occurrence 2 of 3): this label appears multiple times. Fill EACH occurrence with a DIFFERENT entry from the candidate's history, aligned across that section — occurrence 1 = the MOST RECENT job/school (its title, dates, etc.), occurrence 2 = the next most recent, and so on. NEVER put the same employer/title/dates in more than one occurrence. If there are more occurrences than real entries, return "__SKIP__" for the extras. (Confirm-type duplicates such as "Confirm Email" are the exception — repeat the same value.)
    - Fields with "filled": true (idx starting "ctx:") are ALREADY entered on the form and are shown ONLY for context. Do NOT return an answer for them, and do NOT reuse their "value" in an empty sibling — instead fill the empty fields with the NEXT still-unused history entry.

Example: {"0": "Hardip Singh", "r:custService": "Yes – 3+ years", "r:over18": "Yes", "cb:agreeTerms": "true"}`;

  const buildUser = (flds) => `Fill these form fields:\n\n${JSON.stringify(flds, null, 2)}${
    jobDescription && jobDescription.trim()
      ? `\n\n=== JOB POSTING (context — use for the salary rule to read any advertised pay range) ===\n${jobDescription.trim().slice(0, 6000)}`
      : ''
  }`;
  const callP = (prov, sys, usr) => callProvider(prov, profile, sys, usr, false);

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
    const leanSystem = system.replace(profileText(profile), () => leanProfileText(profile));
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

// ── Shared banned vocabulary ─────────────────────────────────────────────────
// Lifted verbatim out of handleCoverLetter so the résumé prompt can use the
// same list. These were only ever applied to cover letters, which meant the
// résumé — the document a recruiter actually screens on — was free to say
// "detail-oriented team player with a proven track record".
const BANNED_ADJECTIVES = `- Adjectives: passionate, dynamic, driven, motivated, hardworking, dedicated, enthusiastic, meticulous, results-oriented, detail-oriented, self-starter, go-getter, team player, people person.`;
const BANNED_PHRASES = `- Phrases: proven track record, hit the ground running, wear many hats, think outside the box, synergy, value-add, leverage, skill set, in today's fast-paced world, I believe I would be, as you can see from my resume, perfect fit, dream job, next chapter, wealth of experience, plethora, delve, tapestry, testament to, navigate the complexities, at the end of the day, seamless, cutting-edge, world-class, industry leader, renowned, "I've always admired", "leading provider of".`;

// ── COVER LETTER ──────────────────────────────────────────────────────────────
// Lean profile for the FAST/free tier — strips data a simple field never needs
// and that shouldn't be sent to a cheaper/3rd-party model.
function leanProfileText(profile) {
  return profileText(Object.assign({}, profile, { ssn: '', dateOfBirth: '', driversLicenseNumber: '', driversLicenseExpiry: '' }));
}

async function handleCoverLetter(profile, jobDescription, style = 'A') {
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';

  // Both styles obey one strict hiring-manager rubric; they differ only in how P1 opens.
  const RUBRIC = `${profileText(profile)}

Write ONE cover letter for the job below, using ONLY facts from the candidate profile and resume above. Output the finished letter ONLY — plain text, ready to paste. No headings, no preamble, no notes, no validation report, no commentary of any kind.

STRUCTURE — 4 short paragraphs, 250–350 words total, no paragraph over 90 words:
- P1 OPENING (hook): name the role and the company and give ONE specific reason this candidate fits, tied to the posting. Never open with "I am excited to apply" or "I am writing to apply". <OPENER>
- P2 EVIDENCE: 2–3 concrete achievements from the resume, each carrying a number, a named system, a named employer, or a named outcome. Every capability claim carries evidence — no bare claims. Reuse resume FACTS but rewrite the sentences (never copy resume bullet text; keep verbatim overlap under 30%). Every employer named gets a time anchor ("current", "before that", "in 2023").
- P3 DIFFERENTIATOR + COMPANY FIT: include at least one sentence that would be FALSE if you swapped in a different company (the Swap Test). Company facts must be OPERATIONAL, not flattery — "you manage 350+ properties with non-technical on-site staff" passes; "your reputation for excellence" fails. Do NOT prescribe changes to their process as a statement of intent; reframe as a capability or a question (e.g. "In my last role, restructuring intake cut handoff time; I'd want to understand how yours is routed today."). If the profile has an obvious hiring objection (career changer, employment gap, overqualified, automation-heavy background in a governed shop), defuse it in ONE clause here, forward-facing — no apology, no blame toward any employer.
- P4 CLOSE: 45 words or fewer, three sentences max. Propose a SPECIFIC conversation topic, not a generic call. State no availability, work-model preference, or salary unless the posting asks. If the posting states a work model, mirror its exact words.

TOOLS: name the exact stack/tools from the posting that the candidate genuinely has — exact strings, not synonyms (posting says "O365" -> write "O365", not "Microsoft cloud suite"). Name no more than 8 tools/technologies in the entire letter.

LANGUAGE MECHANICS (hard): average sentence 20 words or fewer; no sentence over 35 words; include at least 3 sentences under 10 words for rhythm; grade 8–11 reading level; active voice in 90%+ of sentences; at most 2 em/en dashes (better: none — use commas/periods); at most one "not just X, but Y" / "isn't about X, it's about Y" (zero preferred, it is a strong AI tell); at most two three-item lists; no more than 2 of the 4 paragraphs may begin with "I"; no exclamation points; no rhetorical questions to the reader; no parenthetical over 6 words; no adverb-adjective stacking ("highly motivated", "deeply committed"). Contractions are good in tech/ops/trades; avoid them in legal, government, academic, and executive letters.

BANNED VOCABULARY (auto-fail on any match):
${BANNED_ADJECTIVES}
${BANNED_PHRASES}
- Hedges: I feel that, I think I could, I hope to, somewhat, fairly, quite.
- Off-register: "without making them feel stupid", "dumb it down", "I'm built for X".
- Banned closers: "Thank you for your time and consideration", "I look forward to hearing from you" as the only closing line, "I hope to hear from you soon", "I would be a great fit", "I know I can bring value".

CONTENT PROHIBITIONS: no salary/compensation; no visa or work-authorization; no age, marital status, family, health, religion, or national origin; no criticism of any current or former employer; no apology for a missing requirement (address the closest adjacent evidence, or say nothing); do not restate the resume chronologically; never claim a certification, clearance, or degree as complete or in-progress unless the profile explicitly states it.

SIGNATURE BLOCK at the very end, one item per line: Full name / phone / email / LinkedIn as a clean lowercase URL (linkedin.com/in/handle — no "https://www.", no trailing slash). The name must match the profile exactly.

VALIDATE BEFORE OUTPUT — if any check fails, regenerate the whole letter, do not patch: word count 250–350; Swap Test passes; every capability claim has evidence; every proper noun, number, and date traces to a supplied input (no fabrication); 5–8 exact terms from the posting appear naturally (never more than one inserted keyword per sentence, never keyword-stuff); the posting's top 3 must-haves are each addressed once; zero matches against the banned list; em dashes 2 or fewer, three-item lists 2 or fewer. Then output only the letter.

Greeting: use "Dear Hiring Team," when no specific name is given.`;

  const openerA = 'Opening flavor: lead with the single strongest, most job-relevant proof point (a metric or a named system) right in the first line or two.';
  const openerB = 'Opening flavor: open with one specific, true operational observation about the company or the role, then connect the candidate to it.';
  const system = 'You write cover letters that must pass a strict hiring-manager rubric.\n\n' + RUBRIC.replace('<OPENER>', style === 'B' ? openerB : openerA);

  const user = jobDescription
    ? `JOB POSTING:\n\n${jobDescription}`
    : 'No posting text was provided. Write a general cover letter from the profile and resume for a role matching the desired job title; keep every rule, and make P3 about the candidate\'s clearest differentiator instead of company-specific facts.';

  let result;
  result = await callProvider(provider, profile, system, user, true);

  return { text: deAiDashes(result.text), style };
}

// ── TAILORED RESUME (ATS-optimized rewrite for a specific job) ────────────────
async function handleTailorResume(profile, jobDescription, format = 'text', fixKeywords = null, currentDraft = null) {
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';

  const contentRules = `- Keep ALL facts truthful — NEVER invent employers, titles, degrees, certifications, or skills the candidate does not have; NEVER invent, estimate, extrapolate or "reasonably infer" any metric (percentages, dollar amounts, headcounts, volumes, timeframes, rankings) that does not already appear in the source resume or profile; and NEVER alter employment dates or durations
- MIRROR THE POSTING'S EXACT VOCABULARY: lift key phrases verbatim from the job's responsibilities and requirements (e.g. if it says "joiner/mover/leaver processes", "access reviews", "least privilege" — use those exact words) wherever the candidate truthfully has that experience
- PROFESSIONAL SUMMARY (3–4 sentences) is the highest-impact section. First sentence = degree + the candidate's strongest job-relevant certification + the job's core domain phrase. Remaining sentences reframe the candidate's REAL experience using the posting's own terminology. NEVER lead with experience unrelated to this job
- CORE COMPETENCIES: a keyword line ordered by relevance to THIS job — the posting's exact terms first (only ones the candidate truthfully has); unrelated skills go last or are dropped
- EXPERIENCE: rewrite bullets in the employer's vocabulary where truthful; reorder roles/bullets so the most job-relevant come first
- QUANTIFY ONLY FROM SOURCE: reuse figures that already appear in the candidate's resume/profile. Where a bullet has no such figure, either state verifiable scope the candidate's material supports (team size, volume, frequency, systems or accounts owned) or leave the bullet unquantified. An unquantified true bullet is always better than an invented number — a fabricated metric that surfaces in an interview costs the candidate credibility, not just the role
- For skills where the candidate has only adjacent or coursework exposure, use honest framing ("familiarity with X", "exposure to X") — never claim hands-on experience they lack
- CUT what doesn't serve this application (references, low-relevance sub-blocks); keep to one page (~450–550 words)
- Section order: SUMMARY, CORE COMPETENCIES, EXPERIENCE, EDUCATION, PROJECTS, PUBLICATIONS, CERTIFICATIONS (only sections with content; put CERTIFICATIONS higher if the posting emphasizes them)
- First lines: full name, then location | phone | email | LinkedIn
- Bullets lead with strong action verbs; do not reuse the same opening verb twice within one role. This applies to VERBS ONLY — never swap a synonym in for a tool, technology, certification or domain term, since exact repetition of those is what makes the resume findable
- NO FILLER VOCABULARY. The following are banned outright; state what the candidate did instead:
${BANNED_ADJECTIVES}
${BANNED_PHRASES}`;

  const systemText = `You are an expert resume writer and ATS (Applicant Tracking System) optimization specialist.

${profileText(profile)}

Rewrite the candidate's resume, tailored to the specific job description provided. Guidelines:
${contentRules}
- ATS-friendly plain-text format: no tables, no columns, no images, no decorative symbols
- Section headers in ALL CAPS, bullets start with "- "
- Use plain ASCII characters only (straight quotes, plain hyphens)
Return ONLY the resume text — no markdown fences, no commentary, no explanation.`;

  const systemLatex = `You are an expert resume writer, ATS (Applicant Tracking System) optimization specialist, and LaTeX typesetter.

${profileText(profile)}

Rewrite the candidate's resume tailored to the specific job description provided, and output it as a COMPLETE, compilable, single-file LaTeX document ready to paste into Overleaf. Guidelines:
${contentRules}
- Must compile with pdfLaTeX on Overleaf as a single .tex file with no extra files
- Use only common packages: geometry, enumitem, titlesec, hyperref, xcolor
- Clean, one-page, single-column, ATS-friendly layout: no tables for content, no graphics, no photo, no multicol
- Properly escape LaTeX special characters in content (%, &, #, _, $)
Return ONLY the LaTeX source, starting with \\documentclass — no markdown fences, no commentary, no explanation.`;

  // When the candidate saved their own LaTeX resume source, EDIT it in place
  // (preserve their template/fonts/layout) instead of generating a fresh design
  const systemLatexEdit = `You are an expert resume writer, ATS (Applicant Tracking System) optimization specialist, and LaTeX typesetter.

${profileText(profile)}

You are given the candidate's EXISTING LaTeX resume source. Tailor its CONTENT to the job description while preserving the document's design exactly. Guidelines:
${contentRules}
- PRESERVE THE TEMPLATE: do NOT change the documentclass, preamble, packages, fonts, colors, custom commands, spacing, or overall layout — edit only the text content within the existing structure
- You may reorder sections and items, and add/remove bullets, using the document's existing markup patterns
- Escape LaTeX special characters in any new content (%, &, #, _, $)
- The result must still compile with pdfLaTeX on Overleaf as a single file
Return ONLY the complete modified LaTeX source, starting with \\documentclass — no markdown fences, no commentary.`;

  const system = format === 'latex'
    ? (profile.baseResumeTex ? systemLatexEdit : systemLatex)
    : systemText;

  // Revision pass: work still-missing keywords into an existing draft
  let user = (fixKeywords && fixKeywords.length && currentDraft)
    ? `REVISION PASS. Below is the current tailored resume draft, followed by the job description.

An ATS analysis found these job keywords are still missing from the draft: ${fixKeywords.join(', ')}

Revise the draft to naturally work in each missing keyword — but ONLY where the candidate truthfully has that skill or experience based on their profile/resume. If the candidate genuinely lacks a keyword, leave it out; do NOT fabricate experience. Keep everything else (structure, facts, length) intact.

=== CURRENT DRAFT ===
${currentDraft}

=== JOB DESCRIPTION ===
${jobDescription}`
    : `Tailor the resume for this job:\n\n${jobDescription}`;

  if (format === 'latex' && profile.baseResumeTex) {
    user += `\n\n=== CANDIDATE'S EXISTING LATEX RESUME SOURCE (edit this, preserve its design) ===\n${profile.baseResumeTex}`;
  }

  let result;
  result = await callProvider(provider, profile, system, user, true);

  const text = (result.text || '').replace(/```[a-z]*\n?/gi, '').trim();
  if (!text) throw new Error('Tailored resume came back empty. Try again.');
  return { text };
}

// ── COMPILE LATEX → PDF (server-side TeXLive, same engine as Overleaf) ────────
// Compiled-PDF cache (source hash -> base64). A recompile of identical source
// needs NO network — so retrying after a failed upload can never fail.
const COMPILE_CACHE = new Map();
function latexHash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; }
  return 'h' + (h >>> 0).toString(36) + '_' + s.length;
}

async function handleCompileLatex(source) {
  if (!source || !source.trim()) throw new Error('No LaTeX source to compile.');

  const key = latexHash(source);
  if (COMPILE_CACHE.has(key)) return { pdfBase64: COMPILE_CACHE.get(key), cached: true };
  try {
    const st = await new Promise(r => chrome.storage.local.get('compileCache', r));
    const disk = st.compileCache || {};
    if (disk[key]) { COMPILE_CACHE.set(key, disk[key]); return { pdfBase64: disk[key], cached: true }; }
  } catch (_) {}

  const remember = (b64) => {
    try {
      COMPILE_CACHE.set(key, b64);
      chrome.storage.local.get('compileCache', (st) => {
        const disk = st.compileCache || {};
        disk[key] = b64;
        // keep only the 3 most recent compiles (PDFs are large)
        const keys = Object.keys(disk);
        while (keys.length > 3) delete disk[keys.shift()];
        chrome.storage.local.set({ compileCache: disk });
      });
    } catch (_) {}
    return b64;
  };

  const bufToB64 = (buf) => {
    const bytes = new Uint8Array(buf);
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  };

  // Primary: texlive.net latexcgi (the service behind learnlatex.org)
  try {
    const form = new FormData();
    form.append('filecontents[]', source);
    form.append('filename[]', 'document.tex');
    form.append('engine', 'pdflatex');
    form.append('return', 'pdf');
    const res = await fetch('https://texlive.net/cgi-bin/latexcgi', { method: 'POST', body: form });
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    // PDF magic: %PDF
    if (res.ok && bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      return { pdfBase64: remember(bufToB64(buf)) };
    }
    // Not a PDF — response is the compile log; surface the first LaTeX error
    const log = new TextDecoder().decode(bytes);
    const errLine = log.match(/^!.*$/m);
    if (errLine) throw new Error('LaTeX error: ' + errLine[0].slice(0, 200));
    throw new Error('texlive.net did not return a PDF');
  } catch (primaryErr) {
    if (String(primaryErr.message).startsWith('LaTeX error:')) throw primaryErr;
    // Fallback: latexonline.cc (GET, works for typical resume-sized sources)
    try {
      const res2 = await fetch('https://latexonline.cc/compile?text=' + encodeURIComponent(source));
      const buf2 = await res2.arrayBuffer();
      const b2 = new Uint8Array(buf2);
      if (res2.ok && b2.length > 4 && b2[0] === 0x25 && b2[1] === 0x50 && b2[2] === 0x44 && b2[3] === 0x46) {
        return { pdfBase64: remember(bufToB64(buf2)) };
      }
      const log2 = new TextDecoder().decode(b2);
      const errLine2 = log2.match(/^!.*$/m);
      throw new Error(errLine2 ? 'LaTeX error: ' + errLine2[0].slice(0, 200) : 'Compile services unavailable');
    } catch (fallbackErr) {
      throw new Error(String(fallbackErr.message).startsWith('LaTeX error:')
        ? fallbackErr.message
        : 'Could not reach the LaTeX compile service. Check your internet connection and try again.');
    }
  }
}

// ── SMART APPLY: tailor → compile → upload, all inside the service worker ────
// Runs here so it survives the popup closing (any click on the page closes it).
function bgFileSafeName(fullName, suffix) {
  const base = (fullName || '').trim().replace(/[^A-Za-z0-9 ]/g, '').replace(/\s+/g, '_');
  return (base ? base + '_' : '') + suffix;
}

function bgTextToB64(s) { return btoa(unescape(encodeURIComponent(s))); }

async function bgInjectWithRetry(tabId, func, args, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, args });
      if (res.some(r => r.result === true)) return true;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 1500));
  }
  return false;
}

async function scanForCLTarget(tabId) {
  for (let i = 0; i < 2; i++) {
    try {
      const res = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: scanCoverLetterTarget });
      const vals = res.map(r => r.result).filter(Boolean);
      if (vals.includes('file')) return 'file';
      if (vals.includes('textarea')) return 'textarea';
    } catch (_) {}
    await new Promise(r => setTimeout(r, 700));
  }
  return null;
}

async function handleSmartApply(tabId, jobDescription, profile, opts = {}) {
  const setP = (state, extra = {}) =>
    chrome.storage.local.set({ smartApplyStatus: { state, ts: Date.now(), tabId, ...extra } });

  await setP('generating');
  // LaTeX-only: uses the saved template when present, otherwise fresh LaTeX.
  // No built-in-generator fallbacks — compile failures are reported as errors.
  const stored = await new Promise(r => chrome.storage.local.get('lastCoverLetterStyle', r));
  const clStyle = stored.lastCoverLetterStyle || 'A';

  // Only make a cover letter if the form has somewhere to put one — avoids
  // wasting tokens + a compile when there's no CL slot. Resume tailoring runs
  // in parallel with the target scan (resume is basically always wanted).
  const wantResume = opts.includeResume !== false;
  const wantCL = opts.includeCoverLetter !== false;
  const resumeP = wantResume
    ? handleTailorResume(profile, jobDescription, 'latex').catch(e => ({ error: e.message }))
    : Promise.resolve(null);
  let clTarget = wantCL ? await scanForCLTarget(tabId) : null; // 'file' | 'textarea' | 'doc-multi' | null
  // If the résumé and cover letter would share one multi-file doc area (Workday),
  // let the résumé own it and only route the CL there when the résumé is off.
  if (clTarget === 'doc-multi' && wantResume) clTarget = null;
  const clP = clTarget
    ? handleCoverLetter(profile, jobDescription, clStyle).catch(e => ({ error: e.message }))
    : Promise.resolve(null);
  const [r, c] = await Promise.all([resumeP, clP]);

  const errors = [];
  let resumePdf = null, clPdf = null;

  if (r && !r.error && r.text) {
    chrome.storage.local.set({ lastTailoredLatex: r.text, lastTailoredFormat: 'latex' });
    await setP('compiling');
    try { resumePdf = (await handleCompileLatex(r.text)).pdfBase64; }
    catch (e) { errors.push('resume compile: ' + e.message); }
  } else if (wantResume) {
    errors.push('resume: ' + ((r && r.error) || 'generation failed'));
  }

  // Cover letter: only if a target was found. 'file' → compile to PDF; 'textarea'
  // → keep it as text (no compile). null → never generated, nothing to do.
  if (clTarget && c && !c.error && c.text) {
    chrome.storage.local.set({ lastTailorCL: c.text, lastCoverLetterStyle: c.style || clStyle });
    if (clTarget === 'file' || clTarget === 'doc-multi') {
      await setP('compiling');
      try { clPdf = (await handleCompileLatex(clToLatex(c.text, profile))).pdfBase64; }
      catch (e) { errors.push('cover letter compile: ' + e.message); }
    }
  } else if (clTarget) {
    errors.push('cover letter: ' + ((c && c.error) || 'generation failed'));
  }

  await setP('uploading');
  let resumeUploaded = false, clUploaded = false;
  if (resumePdf) resumeUploaded = await bgInjectWithRetry(tabId, injectPdfIntoFileInput, [resumePdf, bgFileSafeName(profile.fullName, 'Resume.pdf')]);
  if (clTarget === 'file' && clPdf) clUploaded = await bgInjectWithRetry(tabId, injectCoverPdfIntoFileInput, [clPdf, bgFileSafeName(profile.fullName, 'Cover_Letter.pdf')]);
  else if (clTarget === 'doc-multi' && clPdf) clUploaded = await bgInjectWithRetry(tabId, injectCoverPdfIntoDocArea, [clPdf, bgFileSafeName(profile.fullName, 'Cover_Letter.pdf')]);
  else if (clTarget === 'textarea' && c && c.text) clUploaded = await bgInjectWithRetry(tabId, injectCoverTextIntoTextarea, [c.text]);

  // Save this version to the resume history
  try {
    const s = await new Promise(res => chrome.storage.local.get(['lastTailorScores', 'tailoredHistory'], res));
    const info = s.lastTailorScores || {};
    let hist = s.tailoredHistory || [];
    hist.unshift({
      id: Date.now().toString(36),
      company: info.company || '',
      jobTitle: info.jobTitle || '',
      date: new Date().toISOString().slice(0, 10),
      scoreBefore: info.before ?? null,
      scoreAfter: info.after ?? null,
      resumeText: (r && r.text) || '',
      coverLetter: (c && c.text) || ''
    });
    if (hist.length > 50) hist = hist.slice(0, 50);
    chrome.storage.local.set({ tailoredHistory: hist });
  } catch (_) {}

  await setP('done', { resumeUploaded, clUploaded, clSkipped: wantCL && !clTarget, clTarget, resumeOff: !wantResume, clOff: !wantCL, errors });
}

// ── STATEMENT OF QUALIFICATIONS (SOQ) — narrative response for government jobs ─
// Government postings (e.g. California state jobs) require an SOQ: a NARRATIVE
// response to one or more prompts from the posting. Non-narrative (bulleted/
// listed) SOQs get the application auto-excluded, and a resume/cover letter
// cannot substitute for one. Modeled on handleCoverLetter.
async function handleGenerateSOQ(profile, jobDescription, soqPrompt) {
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';

  const system = `You are a professional career coach who writes outstanding Statements of Qualifications (SOQs) for government job applications.

${profileText(profile)}

Write a Statement of Qualifications that responds DIRECTLY to the prompt(s) below, taken from the job posting. Guidelines:
- If the prompt contains multiple numbered questions/criteria, answer EACH one in order, in the same order given — one or more paragraphs per prompt
- STRICTLY narrative prose, written in the first person. NO bullet points, NO headers, NO numbered lists, NO tables — a non-narrative SOQ gets the application automatically excluded
- Length: must fit on ONE page at size 12 font. Target 400-500 words, hard maximum 550 words
- Truthful only — use the candidate's real experience, education, and certifications from the profile/resume. NEVER invent employers, dates, or duties
- Mirror the job posting's key terminology (provided below, if any) wherever it truthfully describes the candidate's real experience
- Lead with the candidate's strongest, most directly relevant qualification for this position; explicitly connect each experience described to the position's duties
- Output PLAIN TEXT only: no markdown formatting, no salutation or signature block ("Dear..." / "Sincerely..."), and no title line ("Statement of Qualifications") — the PDF template adds the title`;

  const parts = [`SOQ PROMPT(S)/CRITERIA FROM THE POSTING:\n${soqPrompt}`];
  if (jobDescription) parts.push(`JOB POSTING (for terminology/context):\n${jobDescription}`);
  const user = parts.join('\n\n');

  let result;
  result = await callProvider(provider, profile, system, user, true);

  const text = deAiDashes((result.text || '').replace(/```[a-z]*\n?/gi, '').trim());
  if (!text) throw new Error('SOQ came back empty. Try again.');
  return { text };
}

// ── JOB ANALYSIS: Match Score + ATS Keywords + Salary ─────────────────────────
async function handleAnalyzeJob(profile, jobDescription) {
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';

  const system = `You are a job application expert who analyzes candidate-job fit.

${profileText(profile)}

Analyze how well this candidate matches the job description. Return ONLY valid JSON with these exact fields:
{
  "score": <integer 0–100>,
  "match_level": <"Excellent Match"|"Strong Match"|"Good Match"|"Partial Match"|"Low Match">,
  "matched_keywords": [<up to 10 key skills/terms present in BOTH job and resume — be specific>],
  "missing_keywords": [<up to 8 important terms in the job NOT found in resume — prioritize the most impactful gaps>],
  "salary_low": <integer, USD annual, no symbols>,
  "salary_mid": <integer, USD annual>,
  "salary_high": <integer, USD annual>,
  "salary_note": <short string: basis for estimate, e.g. "Software Engineer, Fresno CA, 3 yrs exp">,
  "company": <company name inferred from the job description, or "">,
  "job_title": <job title inferred from the job description, or "">,
  "summary": <one direct sentence about the match — what's strong, what's the top gap>
}
Return ONLY the JSON. No markdown, no explanation, no extra text.`;

  const user = `Analyze this job description:\n\n${jobDescription}`;

  let result;
  result = await callProvider(provider, profile, system, user, true);

  return { data: parseJSON(result.text) };
}

// ── FOLLOW-UP EMAIL ────────────────────────────────────────────────────────────
async function handleGenerateFollowup(profile, application) {
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';
  const daysSince = application.daysSince || '';
  const company   = application.company   || 'the company';
  const jobTitle  = application.jobTitle  || 'the position';
  const dateApplied = application.date    || '';

  const system = `You are a professional job application assistant writing a follow-up email.

${profileText(profile)}

Write a brief, professional follow-up email checking on the status of a job application.
Guidelines:
- 2–3 short paragraphs, under 150 words total
- Opening: reference the specific role and when you applied — be direct, not groveling
- Middle: one sentence reinforcing your interest and one concrete reason you're a good fit
- Closing: polite ask for an update, offer to provide anything additional
- Tone: confident and professional — not desperate, not pushy
- Do NOT open with "I hope this email finds you well" or "I wanted to follow up"
- Start instead with something like: "I applied for the [role] on [date] and wanted to check in on the status of my application."
- End with your name, phone, and email
Return ONLY a JSON object: { "subject": "...", "body": "..." }`;

  const user = `Write a follow-up email for:
- Company: ${company}
- Role: ${jobTitle}
- Applied: ${dateApplied}${daysSince ? ` (${daysSince} days ago)` : ''}
- Notes: ${application.notes || 'none'}`;

  let result;
  result = await callProvider(provider, profile, system, user, true, null);

  try {
    const parsed = parseJSON(result.text);
    return { subject: parsed.subject, body: deAiDashes(parsed.body) };
  } catch (_) {
    throw new Error('Could not generate follow-up. Try again.');
  }
}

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
    const parseUser = `Parse these emails into job application records:\n\n${JSON.stringify(chunk, null, 2)}`;
    try {
      let parseResult;
      parseResult = await callProvider(provider, profile, parseSystem, parseUser, true, null);

      const apps = parseJSON(parseResult.text);
      if (Array.isArray(apps)) allApps = allApps.concat(apps);
    } catch (_) { /* skip failed batch */ }
  }

  return { applications: allApps };
}

// ── Claude (Anthropic) ────────────────────────────────────────────────────────
async function callClaude(apiKey, system, user, pdfBase64 = null, rawText = false) {
  // Build content — attach PDF if available
  const content = [];
  if (pdfBase64) {
    content.push({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: pdfBase64 }
    });
  }
  content.push({ type: 'text', text: user });

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 4096,
      system,
      messages: [{ role: 'user', content }]
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Claude API error ${res.status}`);
  }

  const json = await res.json();
  const text = json.content?.[0]?.text || '';
  if (rawText) return { text };
  return { data: parseJSON(text) };
}

// ── Groq ─────────────────────────────────────────────────────────────────────
async function callGroq(apiKey, system, user, rawText = false) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: [
        { role: 'system', content: system },
        { role: 'user',   content: user   }
      ],
      max_tokens: 4096,
      temperature: 0.2
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Groq API error ${res.status}`);
  }

  const json = await res.json();
  const text = json.choices?.[0]?.message?.content || '';
  if (!text) throw new Error('Groq returned an empty response. Please try again.');
  if (rawText) return { text };
  return { data: parseJSON(text) };
}

// ── Google Gemini ─────────────────────────────────────────────────────────────
async function callGemini(apiKey, system, user, pdfBase64 = null, rawText = false) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=${apiKey}`;

  // Build parts — attach PDF if available
  const parts = [];
  if (pdfBase64) {
    parts.push({ inline_data: { mime_type: 'application/pdf', data: pdfBase64 } });
  }
  parts.push({ text: user });

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { maxOutputTokens: 4096, temperature: 0.2 }
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Gemini API error ${res.status}`);
  }

  const json = await res.json();
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!text) throw new Error('Gemini returned an empty response. Please try again.');
  if (rawText) return { text };
  return { data: parseJSON(text) };
}

// ── GENERATE EMAIL ────────────────────────────────────────────────────────────
async function handleGenerateEmail(profile, jobDescription, recipientEmail) {
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';

  const system = `You are a professional job application writer.

${profileText(profile)}

Write a job application email. Return ONLY a JSON object with two fields:
- "subject": a concise, professional email subject line
- "body": the full email body (plain text, no HTML)

Guidelines for the email body:
- Professional greeting
- 3–4 short paragraphs: introduce yourself, highlight 2–3 relevant achievements, express interest, call to action
- Mention that your resume is attached
- Warm closing with full name, phone, email, and LinkedIn
- Maximum 250 words
- Do NOT use placeholder text — use the actual candidate details

Return ONLY the JSON object, no markdown, no extra text.
Example: {"subject": "Application for Software Engineer – Hardip Singh", "body": "Dear Hiring Team,\\n\\n..."}`;

  const user = jobDescription
    ? `Write a job application email for this role:\n\n${jobDescription}`
    : `Write a general job application email for a ${profile.jobTitle || 'relevant'} position.`;

  let result;
  result = await callProvider(provider, profile, system, user, true);

  try {
    const parsed = JSON.parse(result.text.replace(/```json?\n?/g, '').replace(/```/g, '').trim());
    return { subject: parsed.subject, body: deAiDashes(parsed.body) };
  } catch (_) {
    const subjectMatch = result.text.match(/"subject"\s*:\s*"([^"]+)"/);
    const bodyMatch    = result.text.match(/"body"\s*:\s*"([\s\S]+?)(?:"\s*\}|"$)/);
    if (subjectMatch && bodyMatch) {
      return { subject: subjectMatch[1], body: deAiDashes(bodyMatch[1].replace(/\\n/g, '\n')) };
    }
    throw new Error('Could not parse email response. Try again.');
  }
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
