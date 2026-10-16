// latex-guard.js — validate, repair and escape LaTeX before it reaches a compiler.
//
// Loadable from both worlds:
//   service worker  →  importScripts('latex-guard.js')
//   extension pages →  <script src="latex-guard.js"></script>
//
// Two very different jobs, for the two very different ways this extension makes
// a .tex file:
//
//   Path A  plain text (cover letter, SOQ) inserted into a fixed template.
//           Here WE own the document, so escaping the inserted text is the
//           whole job — escapeText() below.
//
//   Path B  the model writes or edits the ENTIRE document, preamble included.
//           Escaping is meaningless here: the model is supplying the markup,
//           not text going into ours. What breaks is macros — the model emits
//           \resumeSubheading from a template it half-remembers and never
//           defines it, and pdflatex answers "! Undefined control sequence".
//           validate() and repair() below are for that.
//
// Measured, not assumed. Against real pdflatex:
//   Johnson & Johnson  →  ! Misplaced alignment tab character &.
//   Grade #1           →  ! You can't use `macro parameter character #'...
//   dwell_time, $400   →  ! Missing $ inserted.
//   20%                →  compiles, silently eats the rest of the line
//   ≥ → ✓              →  ! LaTeX Error: Unicode character ≥ (U+2265)
//   " " — …            →  compile fine under modern pdflatex
//   \undefinedMacro    →  ! Undefined control sequence.   ← Path B's failure

