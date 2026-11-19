// "Make this my default resume" / "Restore previous default" (default-resume.js).

const test = require('node:test');
const assert = require('assert');
const D = require('../default-resume.js');
const JafCheck = require('../resume-check.js');

const OLD = '\\documentclass{article}\\begin{document}\\section{Experience} IT Support, OldCo, 2022--Present\\end{document}';
const NEW = '\\documentclass{article}\\begin{document}\\section{Experience} IT Systems Lead, NewCo, 2026--Present\\\\ IT Support, OldCo, 2022--2026\\end{document}';

test('make default: the tailored LaTeX becomes the base; the old one and its source are kept', () => {
  const textOld = JafCheck.texToResumeText(OLD);
  const st = { baseResumeTex: OLD, resumeSource: 'tex', resume: textOld, resumeTexHash: JafCheck.textHash(textOld) };
  const p = D.makeDefaultPatch(st, NEW, JafCheck, 1000);
  assert.ok(p.baseResumeTex.includes('NewCo'));
  assert.strictEqual(p.resumeSource, 'tex');
  assert.deepStrictEqual(p.baseResumePrevious, { tex: OLD, source: 'tex', at: 1000 });
  assert.ok(p.resume.includes('NewCo'), 'Resume Text follows the .tex it was generated from');
});

test('make default from an uploaded-PDF setup: switches to LaTeX, remembers PDF; typed Resume Text is left alone', () => {
  const st = { baseResumeTex: '', resumeSource: 'pdf', resume: 'My own typed resume text', resumeTexHash: 'something-else' };
  const p = D.makeDefaultPatch(st, NEW, JafCheck);
  assert.strictEqual(p.resumeSource, 'tex');
  assert.strictEqual(p.baseResumePrevious.source, 'pdf');
  assert.ok(!('resume' in p), 'your own Resume Text is not overwritten');
});

test('restore puts the previous default and source back', () => {
  const st = { baseResumeTex: NEW, resumeSource: 'tex', baseResumePrevious: { tex: OLD, source: 'tex', at: 1 } };
  const p = D.restorePatch(st, JafCheck);
  assert.strictEqual(p.baseResumeTex, OLD);
  assert.strictEqual(p.resumeSource, 'tex');
  assert.deepStrictEqual(D.restorePatch({ baseResumePrevious: { tex: '', source: 'pdf', at: 1 } }, JafCheck), { baseResumeTex: '', resumeSource: 'pdf' });
});

test('refuses anything that is not a whole LaTeX resume, and restore without a backup', () => {
  assert.throws(() => D.makeDefaultPatch({}, 'just some text', JafCheck), /not a complete LaTeX resume/);
  assert.throws(() => D.makeDefaultPatch({}, '', JafCheck));
  assert.throws(() => D.restorePatch({}, JafCheck), /no previous default/);
});
