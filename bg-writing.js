// bg-writing.js — cover letter, SOQ, application email and follow-up email
//
// Part of the service worker: background.js loads it with importScripts.
// Moved verbatim from background.js in v1.56.0.

async function handleCoverLetter(profile, jobDescription, style = 'A', instructions = '') {
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';
  // The candidate's own updates from the Tailor instructions box (a new job,
  // a certification…): facts, and newer than the resume. Formatting notes in
  // the box are meant for the resume and are ignored here.
  const instr = JafInstr.clean(instructions || '');
  const updates = instr
    ? `\n\n=== CANDIDATE UPDATES (written by the candidate; true, and newer than the resume) ===\n${instr}\n=== END CANDIDATE UPDATES ===\nUse the facts stated in CANDIDATE UPDATES (for example a new current job: it is the current role, the resume's older role is not). Ignore anything there about resume layout, length or formatting. Add nothing the candidate did not write.`
    : '';

  // Both styles obey one strict hiring-manager rubric; they differ only in how P1 opens.
  const RUBRIC = `${profileText(profile, 'coverLetter')}${updates}

Write ONE cover letter for the job below, using ONLY facts from the candidate profile, resume and candidate updates above. Output the finished letter ONLY — plain text, ready to paste. No headings, no preamble, no notes, no validation report, no commentary of any kind.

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
  const system = 'You write cover letters that must pass a strict hiring-manager rubric.\n\n' + UNTRUSTED_DATA_RULE + '\n\n' + RUBRIC.replace('<OPENER>', style === 'B' ? openerB : openerA);

  const user = jobDescription
    ? untrusted('JOB POSTING', jobDescription)
    : 'No posting text was provided. Write a general cover letter from the profile and resume for a role matching the desired job title; keep every rule, and make P3 about the candidate\'s clearest differentiator instead of company-specific facts.';

  let result;
  result = await callProvider(provider, profile, system, user, true, undefined, 'cover-letter');

  return { text: deAiDashes(result.text), style };
}

// ── STATEMENT OF QUALIFICATIONS (SOQ) — narrative response for government jobs ─
// Government postings (e.g. California state jobs) require an SOQ: a NARRATIVE
// response to one or more prompts from the posting. Non-narrative (bulleted/
// listed) SOQs get the application auto-excluded, and a resume/cover letter
// cannot substitute for one. Modeled on handleCoverLetter.
async function handleGenerateSOQ(profile, jobDescription, soqPrompt) {
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';

  const system = `You are a professional career coach who writes outstanding Statements of Qualifications (SOQs) for government job applications.

${UNTRUSTED_DATA_RULE}

${profileText(profile, 'soq')}

Write a Statement of Qualifications that responds DIRECTLY to the prompt(s) below, taken from the job posting. Guidelines:
- If the prompt contains multiple numbered questions/criteria, answer EACH one in order, in the same order given — one or more paragraphs per prompt
- STRICTLY narrative prose, written in the first person. NO bullet points, NO headers, NO numbered lists, NO tables — a non-narrative SOQ gets the application automatically excluded
- Length: must fit on ONE page at size 12 font. Target 400-500 words, hard maximum 550 words
- Truthful only — use the candidate's real experience, education, and certifications from the profile/resume. NEVER invent employers, dates, or duties
- Mirror the job posting's key terminology (provided below, if any) wherever it truthfully describes the candidate's real experience
- Lead with the candidate's strongest, most directly relevant qualification for this position; explicitly connect each experience described to the position's duties
- Output PLAIN TEXT only: no markdown formatting, no salutation or signature block ("Dear..." / "Sincerely..."), and no title line ("Statement of Qualifications") — the PDF template adds the title`;

  const parts = [`SOQ prompt(s)/criteria from the posting:\n${untrusted('SOQ PROMPT', soqPrompt)}`];
  if (jobDescription) parts.push(`Job posting (for terminology/context):\n${untrusted('JOB POSTING', jobDescription)}`);
  const user = parts.join('\n\n');

  let result;
  result = await callProvider(provider, profile, system, user, true, undefined, 'soq');

  const text = deAiDashes((result.text || '').replace(/```[a-z]*\n?/gi, '').trim());
  if (!text) throw new Error('SOQ came back empty. Try again.');
  return { text };
}

// ── FOLLOW-UP EMAIL ────────────────────────────────────────────────────────────
async function handleGenerateFollowup(profile, application) {
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';
  const daysSince = application.daysSince || '';
  const company   = application.company   || 'the company';
  const jobTitle  = application.jobTitle  || 'the position';
  const dateApplied = application.date    || '';

  const system = `You are a professional job application assistant writing a follow-up email.

${UNTRUSTED_DATA_RULE}

${profileText(profile, 'email')}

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

  const user = `Write a follow-up email for this application (the record was saved from the posting page):
${untrusted('APPLICATION RECORD', `- Company: ${company}
- Role: ${jobTitle}
- Applied: ${dateApplied}${daysSince ? ` (${daysSince} days ago)` : ''}
- Notes: ${application.notes || 'none'}`)}`;

  let result;
  result = await callProvider(provider, profile, system, user, true, null, 'followup');

  try {
    const parsed = parseJSON(result.text);
    return { subject: parsed.subject, body: deAiDashes(parsed.body) };
  } catch (_) {
    throw new Error('Could not generate follow-up. Try again.');
  }
}

// ── GENERATE EMAIL ────────────────────────────────────────────────────────────
async function handleGenerateEmail(profile, jobDescription, recipientEmail) {
  const provider = profile.qualityProvider || profile.aiProvider || 'gemini';

  const system = `You are a professional job application writer.

${UNTRUSTED_DATA_RULE}

${profileText(profile, 'email')}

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
    ? `Write a job application email for this role:\n\n${untrusted('JOB POSTING', jobDescription)}`
    : `Write a general job application email for a ${profile.jobTitle || 'relevant'} position.`;

  let result;
  result = await callProvider(provider, profile, system, user, true, undefined, 'email');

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