(() => {
  if (globalThis.JafLatex) return;

  // ══ Escaping (Path A) ═══════════════════════════════════════════════════

  // Characters that are punctuation to a human and syntax to TeX.
  const SPECIALS = /([&%$#_{}])/g;

  // Unicode the model reaches for constantly. Anything mapped here is
  // rewritten; anything unmapped and non-Latin-1 is dropped rather than handed
  // to pdflatex, because "Unicode character not set up" is a worse outcome than
  // a missing glyph.
  const UNICODE_MAP = {
    // quotes and dashes — these DO compile, but normalizing keeps the source
    // copy-pasteable and consistent
    '‘': "`",  '’': "'",   '‚': "'",
    '“': "``", '”': "''",  '„': "``",
    '–': '--', '—': '---', '−': '-',
    '…': '\\ldots{}',
    ' ': ' ',  ' ': ' ',   ' ': ' ', '​': '',
    '﻿': '',   '­': '',
    // these genuinely fail to compile
    '≥': '$\\geq$',   '≤': '$\\leq$',   '≠': '$\\neq$',
    '×': '$\\times$', '÷': '$\\div$',   '±': '$\\pm$',
    '≈': '$\\approx$','∞': '$\\infty$',
    '→': '$\\rightarrow$', '←': '$\\leftarrow$',
    '↔': '$\\leftrightarrow$', '⇒': '$\\Rightarrow$',
    '•': '\\textbullet{}', '·': '\\textperiodcentered{}',
    '✓': '\\checkmark{}',  '✔': '\\checkmark{}',
    '✗': 'x', '✘': 'x',
    '′': "'", '″': "''",
    '°': '\\textdegree{}',
    '€': '\\texteuro{}', '£': '\\pounds{}', '¥': '\\textyen{}',
    '™': '\\texttrademark{}', '®': '\\textregistered{}',
    '©': '\\copyright{}',
    '‑': '-', '‒': '--', '―': '---',
    '`': '`'
  };

  // Latin-1 letters pdflatex handles once fontenc is loaded (café, Zürich).
  const LATIN_OK = /[À-ÿ]/;

  function normalizeUnicode(text) {
    let out = String(text == null ? '' : text);
    for (const [from, to] of Object.entries(UNICODE_MAP)) {
      out = out.split(from).join(to);
    }
    // Whatever is left above ASCII and not an accented Latin letter would abort
    // the compile, so drop it here where we can say so, rather than there.
    return out.replace(/[^\x00-\x7F]/g, (ch) => (LATIN_OK.test(ch) ? ch : ''));
  }

  // For plain text going INTO our own template.
  //
  // Order is the whole trick, and getting it wrong fails silently. The Unicode
  // map emits real LaTeX ($\geq$, \ldots{}), so running it BEFORE the
  // special-character pass means that pass escapes the commands it just
  // produced, and you ship "\$\textbackslash{}geq\$" to the compiler. Escape
  // the user's characters first, THEN substitute Unicode, whose output must be
  // left alone.
  const BS = '\u0001JAFBS\u0001';   // sentinel: park backslashes out of reach

  function escapeText(text) {
    return String(text == null ? '' : text)
      .split('\\').join(BS)                       // 1. park literal backslashes
      .replace(SPECIALS, '\\$1')                  // 2. & % $ # _ { }
      .replace(/~/g, '\\textasciitilde{}')
      .replace(/\^/g, '\\textasciicircum{}')
      .split(BS).join('\\textbackslash{}')        // 3. restore, now safe
      .replace(/[^\x00-\x7F]/g, (ch) =>           // 4. Unicode LAST
        Object.hasOwn(UNICODE_MAP, ch) ? UNICODE_MAP[ch]
        : LATIN_OK.test(ch) ? ch : '');
  }

  // Report what escapeText() would have to change. Used to tell the user which
  // characters in their content were unsafe, rather than just that some were.
  function findUnsafe(text) {
    const raw = String(text == null ? '' : text);
    const found = { specials: new Set(), unicode: new Set(), dropped: new Set() };
    for (const ch of raw) {
      if ('&%$#_{}~^\\'.includes(ch)) found.specials.add(ch);
      else if (ch.charCodeAt(0) > 127) {
        if (Object.hasOwn(UNICODE_MAP, ch)) found.unicode.add(ch);
        else if (!LATIN_OK.test(ch)) found.dropped.add(ch);
      }
    }
    return {
      specials: [...found.specials],
      unicode: [...found.unicode],
      dropped: [...found.dropped],
      any: found.specials.size + found.unicode.size + found.dropped.size > 0
    };
  }

  // ══ Validation (Path B) ═════════════════════════════════════════════════

  // Strip what must not be scanned for macros: comments (an unescaped %
  // to end of line) and verbatim blocks.
  function stripNonCode(source) {
    return source
      .replace(/\\begin\{(verbatim|lstlisting|minted)\}[\s\S]*?\\end\{\1\}/g, '')
      .replace(/(^|[^\\])%.*$/gm, '$1');
  }

  // Macros a document defines for itself. Missing one of these forms only
  // costs a false positive, which the caller treats as advisory, never as a
  // reason to block a compile that would have worked.
  function definedMacros(source) {
    const defined = new Set();
    const add = (name) => { if (name) defined.add(name); };

    const patterns = [
      /\\(?:new|renew|provide)command\*?\s*\{\s*\\([a-zA-Z@]+)\s*\}/g,
      /\\(?:new|renew|provide)command\*?\s*\\([a-zA-Z@]+)/g,
      /\\DeclareRobustCommand\*?\s*\{?\s*\\([a-zA-Z@]+)/g,
      /\\(?:e?def|gdef|xdef|let)\s*\\([a-zA-Z@]+)/g,
      /\\newlength\s*\{?\s*\\([a-zA-Z@]+)/g,
      /\\(?:newsavebox|newbox)\s*\{?\s*\\([a-zA-Z@]+)/g,
      /\\DeclareMathOperator\*?\s*\{\s*\\([a-zA-Z@]+)/g
    ];
    for (const re of patterns) {
      let m; while ((m = re.exec(source))) add(m[1]);
    }
    // \newenvironment{foo} defines \foo and \endfoo
    let m;
    const envRe = /\\(?:new|renew)environment\*?\s*\{\s*([a-zA-Z@]+)\s*\}/g;
    while ((m = envRe.exec(source))) { add(m[1]); add('end' + m[1]); }
    // \newcounter{foo} defines \thefoo, \newif\iffoo defines \foo{true,false}
    const cntRe = /\\newcounter\s*\{\s*([a-zA-Z@]+)\s*\}/g;
    while ((m = cntRe.exec(source))) { add('the' + m[1]); add('c@' + m[1]); }
    const ifRe = /\\newif\s*\\if([a-zA-Z@]+)/g;
    while ((m = ifRe.exec(source))) { add('if' + m[1]); add(m[1] + 'true'); add(m[1] + 'false'); }

    return defined;
  }

  // LaTeX2e core plus the packages a resume realistically loads. Not
  // exhaustive — it does not need to be, because an unknown name here produces
  // an advisory note, not a blocked compile.
  const KNOWN = new Set(`
documentclass usepackage RequirePackage begin end newcommand renewcommand providecommand
newenvironment renewenvironment DeclareRobustCommand DeclareMathOperator def edef gdef xdef let
newcounter newlength newif newsavebox newbox setlength addtolength setcounter addtocounter
stepcounter refstepcounter value the arabic roman Roman alph Alph fnsymbol
textbf textit textsl textsc textrm textsf texttt textmd textup textnormal emph underline
bf it sl sc rm sf tt normalfont bfseries itshape scshape ttfamily sffamily rmfamily mdseries upshape
tiny scriptsize footnotesize small normalsize large Large LARGE huge Huge
section subsection subsubsection paragraph subparagraph part chapter
title author date maketitle thanks and
item items itemize enumerate description list trivlist
label ref pageref cite bibitem bibliography bibliographystyle nocite
footnote footnotemark footnotetext marginpar
hspace vspace hfill vfill hskip vskip quad qquad enspace thinspace negthinspace
smallskip medskip bigskip par newline linebreak nolinebreak newpage clearpage cleardoublepage
pagebreak nopagebreak samepage noindent indent parbox makebox framebox raisebox rule
centering raggedright raggedleft center flushleft flushright
textwidth textheight linewidth columnwidth paperwidth paperheight
topmargin oddsidemargin evensidemargin headheight headsep footskip parindent parskip baselineskip
today pagestyle thispagestyle pagenumbering pagecolor
tableofcontents listoffigures listoftables appendix
includegraphics graphicspath scalebox resizebox rotatebox reflectbox
color textcolor colorbox fcolorbox definecolor pagecolor normalcolor
href url nolinkurl hyperref hypersetup phantomsection autoref nameref
texorpdfstring pdfbookmark bookmark
setlist setlistdepth newlist renewlist restartlist
titleformat titlespacing titlerule titleline titlelabel
geometry newgeometry restoregeometry
textbackslash textasciitilde textasciicircum textbar textless textgreater
textquotesingle textquotedblleft textquotedblright textbullet textperiodcentered
textdegree textregistered texttrademark textcopyright copyright pounds texteuro textyen
ldots dots cdots vdots ddots checkmark dag ddag S P
LaTeX TeX LaTeXe
frac sqrt sum prod int lim inf sup min max log ln exp sin cos tan
geq leq neq approx times div pm mp infty rightarrow leftarrow leftrightarrow Rightarrow
alpha beta gamma delta epsilon theta lambda mu pi sigma phi omega
mbox mathbf mathit mathrm mathsf mathtt mathcal ensuremath text
hrule hline cline multicolumn multirow tabular tabularx array arraystretch
toprule midrule bottomrule
verb verbatim texttt
input include includeonly
if else fi ifnum ifx ifdim ifcase or relax expandafter csname endcsname
protect string meaning show
sloppy fussy raggedbottom flushbottom
allowbreak break penalty
uppercase lowercase MakeUppercase MakeLowercase
stretch fill
addcontentsline addtocontents
bigskipamount medskipamount smallskipamount
c u v H t d b r k acute grave ddot tilde bar hat check breve
aa AA o O l L ss ae AE oe OE
kern hbox vbox
`.trim().split(/\s+/));

  // Macro families from the LaTeX resume templates that dominate the model's
  // training data. When the model uses these without a preamble, we can supply
  // the preamble instead of failing — see repair().
  const TEMPLATE_MACROS = {
    // Jake Gutierrez's template, by far the most common
    resumeItem: true, resumeSubheading: true, resumeSubSubheading: true,
    resumeProjectHeading: true, resumeSubItem: true,
    resumeSubHeadingListStart: true, resumeSubHeadingListEnd: true,
    resumeItemListStart: true, resumeItemListEnd: true,
    // Deedy / AltaCV / sb2nov variants
    runsubsection: true, descript: true, location: true,
    cvsection: true, cvevent: true, cvachievement: true,
    resumeheading: true, resumeentry: true
  };

  const TEMPLATE_PREAMBLE = String.raw`
% -- Injected by AI Job Application Filler ---------------------------------
% The generated resume used standard resume-template macros without defining
% them, which pdflatex reports as "! Undefined control sequence".
%
% The heading macros here are deliberately list-free. The canonical versions
% begin with \item, which aborts with "Something's wrong -- perhaps a missing
% \item" whenever the model emits a heading without also emitting the
% surrounding list, which is exactly the situation auto-repair exists for.
% Bullets still go through a real itemize.
\providecommand{\resumeHeadingRow}[2]{%
  \noindent\begin{tabular*}{\textwidth}{@{}l@{\extracolsep{\fill}}r@{}}
    #1 & #2
  \end{tabular*}\par}
\providecommand{\resumeSubheading}[4]{%
  \vspace{4pt}\resumeHeadingRow{\textbf{#1}}{#2}%
  \resumeHeadingRow{\textit{\small#3}}{\textit{\small#4}}}
\providecommand{\resumeSubSubheading}[2]{%
  \resumeHeadingRow{\textit{\small#1}}{\textit{\small#2}}}
\providecommand{\resumeProjectHeading}[2]{\resumeHeadingRow{\small#1}{#2}}
\providecommand{\resumeItem}[1]{\item\small{#1}}
\providecommand{\resumeSubItem}[1]{\item\small{#1}}
\providecommand{\resumeSubHeadingListStart}{\begingroup}
\providecommand{\resumeSubHeadingListEnd}{\endgroup}
\providecommand{\resumeItemListStart}{\begin{itemize}[leftmargin=0.15in,topsep=2pt,itemsep=1pt]}
\providecommand{\resumeItemListEnd}{\end{itemize}}
% --------------------------------------------------------------------------
`;

  // Contact-line icon macros. The model reaches for these constantly on the
  // header line of a resume and almost never loads the package that defines
  // them, which is how "\small \phone{} 559-..." reaches pdflatex as an
  // undefined control sequence.
  //
  // Deliberately defined as ZERO-argument no-ops. \phone{} then expands to an
  // empty group and vanishes, while \phone{559-0950} still prints the number,
  // because the braces are just a group. Defining them to take an argument
  // would silently eat the phone number instead of the icon.
  const ICON_MACROS = [
    // moderncv / marvosym field-and-symbol names
    'phone', 'mobile', 'fax', 'email', 'homepage', 'social', 'address',
    'telephone', 'Telefon', 'Mobilefone', 'Email', 'Letter', 'Envelope',
    'MVAt', 'Neutral', 'Pointinghand', 'Info',
    // fontawesome / fontawesome5
    'faPhone', 'faPhoneSquare', 'faMobile', 'faEnvelope', 'faEnvelopeO',
    'faEnvelopeSquare', 'faAt', 'faHome', 'faMapMarker', 'faMapMarkerAlt',
    'faGlobe', 'faLink', 'faLinkedin', 'faLinkedinIn', 'faLinkedinSquare',
    'faGithub', 'faGithubSquare', 'faTwitter', 'faGitlab', 'faUser',
    'faBriefcase', 'faGraduationCap', 'faCode', 'faDatabase', 'faCertificate',
    'faCalendar', 'faBuilding', 'faExternalLink', 'faIcon',
    // academicons
    'aiOrcid', 'aiGoogleScholar'
  ];

  const ICON_SET = new Set(ICON_MACROS);

  // Remove icon commands from the document body. pdfLaTeX icon fonts carry no
  // Unicode mapping, so every icon extracts as a junk character (# ï § ¶ ...)
  // in the text an ATS reads. Icons carry no content, so dropping them never
  // loses information. The preamble is left alone: an unused \usepackage is
  // harmless, and moderncv-style \phone{...} definitions live there.
  //
  //   \faPhone\ 559-...      -> 559-...         (icon + its control space)
  //   \faEnvelope{} x@y.com  -> " x@y.com"
  //   \faIcon[regular]{envelope}~x -> x
  //   \phone{} 559-...       -> " 559-..."      (empty group = icon use)
  //   \phone{559-...}        -> unchanged       (wraps content; latex-guard's
  //                                              no-op definition prints it)
  const LOWER_FIELD_ICONS = ICON_MACROS.filter(n => /^[a-z]+$/.test(n));
  const SYMBOL_ICONS = ICON_MACROS.filter(n => !/^[a-z]+$/.test(n) && n !== 'faIcon');

  function stripIcons(source) {
    const text = String(source || '');
    const m = /\\begin\s*\{\s*document\s*\}/.exec(text);
    if (!m) return text;
    const head = text.slice(0, m.index + m[0].length);
    let body = text.slice(m.index + m[0].length);
    const tail = '(?:\\s*\\{\\s*\\})?(?:\\\\ |~)?';

    // \faIcon takes the icon name as an argument.
    body = body.replace(new RegExp('\\\\faIcon\\*?(?:\\[[^\\]]*\\])?\\s*\\{[^{}]*\\}(?:\\\\ |~)?', 'g'), '');
    // Any other \fa... command (fontawesome 4/5/6/7), plus the known symbol names.
    body = body.replace(new RegExp('\\\\fa[A-Z][A-Za-z]*\\*?(?:\\[[^\\]]*\\])?' + tail, 'g'), '');
    body = body.replace(new RegExp('\\\\(?:' + SYMBOL_ICONS.join('|') + ')(?![A-Za-z])' + tail, 'g'), '');
    // Lower-case field names only when used as a bare icon, never when wrapping content.
    body = body.replace(new RegExp('\\\\(?:' + LOWER_FIELD_ICONS.join('|') + ')(?![A-Za-z])(?:\\s*\\{\\s*\\}(?:\\\\ |~)?|(?:\\\\ |~)|(?=\\s*[^\\s{\\[]))', 'g'), '');
    return head + body;
  }

  // Packages that must be present for the injected preamble to work.
  const REPAIR_PACKAGES = ['enumitem', 'array'];

  function usedMacros(source) {
    const used = new Map();          // name -> 1-based line number of first use
    const lines = source.split('\n');
    lines.forEach((line, index) => {
      const re = /\\([a-zA-Z@]+)/g;
      let m;
      while ((m = re.exec(line))) {
        if (!used.has(m[1])) used.set(m[1], index + 1);
      }
    });
    return used;
  }

  // Rough brace balance, ignoring \{ and \}. Catches the model truncating
  // mid-document, which otherwise produces a baffling error at \end{document}.
  function braceBalance(source) {
    let depth = 0;
    for (let i = 0; i < source.length; i++) {
      if (source[i] === '\\') { i++; continue; }
      if (source[i] === '{') depth++;
      else if (source[i] === '}') depth--;
      if (depth < 0) return depth;
    }
    return depth;
  }

  function validate(source) {
    const text = String(source || '');
    const errors = [];
    const warnings = [];

    // Structural checks. These are unambiguous, so they DO block the compile —
    // sending this to the service could only waste a round trip.
    if (!/\\documentclass/.test(text)) {
      errors.push('The generated resume has no \\documentclass line, so it is not a complete LaTeX document.');
    }
    if (!/\\begin\s*\{\s*document\s*\}/.test(text)) {
      errors.push('The generated resume has no \\begin{document}.');
    }
    if (!/\\end\s*\{\s*document\s*\}/.test(text)) {
      errors.push('The generated resume has no \\end{document} — the output was probably cut off.');
    }
    if (/^\s*```/m.test(text)) {
      errors.push('The generated resume still contains markdown code fences (```).');
    }

    const balance = braceBalance(text);
    if (balance !== 0) {
      errors.push(balance > 0
        ? `The generated resume has ${balance} unclosed { brace(s).`
        : `The generated resume has ${-balance} unmatched } brace(s).`);
    }

    // Macro checks. Advisory by design: the known-command list is not
    // exhaustive, and blocking a compile that would have succeeded is a worse
    // failure than letting pdflatex have the last word.
    const code = stripNonCode(text);
    const defined = definedMacros(code);
    const used = usedMacros(code);

    const undefinedMacros = [];
    for (const [name, line] of used) {
      if (KNOWN.has(name) || defined.has(name)) continue;
      // \usepackage{foo} makes foo's commands available and we cannot know
      // them, so a document loading unusual packages gets the benefit of doubt
      // for anything that is not a known template macro.
      undefinedMacros.push({
        name, line,
        template: Boolean(TEMPLATE_MACROS[name]),
        icon: ICON_SET.has(name)
      });
    }

    const repairable = undefinedMacros.filter(m => m.template || m.icon);
    const unknown = undefinedMacros.filter(m => !m.template && !m.icon);

    if (repairable.length) {
      warnings.push(`Uses ${repairable.length} resume-template macro(s) without defining them: ${repairable.map(m => '\\' + m.name).join(', ')}. These can be auto-defined.`);
    }
    if (unknown.length) {
      warnings.push(`Uses ${unknown.length} command(s) this checker does not recognise: ${unknown.slice(0, 8).map(m => `\\${m.name} (line ${m.line})`).join(', ')}.`);
    }

    return {
      ok: errors.length === 0,
      errors,
      warnings,
      undefinedMacros,
      repairable,
      unknown,
      canRepair: repairable.length > 0
    };
  }

  // Insert the missing definitions immediately before \begin{document}, plus
  // any package they depend on. \providecommand, so a document that DOES define
  // its own versions keeps them.
  function repair(source) {
    const text = String(source || '');
    const check = validate(text);
    if (!check.canRepair) return { source: text, repaired: false, added: [] };

    const needsTemplate = check.repairable.some(m => m.template);
    const neededIcons = check.repairable.filter(m => m.icon).map(m => m.name);

    let block = '';
    if (needsTemplate) {
      const missingPackages = REPAIR_PACKAGES.filter(
        p => !new RegExp(`\\\\usepackage(\\[[^\\]]*\\])?\\{[^}]*\\b${p}\\b`).test(text)
      );
      if (missingPackages.length) block += missingPackages.map(p => `\\usepackage{${p}}`).join('\n') + '\n';
      block += TEMPLATE_PREAMBLE;
    }
    if (neededIcons.length) block += iconBlock(neededIcons);

    if (!block) return { source: text, repaired: false, added: [] };

    const beginDoc = text.match(/\\begin\s*\{\s*document\s*\}/);
    if (!beginDoc) return { source: text, repaired: false, added: [] };

    return {
      source: text.slice(0, beginDoc.index) + block + '\n' + text.slice(beginDoc.index),
      repaired: true,
      added: check.repairable.map(m => '\\' + m.name),
      icons: neededIcons.map(n => '\\' + n),
      packages: needsTemplate
        ? REPAIR_PACKAGES.filter(p => !new RegExp(`\\\\usepackage(\\[[^\\]]*\\])?\\{[^}]*\\b${p}\\b`).test(text))
        : []
    };
  }

  function iconBlock(names) {
    return '\n% -- Injected: icon macros used without their package ----------------------\n'
      + '% Zero-argument no-ops on purpose: \\phone{} disappears, \\phone{559-0950}\n'
      + '% still prints the number. Taking an argument would eat the number.\n'
      + [...new Set(names)].map(n => `\\providecommand{\\${n}}{}`).join('\n')
      + '\n% --------------------------------------------------------------------------\n';
  }

  // Last resort, driven by what the compiler actually said rather than by a
  // guess. When a compile fails on "! Undefined control sequence" naming a
  // macro that nothing in the document defines, define it as an empty no-op
  // and try once more. Any command the model invented was decorative by
  // definition — it carried no content, because nothing defined it to.
  //
  // This is what makes the guard closed rather than open: it no longer needs
  // to have heard of a macro in advance to survive it.
  function repairFromLog(source, log) {
    const text = String(source || '');
    const blocks = parseLog(log);
    const names = new Set();

    for (const block of blocks) {
      if (!/Undefined control sequence/i.test(block.headline)) continue;
      // The last one is the culprit; the rest of the line is what already
      // succeeded. Collect them all anyway and let the defined-check filter,
      // so a line with two unknown macros needs one round, not two.
      macrosIn(block.context).forEach(n => names.add(n));
      const culprit = offendingMacro(block.context);
      if (culprit) names.add(culprit);
    }
    if (!names.size) return { source: text, repaired: false, added: [] };

    const defined = definedMacros(stripNonCode(text));
    const missing = [...names].filter(n => !defined.has(n));
    if (!missing.length) return { source: text, repaired: false, added: [] };

    const beginDoc = text.match(/\\begin\s*\{\s*document\s*\}/);
    if (!beginDoc) return { source: text, repaired: false, added: [] };

    const block = '\n% -- Injected after a failed compile ---------------------------------------\n'
      + '% pdflatex reported these as undefined. Defined as empty so the document\n'
      + '% compiles; any braced content after them still prints.\n'
      + missing.map(n => `\\providecommand{\\${n}}{}`).join('\n')
      + '\n% --------------------------------------------------------------------------\n';

    return {
      source: text.slice(0, beginDoc.index) + block + '\n' + text.slice(beginDoc.index),
      repaired: true,
      added: missing.map(n => '\\' + n)
    };
  }

  // ══ Compiler log parsing ════════════════════════════════════════════════

  // The bug this whole module exists around: the previous code matched
  // /^!.*$/m, which captures "! Undefined control sequence." and throws away
  // the next lines — where the line number and the offending command live.
  // pdflatex prints the diagnosis AFTER the headline:
  //
  //   ! Undefined control sequence.
  //   l.7 \resumeSubheading
  //
  // So an error is a block, never a line.
  function parseLog(log) {
    const text = String(log || '');
    const lines = text.split('\n');
    const blocks = [];

    for (let i = 0; i < lines.length; i++) {
      if (!/^!/.test(lines[i])) continue;
      const block = [lines[i]];
      // Take following lines until the next error or a blank run; stop just
      // after the l.NN line, which is the part that names the location.
      for (let j = i + 1; j < lines.length && block.length < 12; j++) {
        const line = lines[j];
        if (/^!/.test(line)) break;
        block.push(line);
        if (/^l\.\d+/.test(line)) break;
      }
      const joined = block.join('\n');
      const lineNo = joined.match(/^l\.(\d+)/m);
      const macro = joined.match(/^l\.\d+\s*(.*)$/m);
      blocks.push({
        headline: lines[i].trim(),
        detail: joined.replace(/\s+$/, ''),
        line: lineNo ? Number(lineNo[1]) : null,
        context: macro ? macro[1].trim() : ''
      });
      i += block.length - 1;
    }
    return blocks;
  }

  // TeX splits the "l.NN" context line exactly AT the token it choked on, so
  // the offending macro is the LAST control sequence in that string, never the
  // first. Reading the first is how "\small \phone" gets blamed on \small,
  // which is defined, so the repair finds nothing to do and the retry gives up.
  function offendingMacro(context) {
    const matches = String(context || '').match(/\\[a-zA-Z@]+/g);
    return matches ? matches[matches.length - 1].slice(1) : '';
  }

  // Every control sequence in the context, so a repair pass can consider all
  // of them rather than betting on one.
  function macrosIn(context) {
    return [...new Set((String(context || '').match(/\\[a-zA-Z@]+/g) || []).map(m => m.slice(1)))];
  }

  // A one-line summary that actually says something, for a toast.
  function summarize(blocks) {
    if (!blocks.length) return '';
    const first = blocks[0];
    const where = first.line ? ` at line ${first.line}` : '';
    if (/Undefined control sequence/i.test(first.headline)) {
      const culprit = offendingMacro(first.context);
      if (culprit) return `Undefined command \\${culprit}${where}`;
    }
    const what = first.context ? `: ${first.context}` : '';
    return `${first.headline}${where}${what}`;
  }

  // Pull the offending source lines out of the .tex so the user can see the
  // actual content that broke, not just a line number.
  function excerpt(source, lineNo, radius = 2) {
    if (!lineNo) return '';
    const lines = String(source || '').split('\n');
    const from = Math.max(0, lineNo - 1 - radius);
    const to = Math.min(lines.length, lineNo + radius);
    return lines.slice(from, to)
      .map((line, i) => {
        const n = from + i + 1;
        return `${n === lineNo ? '>' : ' '} ${String(n).padStart(4)} | ${line}`;
      })
      .join('\n');
  }

  globalThis.JafLatex = {
    escapeText, normalizeUnicode, findUnsafe,
    validate, repair, repairFromLog, parseLog, summarize, excerpt, stripIcons,
    offendingMacro, macrosIn,
    UNICODE_MAP, TEMPLATE_MACROS, ICON_MACROS, KNOWN
  };
})();
