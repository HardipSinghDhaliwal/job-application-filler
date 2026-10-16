// resume-check.js — the Resume check report, computed in code (no AI calls).
//
// Loadable from both worlds, like latex-guard.js:
//   service worker  →  importScripts('resume-check.js')
//   extension pages →  <script src="resume-check.js"></script>
//   node tests      →  require('./resume-check.js')
//
// Works on the tailored LaTeX source (structure: sections, roles, bullets,
// skills) and, for the ATS check, on the text pdf.js extracts from the
// compiled PDF — the same text an applicant tracking system reads.
//
// The report is for the candidate only. Nothing here writes to the resume.

(() => {
  if (globalThis.JafCheck) return;

  // ── LaTeX → plain text ────────────────────────────────────────────────────
  function stripComments(src) {
    return String(src || '').split('\n').map(line => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\') { i++; continue; }
        if (line[i] === '%') return line.slice(0, i);
      }
      return line;
    }).join('\n');
  }

  // Read one balanced {...} group starting at src[i] === '{'. Returns [inner, endIndex].
  function readGroup(src, i) {
    if (src[i] !== '{') return [null, i];
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === '\\') { j++; continue; }
      if (src[j] === '{') depth++;
      else if (src[j] === '}') { depth--; if (depth === 0) return [src.slice(i + 1, j), j + 1]; }
    }
    return [src.slice(i + 1), src.length];
  }

  function latexToText(s) {
    let t = stripComments(s);
    // \href{url}{text} -> text
    t = t.replace(/\\href\s*\{[^{}]*\}\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, '$1');
    t = t.replace(/\\url\s*\{([^{}]*)\}/g, '$1');
    t = t.replace(/\$\\mid\$|\\textbar\b\s*(\{\})?/g, '|');
    t = t.replace(/\$\\bullet\$|\\textbullet\b\s*(\{\})?/g, '•');
    t = t.replace(/\$\\sim\$|\\textasciitilde\b\s*(\{\})?|\\~\{\}/g, '~');
    // Environments and layout commands carry no text; drop them with their arguments.
    t = t.replace(/\\(?:begin|end)\s*\{[^{}]*\}(?:\s*\[[^\]]*\])?/g, '\n');
    t = t.replace(/\\textcolor\s*\{[^{}]*\}\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, '$1');
    t = t.replace(/\\(?:vspace|hspace|vskip|hskip|addvspace|setlength|color|rule|titlerule|includegraphics|label|pagestyle|thispagestyle|fontsize|setlist)\*?\s*(?:\[[^\]]*\])?(?:\s*\{[^{}]*\})*/g, ' ');
    t = t.replace(/\\([&%$#_{}])/g, '$1');
    t = t.replace(/---/g, '—').replace(/--/g, '–');
    t = t.replace(/(^|[^\\])~/g, '$1 ');
    t = t.replace(/\\\\(\[[^\]]*\])?/g, '\n');
    // Formatting commands with one argument: keep the argument.
    for (let k = 0; k < 3; k++) {
      t = t.replace(/\\(?:textbf|textit|emph|underline|textsc|textrm|textsf|texttt|mbox|small|large|Large|scshape|bfseries|itshape)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, '$1');
    }
    t = t.replace(/\\[a-zA-Z@]+\*?(\[[^\]]*\])?/g, ' ');
    t = t.replace(/[{}$]/g, '');
    return t.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
  }

  // ── Structure ─────────────────────────────────────────────────────────────
  function documentBody(src) {
    const s = stripComments(src);
    const a = s.search(/\\begin\s*\{\s*document\s*\}/);
    const b = s.search(/\\end\s*\{\s*document\s*\}/);
    if (a === -1) return s;
    const start = s.indexOf('}', a) + 1;
    return s.slice(start, b === -1 ? s.length : b);
  }

  function sections(src) {
    const body = documentBody(src);
    const re = /\\section\*?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g;
    const found = [];
    let m;
    while ((m = re.exec(body))) found.push({ title: latexToText(m[1]).trim(), start: m.index, contentStart: re.lastIndex });
    found.forEach((s, i) => { s.content = body.slice(s.contentStart, i + 1 < found.length ? found[i + 1].start : body.length); });
    return { header: body.slice(0, found.length ? found[0].start : body.length), list: found };
  }

  const isKind = {
    summary:    t => /summary|profile|objective/i.test(t),
    experience: t => /experience|employment|work history/i.test(t),
    projects:   t => /project/i.test(t),
    skills:     t => /skill|competenc/i.test(t),
    education:  t => /education/i.test(t),
  };

  function bulletsIn(content) {
    const out = [];
    // \resumeItem{...}
    const itemRe = /\\resume(?:Sub)?Item\s*\{/g;   // not \resumeItemListStart/End
    let im;
    while ((im = itemRe.exec(content))) {
      const [inner, end] = readGroup(content, itemRe.lastIndex - 1);
      if (inner != null) out.push(latexToText(inner));
      itemRe.lastIndex = Math.max(end, itemRe.lastIndex);
    }
    // \item ... up to the next \item or \end{itemize}
    const re = /\\item(?![a-zA-Z])\s*((?:.|\n)*?)(?=\\item(?![a-zA-Z])|\\end\s*\{\s*(?:itemize|enumerate)\s*\}|\\resumeItemListEnd|$)/g;
    let m;
    while ((m = re.exec(content))) {
      const text = latexToText(m[1]);
      if (text) out.push(text);
    }
    return out.filter(Boolean);
  }

  const DATE_RE = /\b(?:19|20)\d{2}\b|present|current/i;

  // Role headers: "\textbf{Name} \hfill Dates\\" (this template) or
  // \resumeSubheading{..}{..}{..}{..} (Jake's template).
  function rolesIn(content) {
    const roles = [];
    const re = /\\textbf\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\\hfill\s*([^\n]*?)\\\\/g;
    let m;
    while ((m = re.exec(content))) {
      roles.push({ header: latexToText(m[1]), dates: latexToText(m[2]).trim(), at: m.index });
    }
    let i = 0;
    while ((i = content.indexOf('\\resumeSubheading', i)) !== -1) {
      let j = content.indexOf('{', i);
      const args = [];
      for (let k = 0; k < 4 && j !== -1; k++) {
        const [inner, end] = readGroup(content, j);
        args.push(latexToText(inner || ''));
        j = content.indexOf('{', end);
        if (j !== -1 && content.slice(end, j).trim()) break;
      }
      roles.push({ header: args[0] || '', dates: args.find(a => DATE_RE.test(a)) || '', at: i });
      i += 17;
    }
    roles.sort((a, b) => a.at - b.at);
    // Attach bullets: everything between this header and the next one.
    roles.forEach((r, k) => {
      const end = k + 1 < roles.length ? roles[k + 1].at : content.length;
      r.bullets = bulletsIn(content.slice(r.at, end));
      delete r.at;
    });
    return roles;
  }

  // Split a skills section into items. Commas inside parentheses stay put:
  // "Microsoft 365 (Teams, Intune, OneDrive)" is one skill.
  function skillsIn(content) {
    let t = latexToText(content);
    t = t.replace(/^[^\n:•]{1,60}:\s*/gm, '');          // "Programming:" row labels
    const items = [];
    let depth = 0, cur = '';
    for (const ch of t) {
      if (ch === '(') depth++;
      if (ch === ')') depth = Math.max(0, depth - 1);
      if (depth === 0 && /[,•|;\n·]/.test(ch)) { items.push(cur); cur = ''; continue; }
      cur += ch;
    }
    items.push(cur);
    return items.map(s => s.replace(/\s+/g, ' ').trim()).filter(s => s && s.length < 80);
  }

  function parse(src) {
    const { header, list } = sections(src);
    const out = { header: latexToText(header), sections: list.map(s => s.title), summary: '', roles: [], projectBullets: [], projectText: '', skills: [] };
    for (const s of list) {
      if (isKind.summary(s.title) && !out.summary) out.summary = latexToText(s.content).replace(/\s+/g, ' ').trim();
      else if (isKind.experience(s.title)) out.roles.push(...rolesIn(s.content));
      else if (isKind.projects(s.title)) {
        out.projectBullets.push(...bulletsIn(s.content));
        out.projectText += '\n' + latexToText(s.content);   // includes each project's tech-stack line
      }
      else if (isKind.skills(s.title)) out.skills.push(...skillsIn(s.content));
    }
    return out;
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  const norm = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9+#./ ]+/g, ' ').replace(/[./]+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  const STOP = new Set(['and', 'or', 'of', 'the', 'a', 'an', 'in', 'for', 'to', 'with', 'on', 'at', 'via']);

  function firstSentence(text) {
    const m = String(text || '').match(/^.*?[.!?](?=\s|$)/);
    return (m ? m[0] : String(text || '')).trim();
  }

  // Title words that don't carry the role: levels, work mode, employment type.
  const TITLE_NOISE = new Set(['i', 'ii', 'iii', 'iv', 'v', '1', '2', '3', '4', 'tier', 'level', 'remote', 'hybrid', 'onsite', 'on-site',
    'contract', 'temporary', 'temp', 'full', 'part', 'time', 'fulltime', 'parttime', 'w2', 'c2c', 'sr', 'jr', 'senior', 'junior', 'lead', 'entry']);

  function titleWords(title) {
    return norm(String(title || '').replace(/\([^)]*\)/g, ' ').replace(/[-–—/,|]/g, ' '))
      .split(' ').filter(w => w && !STOP.has(w) && !TITLE_NOISE.has(w));
  }

  // A "quantified" bullet has a figure that measures something: a percent,
  // a "+", a decimal, or a plain number that isn't a year and isn't part of a
  // product/version name ("Windows 10", "Microsoft 365", "Raspberry Pi 5").
  function isQuantified(bullet) {
    const t = String(bullet || '');
    const re = /(^|[^A-Za-z0-9])(\d[\d,]*(?:\.\d+)?)(\s*%|\+|x\b)?(?=$|[\s,.;:)!?/]|%)/g;
    let m;
    while ((m = re.exec(t))) {
      const num = m[2], suffix = m[3];
      if (suffix || /\./.test(num)) return true;
      const n = Number(num.replace(/,/g, ''));
      if (n >= 1950 && n <= 2039 && num.length === 4) continue;       // a year
      const before = t.slice(0, m.index + m[1].length).trimEnd();
      const prevWord = (before.match(/([A-Za-z][\w+.-]*)$/) || [])[1] || '';
      if (/^[A-Z]/.test(prevWord) && !/^(About|Over|Under|Nearly|Approximately|Around|Up)$/i.test(prevWord)) continue; // product/version name
      return true;
    }
    return false;
  }

  function verbStem(word) {
    let w = String(word || '').toLowerCase().replace(/[^a-z-]/g, '');
    if (w.length > 5) w = w.replace(/(ing|ed|es)$/, '');
    else w = w.replace(/(ed|s)$/, '');
    return w.replace(/e$/, '');
  }

  const WEAK_OPENERS = [/^manag/i, /^perform/i, /^responsible\b/i, /^help/i, /^worked on\b/i, /^assist(ed|ing|s)? with\b/i];

  // Numbers in the tailored resume that appear nowhere in the candidate's
  // sources (base resume, resume text, profile, resume facts).
  function numbersIn(text) {
    return (String(text || '').match(/\d+(?:\.\d+)?/g) || []).map(n => n.replace(/^0+(?=\d)/, ''));
  }
  function newNumbers(tailoredSrc, sourcesText) {
    const have = new Set(numbersIn(latexToText(stripComments(sourcesText || ''))).concat(numbersIn(sourcesText || '')));
    const body = latexToText(documentBody(tailoredSrc));
    const seen = new Set();
    const out = [];
    for (const line of body.split('\n')) {
      for (const n of numbersIn(line)) {
        if (have.has(n) || seen.has(n)) continue;
        seen.add(n);
        out.push({ number: n, context: line.trim().slice(0, 140) });
      }
    }
    return out;
  }

  // Roles in the base vs the tailored resume: removed, added, or re-dated.
  function roleDiff(baseSrc, tailoredSrc) {
    const key = r => norm(r.header);
    const base = parse(baseSrc).roles, tail = parse(tailoredSrc).roles;
    const tailBy = new Map(tail.map(r => [key(r), r]));
    const baseBy = new Map(base.map(r => [key(r), r]));
    return {
      removed: base.filter(r => !tailBy.has(key(r))).map(r => r.header),
      added: tail.filter(r => !baseBy.has(key(r))).map(r => r.header),
      dateChanged: base.filter(r => tailBy.has(key(r)) && norm(tailBy.get(key(r)).dates) !== norm(r.dates))
        .map(r => ({ role: r.header, from: r.dates, to: tailBy.get(key(r)).dates }))
    };
  }

  // ── ATS text check (on pdf.js-extracted text) ─────────────────────────────
  const OK_SYMBOLS = new Set([...'•–—‘’“”…·×©®™°']);

  function junkChars(text) {
    const t = String(text || '');
    const out = [];
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      const code = ch.codePointAt(0);
      let bad = false;
      if (code < 32 && ch !== '\n' && ch !== '\t' && ch !== '\r') bad = true;           // control
      else if (code >= 0x7f && code <= 0x9f) bad = true;                                 // DEL + C1 control
      else if (code >= 0xe000 && code <= 0xf8ff) bad = true;                             // private use (icon fonts)
      else if (code === 0xfffd) bad = true;                                              // replacement
      else if (code > 126 && !OK_SYMBOLS.has(ch)) {
        if (!/\p{L}|\p{N}/u.test(ch)) bad = true;                                        // stray symbol: § ¶ ¤ ...
        else {
          // A lone accented letter between spaces ("ï") is an icon, not a name.
          const prev = t[i - 1] || ' ', next = t[i + 1] || ' ';
          if (!/\p{L}/u.test(prev) && !/\p{L}/u.test(next)) bad = true;
        }
      }
      if (bad) out.push({ char: ch, code: 'U+' + code.toString(16).toUpperCase().padStart(4, '0'), context: t.slice(Math.max(0, i - 25), i + 25).replace(/\s+/g, ' ') });
    }
    return out;
  }

  // Contact details the extracted text must still contain, taken from the
  // base resume header (falling back to the tailored one) and the profile.
  function expectedContacts(headerText, profile = {}) {
    const src = [headerText || '', profile.email || '', profile.phone || '', profile.linkedin || '', profile.portfolio || ''].join(' ');
    const want = [];
    const email = src.match(/[\w.+-]+@[\w-]+\.[\w.]+/);
    if (email) want.push({ label: 'email', test: email[0].toLowerCase() });
    const phone = src.match(/\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/);
    if (phone) want.push({ label: 'phone', digits: phone[0].replace(/\D/g, '') });
    const li = src.match(/linkedin\.com\/in\/[\w-]+/i);
    if (li) want.push({ label: 'LinkedIn', test: li[0].toLowerCase() });
    const gh = src.match(/github\.com\/[\w-]+/i);
    if (gh) want.push({ label: 'GitHub', test: gh[0].toLowerCase() });
    return want;
  }

  function atsTextCheck(extracted, { sectionTitles = [], contacts = [] } = {}) {
    const text = String(extracted || '');
    const lower = text.toLowerCase().replace(/\s+/g, ' ');
    const digits = text.replace(/\D/g, '');
    const missingContacts = contacts.filter(c => c.digits ? !digits.includes(c.digits) : !lower.replace(/\s/g, '').includes(c.test.replace(/\s/g, ''))).map(c => c.label);
    // Section headings must come out in the same order as in the source.
    let last = -1;
    const missing = [], outOfOrder = [];
    for (const title of sectionTitles) {
      const at = lower.indexOf(title.toLowerCase().replace(/\s+/g, ' '), last + 1);
      if (at === -1) {
        if (lower.indexOf(title.toLowerCase()) === -1) missing.push(title); else outOfOrder.push(title);
        continue;
      }
      last = at;
    }
    return { junk: junkChars(text), missingContacts, sectionOrder: { missing, outOfOrder } };
  }

  // Tilde used as "approximately" in the source: a raw ~ before a number is a
  // non-breaking space (the meaning silently disappears); escaped forms
  // render a stray raised tilde.
  function tildeApproximations(src) {
    const body = documentBody(src);
    const re = /(?:^|[\s(])(\$\\sim\$|\\textasciitilde\s*(?:\{\})?|\\~\{\}|~)\s*\d[\d,.]*/g;
    return (body.match(re) || []).map(s => s.trim());
  }

  // ── Plain-text resume from the .tex ───────────────────────────────────────
  // What the AI features read instead of a PDF (a few thousand tokens fewer
  // per call). Keeps headings, role/date lines and bullets.
  function texToResumeText(src) {
    let body = documentBody(src);
    body = body.replace(/\\section\*?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, (m, t) => '\n\u0001' + latexToText(t).toUpperCase() + '\n');
    // Jake's template: \resumeSubheading{a}{b}{c}{d} -> "a | b | c | d"
    body = body.replace(/\\resume(?:Sub|SubSub|Project)?[Hh]eading\s*((?:\{(?:[^{}]|\{[^{}]*\})*\}\s*)+)/g, (m, args) =>
      '\n' + [...args.matchAll(/\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map(a => a[1].trim()).filter(Boolean).join(' | ') + '\n');
    body = body.replace(/\\(?:item|resumeItem|resumeSubItem)(?![a-zA-Z])\s*/g, '\n- ');
    body = body.replace(/\\hfill\b/g, ' | ');
    const t = latexToText(body)
      .split('\n')
      .map(l => l.replace(/\s+/g, ' ').replace(/^(\s*\|\s*)+|(\s*\|\s*)+$/g, '').trim())
      .filter(l => l && l !== '-')
      .join('\n');
    // One line per item; a blank line before each section heading.
    return t.replace(/\n?\u0001/g, '\n\n').trim();
  }

  // Which resume the extension uses everywhere: 'tex' | 'pdf' | 'none'.
  // The saved choice (Settings / popup switch) wins when that resume exists;
  // otherwise whichever one does, the .tex first.
  function resumeSourceOf(st = {}) {
    const hasTex = !!String(st.baseResumeTex || '').trim();
    const hasPdf = !!st.pdfBase64;
    if (st.resumeSource === 'pdf' && hasPdf) return 'pdf';
    if (st.resumeSource === 'tex' && hasTex) return 'tex';
    return hasTex ? 'tex' : hasPdf ? 'pdf' : 'none';
  }

  function textHash(s) {
    const str = String(s || '');
    let h = 0;
    for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    return 'h' + (h >>> 0).toString(36) + '_' + str.length;
  }

  // ── The report ────────────────────────────────────────────────────────────
  // opts: { jobTitle, questions, baseSrc, sourcesText, profile, extractedText, atsError }
  function buildReport(tailoredSrc, opts = {}) {
    const p = parse(tailoredSrc);
    const bullets = [...p.roles.flatMap(r => r.bullets), ...p.projectBullets];

    // 1. Target role named in the summary's opening line
    const opening = firstSentence(p.summary);
    let targetRole;
    if (!opts.jobTitle) targetRole = { status: 'unknown', role: '', opening };
    else {
      const words = titleWords(opts.jobTitle);
      const op = ' ' + norm(opening) + ' ';
      const hit = words.length && words.every(w => op.includes(' ' + w + ' ') || op.includes(' ' + w.replace(/s$/, '') + ' ') || op.includes(' ' + w + 's '));
      targetRole = { status: hit ? 'yes' : 'no', role: opts.jobTitle, opening };
    }

    // 2. Quantified bullets
    const quantified = bullets.filter(isQuantified);

    // 3. Skills: count + duplicates
    const seenSkill = new Map(), dupes = [];
    for (const s of p.skills) {
      const k = norm(s.replace(/\([^)]*\)/g, ''));
      if (seenSkill.has(k)) { if (!dupes.includes(seenSkill.get(k))) dupes.push(seenSkill.get(k)); }
      else seenSkill.set(k, s);
    }

    // 4. Verbs starting more than two bullets; weak openers
    const verbCount = new Map(), verbLabel = new Map();
    const weak = [];
    for (const b of bullets) {
      const first = (b.match(/^[A-Za-z-]+/) || [''])[0];
      if (!first) continue;
      const stem = verbStem(first);
      verbCount.set(stem, (verbCount.get(stem) || 0) + 1);
      if (!verbLabel.has(stem)) verbLabel.set(stem, new Set());
      verbLabel.get(stem).add(first);
      if (WEAK_OPENERS.some(r => r.test(b))) weak.push(b.split(/\s+/).slice(0, 2).join(' '));
    }
    const overused = [...verbCount].filter(([, n]) => n > 2).map(([stem, n]) => ({ verb: [...verbLabel.get(stem)].join('/'), count: n }));

    // 5. Roles missing dates (flag only, never filled in)
    const missingDates = p.roles.filter(r => !DATE_RE.test(r.dates)).map(r => r.header);

    // 6. Skills not backed by any bullet (a project's tech-stack line counts
    //    as evidence for that project). Plurals are folded: "CNNs" ~ "CNN".
    const fold = s => norm(s).split(' ').map(w => (w.length > 3 ? w.replace(/s$/, '') : w)).join(' ');
    const evidence = [...p.roles.flatMap(r => r.bullets), ...p.projectText.split('\n')].map(b => ' ' + fold(b) + ' ');
    const unbacked = [...seenSkill.values()].filter(skill => {
      const phrase = fold(skill.replace(/\([^)]*\)/g, ''));
      if (!phrase) return false;
      if (evidence.some(b => b.includes(' ' + phrase + ' '))) return false;
      const words = phrase.split(' ').filter(w => w.length > 1 && !STOP.has(w));
      return !evidence.some(b => words.length && words.every(w => b.includes(' ' + w + ' ')));
    });

    // 7. ATS text check
    let ats;
    if (opts.extractedText == null) ats = { status: 'skipped', error: opts.atsError || 'not compiled' };
    else {
      const baseHeader = opts.baseSrc ? latexToText(sections(opts.baseSrc).header) : p.header;
      const r = atsTextCheck(opts.extractedText, {
        sectionTitles: p.sections,
        contacts: expectedContacts(baseHeader, opts.profile || {})
      });
      const issues = r.junk.length || r.missingContacts.length || r.sectionOrder.missing.length || r.sectionOrder.outOfOrder.length;
      ats = { status: issues ? 'issues' : 'ok', ...r };
    }
    const tildes = tildeApproximations(tailoredSrc);

    // 9. Numbers not found in the candidate's sources
    const numbers = opts.sourcesText != null ? newNumbers(tailoredSrc, opts.sourcesText) : [];
    const roles = opts.baseSrc ? roleDiff(opts.baseSrc, tailoredSrc) : null;

    return {
      at: Date.now(),
      jobTitle: opts.jobTitle || '',
      targetRole,
      quantified: { count: quantified.length, total: bullets.length },
      skills: { count: p.skills.length, items: p.skills, duplicates: dupes, inRange: p.skills.length >= 8 && p.skills.length <= 12 },
      verbs: { overused, weak },
      missingDates,
      unbackedSkills: unbacked,
      ats, tildes,
      questions: (opts.questions || []).slice(0, 5),
      newNumbers: numbers,
      roles
    };
  }

  globalThis.JafCheck = {
    latexToText, texToResumeText, textHash, resumeSourceOf, parse, buildReport, atsTextCheck, junkChars, expectedContacts,
    roleDiff, newNumbers, isQuantified, tildeApproximations, titleWords, documentBody
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.JafCheck;
})();
