// Resume and cover-letter uploads (page-inject.js) on real pages in headless
// Chrome: the input is chosen by what a person reads next to it, so a form
// with random ids gets the cover letter, and the resume never lands in the
// cover-letter input. Skipped when Chrome is not installed.

const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch } = require('./baseline/cdp');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'page-inject.js'), 'utf8');
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64');
const PAGES = {
  // Ashby-like: random ids; the cover letter input comes first.
  ashby: `<div class="entry"><label for="a1b2">Cover Letter</label><input type="file" id="a1b2"></div>
          <div class="entry"><label for="c3d4">Resume</label><input type="file" id="c3d4"></div>`,
  // Greenhouse-like: named ids.
  greenhouse: `<div><label for="resume">Resume/CV</label><input type="file" id="resume"></div>
               <div><label for="cover_letter">Cover Letter</label><input type="file" id="cover_letter"></div>`,
  // job-boards.greenhouse.io (SpaceX, Nov 2026): both inputs labelled "Attach";
  // the question is the group heading.
  greenhouseNew: `<div role="group" aria-labelledby="upload-label-resume"><div id="upload-label-resume">Resume/CV<span>*</span></div>
      <div><button type="button">Attach</button><label for="resume">Attach</label><input id="resume" type="file"></div></div>
    <div role="group" aria-labelledby="upload-label-question_8"><div id="upload-label-question_8">Portfolio or Cover Letter</div>
      <div><button type="button">Attach</button><label for="question_8">Attach</label><input id="question_8" type="file"></div></div>`,
  // LinkedIn Easy Apply (Nov 2026): a <dialog>; "Upload resume" makes an
  // input on <body> and asks for the picker. The messaging attachment input
  // of the page behind must never get the resume.
  linkedin: `<div class="msg-overlay"><input type="file" id="msg"></div>
    <dialog id="ea"><h2>Resume</h2><button type="button" id="up">Upload resume</button><button>Next</button></dialog>
    <script>document.getElementById('ea').showModal();
      document.getElementById('up').addEventListener('click', () => { const i = document.createElement('input'); i.type = 'file'; i.id = 'li';
        i.accept = 'application/msword,application/pdf'; i.style.display = 'none'; document.body.appendChild(i); i.click(); });</script>`,
  // No cover-letter input anywhere: nothing to do.
  none: `<div><label for="x9">Resume</label><input type="file" id="x9"></div>`
};
let headless = null, dir;
const haveChrome = fs.existsSync(process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
test.before(async () => { if (haveChrome) { headless = await launch(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaf-inject-')); } });
test.after(async () => { if (headless) await headless.close(); if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

async function run(name, calls) {
  const file = path.join(dir, name + '.html');
  fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><body>${PAGES[name]}</body>`);
  const page = await headless.open('file://' + file);
  await page.evaluate(SRC + '\n;true');
  const out = {};
  for (const [k, expr] of Object.entries(calls)) out[k] = await page.evaluate(expr);
  out.files = await page.evaluate(`[...document.querySelectorAll('input[type=file]')].map(i => i.id + '=' + (i.files[0] ? i.files[0].name : ''))`);
  await page.close();
  return out;
}

test('Ashby-like form (random ids): cover letter found and uploaded; resume goes to the resume input', { skip: !haveChrome }, async () => {
  const r = await run('ashby', {
    scan: 'scanCoverLetterTarget()',
    resume: `injectPdfIntoFileInput(${JSON.stringify(PDF)}, 'Me_Resume.pdf')`,
    cl: `injectCoverPdfIntoFileInput(${JSON.stringify(PDF)}, 'Me_Cover_Letter.pdf')`
  });
  assert.strictEqual(r.scan, 'file');
  assert.strictEqual(r.cl, true, 'the cover letter is uploaded');
  assert.deepStrictEqual(r.files, ['a1b2=Me_Cover_Letter.pdf', 'c3d4=Me_Resume.pdf']);
});

test('Greenhouse-like form: both uploads land in their own inputs', { skip: !haveChrome }, async () => {
  const r = await run('greenhouse', {
    resume: `injectPdfIntoFileInput(${JSON.stringify(PDF)}, 'Me_Resume.pdf')`,
    cl: `injectCoverPdfIntoFileInput(${JSON.stringify(PDF)}, 'Me_Cover_Letter.pdf')`
  });
  assert.deepStrictEqual(r.files, ['resume=Me_Resume.pdf', 'cover_letter=Me_Cover_Letter.pdf']);
});

test('New Greenhouse boards ("Attach" labels, group headings): cover letter found and placed', { skip: !haveChrome }, async () => {
  const r = await run('greenhouseNew', {
    scan: 'scanCoverLetterTarget()',
    resume: `injectPdfIntoFileInput(${JSON.stringify(PDF)}, 'Me_Resume.pdf')`,
    cl: `injectCoverPdfIntoFileInput(${JSON.stringify(PDF)}, 'Me_Cover_Letter.pdf')`
  });
  assert.strictEqual(r.scan, 'file');
  assert.strictEqual(r.cl, true);
  assert.deepStrictEqual(r.files, ['resume=Me_Resume.pdf', 'question_8=Me_Cover_Letter.pdf']);
});

test('No cover-letter input: none is guessed', { skip: !haveChrome }, async () => {
  const r = await run('none', { scan: 'scanCoverLetterTarget()', cl: `injectCoverPdfIntoFileInput(${JSON.stringify(PDF)}, 'x.pdf')` });
  assert.strictEqual(r.scan, null);
  assert.strictEqual(r.cl, false);
});

test('LinkedIn Easy Apply: "Upload resume" makes the input; the resume goes there once, never into messaging', { skip: !haveChrome }, async () => {
  const call = `injectPdfIntoFileInput(${JSON.stringify(PDF)}, 'Tailored.pdf')`;
  const r = await run('linkedin', { first: call, again: call, inputs: `document.querySelectorAll('input[type=file]').length` });
  assert.strictEqual(r.first, true);
  assert.strictEqual(r.again, true, 'already uploaded into this pop-up');
  assert.strictEqual(r.inputs, 2, 'the second call made no new upload');
  assert.deepStrictEqual(r.files, ['msg=', 'li=Tailored.pdf']);
});
