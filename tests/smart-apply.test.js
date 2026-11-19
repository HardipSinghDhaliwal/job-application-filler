// Smart Apply and Tailor carry the candidate's instructions (the Tailor box,
// e.g. "I started a new job at …") into both the resume and the cover letter.
// Runs the real worker code with the AI call replaced by a recorder.

const test = require('node:test');
const assert = require('assert');
const { makeContext, load } = require('./helpers/fake-chrome');

const PROFILE = { fullName: 'Test Candidate', email: 'test@example.com', resume: 'IT support, 3 years at OldCo.', aiProvider: 'gemini', geminiKey: 'x', resumeSource: 'text' };
const NEW_JOB = 'I started a new job in October 2026 as IT Systems Lead at NewCo, running device management for 400 staff.';

function worker() {
  const ctx = makeContext({ local: { resumeSource: 'text', tailorInstructionPresets: [{ id: 'p1', text: 'Keep it to one page', on: true }] } });
  load(ctx, 'background.js');
  const calls = [];
  ctx.callProvider = async (provider, profile, system, user, _raw, _pdf, feature) => {
    calls.push({ feature, all: system + '\n' + user });
    return { text: feature === 'cover-letter' ? 'Dear Hiring Team, ...' : '\\documentclass{article}\\begin{document}x\\end{document}', data: {}, usage: null };
  };
  ctx.scanForCLTarget = async () => 'textarea';        // the page has a cover-letter box
  ctx.handleCompileLatex = async () => { throw new Error('no compiler in tests'); };
  return { ctx, calls };
}

test('Smart Apply: the instructions box reaches the resume and the cover letter', async () => {
  const { ctx, calls } = worker();
  await ctx.handleSmartApply(1, 'IT Lead job at Acme', PROFILE, { includeResume: true, includeCoverLetter: true, instructions: NEW_JOB });
  const resume = calls.find(c => c.feature !== 'cover-letter');
  const letter = calls.find(c => c.feature === 'cover-letter');
  assert.ok(resume && resume.all.includes('IT Systems Lead at NewCo'), 'the new job is in the tailoring prompt');
  assert.ok(letter && /CANDIDATE UPDATES[\s\S]*IT Systems Lead at NewCo/.test(letter.all), 'and in the cover letter prompt');
  const status = (await ctx.chrome.storage.local.get('smartApplyStatus')).smartApplyStatus;
  assert.strictEqual(status.state, 'done');
  assert.ok(status.instr && status.instr.used.includes('NewCo'), 'the side panel gets what was used, to show the report');
});

test('Smart Apply from an older caller (no instructions sent): ticked presets only, as before', async () => {
  const { ctx, calls } = worker();
  await ctx.handleSmartApply(1, 'IT Lead job', PROFILE, { includeResume: true, includeCoverLetter: false });
  assert.ok(calls[0].all.includes('Keep it to one page'));
  assert.ok(!calls[0].all.includes('NewCo'));
});

test('Tailor cover letter: instructions go in as candidate updates; none, no block', async () => {
  const { ctx, calls } = worker();
  await ctx.handleCoverLetter(PROFILE, 'IT Lead job', 'A', NEW_JOB);
  await ctx.handleCoverLetter(PROFILE, 'IT Lead job', 'A', '');
  assert.ok(/CANDIDATE UPDATES[\s\S]*NewCo/.test(calls[0].all));
  assert.ok(!/CANDIDATE UPDATES/.test(calls[1].all));
});
