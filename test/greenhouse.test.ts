import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import { captureApplication, isApplicationForm, isResumeInput, parseSalary, receiptText } from '../src/forms.ts';
import { sha256 } from '../src/model.ts';
import type { CaptureMessage } from '../src/model.ts';
import { applyCapture, emptyState, resolveResumeVersion } from '../src/state.ts';
import { applicationView, dashboard } from '../src/dashboard.ts';
import { exportCsv, makeBackup, parseBackup } from '../src/backup.ts';
import type { CaptureContext } from '../src/state.ts';

const job = 'https://job-boards.eu.greenhouse.io/example/jobs/123456?gh_src=tracking';
const receipt = 'https://job-boards.eu.greenhouse.io/example/jobs/123456/confirmation?private_token=example';
const start = Date.parse('2026-12-07T13:00:00Z');

function context(href = job, tab = 7, documentId = 'posting'): CaptureContext {
  return { url: new URL(href), tab, documentId };
}

function fixture() {
  const dom = new JSDOM(`
    <title>Job Application for Frontend Engineer at Example</title>
    <main>
      <div class="job__title"><h1>Frontend Engineer</h1><div class="job__location">Berlin, Germany</div></div>
      <form id="application-form">
        <input id="email" aria-label="Email" type="text" value="synthetic@example.invalid">
        <input id="resume" type="file">
        <input id="cover_letter" type="file">
        <label for="pay">Expected annual gross salary in EUR</label>
        <input id="pay" value="65,000 to 70,000">
        <button type="submit">Submit application</button>
      </form>
    </main>`, { url: job });
  const document = dom.window.document;
  return { document, form: document.querySelector('form')! };
}

test('reads supported Greenhouse form fields and keeps other applicant fields out', async () => {
  const { document, form } = fixture();
  const resume = document.querySelector<HTMLInputElement>('#resume')!;
  const cover = document.querySelector<HTMLInputElement>('#cover_letter')!;
  assert.ok(isApplicationForm(form));
  assert.ok(isResumeInput(resume));
  assert.ok(!isResumeInput(cover));
  const first = await sha256(new File(['first'], 'resume.pdf'));
  const second = await sha256(new File(['second'], 'resume.pdf'));
  assert.notEqual(first, second);
  const capture = captureApplication(document, form, { filename: 'resume.pdf', sha256: first });
  assert.equal(capture.employer, 'Example');
  assert.equal(capture.title, 'Frontend Engineer');
  assert.equal(capture.location, 'Berlin, Germany');
  assert.deepEqual(capture.salary, {
    raw: '65,000 to 70,000', currency: 'EUR', period: 'Year', basis: 'Gross', min: 65000, max: 70000,
  });
  assert.equal(JSON.stringify(capture).includes('synthetic@example.invalid'), false);
  assert.deepEqual(parseSalary('$50', 'Expected salary'), { raw: '$50', min: 50, max: 50 });
  assert.deepEqual(parseSalary('6.500,00', 'Expected monthly salary'), { raw: '6.500,00', period: 'Month' });
});

test('requires explicit confirmation wording outside the form', () => {
  const { document } = fixture();
  assert.equal(receiptText(document), undefined);
  document.body.innerHTML = '<form><h2>Thank you for applying</h2></form><h1>Thank you for your interest</h1>';
  assert.equal(receiptText(document), undefined);
  document.body.innerHTML = '<main><h1>Your application has been submitted.</h1></main>';
  assert.equal(receiptText(document), 'Your application has been submitted');
});

test('keeps the posting location and determines its country without replacing a manual correction', () => {
  const { document, form } = fixture();
  const location = document.querySelector('.job__location')!;
  const state = emptyState();
  const settings = { resumeHashes: {} };
  for (const [place, country] of [
    ['Bucharest', 'Romania'], ['București (Hybrid)', 'Romania'], ['Berlin, Germany', 'Germany'],
    ['Bucharest / Helsinki', 'Unknown'], ['Remote, Europe', 'Unknown'], ['London', 'Unknown'],
  ]) {
    location.textContent = place;
    applyCapture(state, { type: 'submit', capture: captureApplication(document, form) }, context(), start);
    const [app] = Object.values(state.applications);
    assert.equal(app.capture.location, place);
    const view = applicationView(app, settings);
    assert.equal(view.country, country);
    assert.equal(dashboard([view], { country }).selected.length, 1);
  }
  location.textContent = 'Bucharest';
  applyCapture(state, { type: 'submit', capture: captureApplication(document, form) }, context(), start);
  const [app] = Object.values(state.applications);
  app.metadata = { country: 'User-entered country' };
  assert.equal(applicationView(app, settings).country, 'User-entered country');
  assert.ok(exportCsv({ state, settings }, 'applications').includes('"User-entered country","Bucharest"'));
  app.capture.location = undefined;
  app.metadata.country = 'Bucharest';
  const legacy = applicationView(app, settings);
  assert.equal(legacy.country, 'Romania');
  assert.equal(legacy.location, 'Bucharest');
  assert.equal(app.metadata.country, 'Bucharest');
  assert.ok(exportCsv({ state, settings }, 'applications').includes('"Romania","Bucharest"'));
});

test('captures the hash after Greenhouse replaces its file input and clears it on removal', { timeout: 3000 }, async () => {
  const beforeUpload = '<input type="file" id="resume">';
  const filename = 'resume.pdf';
  const afterUpload = `<div class="file-upload__filename"><p>${filename}</p><button type="button" aria-label="Remove file"></button></div>`;
  const browser = new JSDOM(`
    <form id="application-form">
      <input id="email" type="email">
      <div class="file-upload" aria-labelledby="upload-label-resume">
        <div id="upload-label-resume">Resume/CV</div>
        <div class="file-upload__wrapper">${beforeUpload}</div>
      </div>
      <button type="submit">Submit application</button>
    </form>`, { url: job, runScripts: 'outside-only' });
  const { document } = browser.window;
  const contentScript = await build({ entryPoints: ['src/content.ts'], bundle: true, write: false, format: 'iife' });
  const events = new Map<string, EventListener>();
  const add = document.addEventListener.bind(document);
  document.addEventListener = (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (listener && options === true && typeof listener === 'function') events.set(type, listener);
    else add(type, listener, options);
  };
  const trusted = (type: string, target: Element) => events.get(type)!({ isTrusted: true, target } as unknown as Event);
  const state = emptyState();
  const messages: CaptureMessage[] = [];
  const file = new File(['version 8.3'], filename);
  const digest = await sha256(file);
  const settings = { resumeHashes: { [digest]: '8.3' } };
  let finishedHash!: () => void;
  const hashed = new Promise<void>(resolve => { finishedHash = resolve; });
  Object.defineProperty(browser.window.crypto, 'subtle', { value: crypto.subtle });
  Object.assign(browser.window, { chrome: { runtime: { sendMessage: async (message: CaptureMessage) => {
    messages.push(message);
    if (message.type === 'posting-details' || message.type === 'tracking-ready' || message.type === 'resume-upload') return { accepted: true };
    const accepted = applyCapture(state, message, context(), start);
    if (message.type === 'resume-digest' || (message.type === 'submit' && message.capture.resume?.sha256)) finishedHash();
    return { accepted };
  } } } });

  try {
    browser.window.eval(contentScript.outputFiles[0].text);
    const input = document.querySelector('#resume')!;
    Object.defineProperty(input, 'files', { value: [file] });
    trusted('change', input);
    const wrapper = document.querySelector('.file-upload__wrapper')!;
    wrapper.innerHTML = afterUpload;
    const submit = document.querySelector('button[type="submit"]')!;
    trusted('click', submit);
    await hashed;
    const [app] = Object.values(state.applications);
    assert.equal(app.capture.resume?.filename, filename);
    assert.equal(resolveResumeVersion(app.capture, settings), '8.3');

    trusted('click', wrapper.querySelector('button')!);
    wrapper.innerHTML = beforeUpload;
    wrapper.innerHTML = afterUpload;
    trusted('click', submit);
    const retry = messages.findLast(message => message.type === 'submit');
    assert.equal(retry?.capture.resume?.filename, filename);
    assert.equal(retry?.capture.resume?.sha256, undefined);
  } finally {
    browser.window.close();
  }
});

test('records explicit authorization answers without inferring employer support', () => {
  const { document, form } = fixture();
  const capture = () => captureApplication(document, form);
  form.insertAdjacentHTML('beforeend', `
    <label for="eligibility">Are you currently authorized to work in Germany?</label>
    <select id="eligibility"><option selected>Yes</option><option>No</option></select>
    <label for="auth">Will you now or in the future require sponsorship for employment visa status?</label>
    <select id="auth"><option value="" selected>Choose</option><option value="1">Yes</option><option value="2">No</option></select>
  `);
  assert.equal(capture().needsWorkAuthorization, undefined);
  const intake = document.querySelector<HTMLSelectElement>('#auth')!;
  intake.value = '1';
  assert.equal(capture().needsWorkAuthorization, 'Yes');
  const state = emptyState();
  applyCapture(state, { type: 'submit', capture: capture() }, context(), start, () => 'auth-1');
  applyCapture(state, { type: 'receipt', evidence: 'Thank you for applying' }, context(receipt), start + 10);
  const settings = { resumeHashes: {} };
  const restored = parseBackup(JSON.parse(JSON.stringify(makeBackup({ state, settings }))));
  const app = restored.applications[0];
  assert.equal(applicationView(app, settings).needsWorkAuthorization, 'Yes');
  assert.equal(applicationView(app, settings).permit, 'Unknown');
  assert.match(exportCsv({ state, settings }, 'applications'), /"Yes","Unknown","Unknown"/);
  app.metadata = { needsWorkAuthorization: 'No' };
  assert.equal(applicationView(app, settings).needsWorkAuthorization, 'No');

  form.insertAdjacentHTML('beforeend', `
    <fieldset><legend>Do you need a work permit?</legend>
      <label><input type="radio" name="permit" value="1">Yes</label>
      <label><input type="radio" name="permit" value="0" checked>No</label>
    </fieldset>
  `);
  assert.equal(capture().needsWorkAuthorization, undefined);
  intake.disabled = true;
  assert.equal(capture().needsWorkAuthorization, 'No');
  intake.disabled = false;
  intake.value = '2';
  assert.equal(capture().needsWorkAuthorization, 'No');
});

test('keeps a submit attempt pending and ignores unrelated or expired receipts', () => {
  const state = emptyState();
  const submit: CaptureMessage = { type: 'submit', capture: { title: 'Frontend Engineer' } };
  const confirmation: CaptureMessage = { type: 'receipt', evidence: 'Thank you for applying' };
  assert.equal(applyCapture(state, confirmation, context(receipt), start), false);
  assert.equal(applyCapture(state, submit, context(), start, () => 'a-1'), true);
  assert.equal(applyCapture(state, submit, context(), start + 200, () => 'duplicate'), true);
  const application = Object.values(state.applications)[0];
  assert.equal(Object.keys(state.applications).length, 1);
  assert.equal(application.id, 'a-1');
  assert.equal(application.confirmedAt, undefined);
  assert.equal(applyCapture(state, confirmation, context(receipt.replace('123456', '123457')), start + 500), false);
  assert.equal(applyCapture(state, confirmation, context(receipt, 8), start + 500), false);
  assert.equal(applyCapture(state, confirmation, context(receipt), start + 31 * 60 * 1000), false);
});

test('confirms the correct file when two tabs used the same filename for the same job', () => {
  const state = emptyState();
  const attrs = { title: 'Engineer', resume: { filename: 'resume.pdf' } };
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  const confirm: CaptureMessage = { type: 'receipt', evidence: 'Thank you for applying' };
  applyCapture(state, { type: 'submit', capture: attrs, selectionId: 'first' }, context(), start, () => 'a-1');
  applyCapture(state, { type: 'submit', capture: attrs, selectionId: 'second' }, context(job, 8, 'other'), start + 20);
  assert.equal(applyCapture(state, { type: 'resume-digest', filename: 'resume.pdf', selectionId: 'first', sha256: hashA }, context(), start + 40), true);
  assert.equal(applyCapture(state, confirm, context(receipt, 7, 'receipt'), start + 60), true);
  assert.equal(applyCapture(state, { type: 'resume-digest', filename: 'resume.pdf', selectionId: 'second', sha256: hashB }, context(job, 8, 'other'), start + 80), true);
  const app = Object.values(state.applications)[0];
  assert.equal(app.capture.resume?.sha256, hashA);
  const settings = { resumeHashes: { [hashA]: '8.0', [hashB]: '8.1' } };
  assert.equal(resolveResumeVersion(app.capture, settings), '8.0');
  assert.equal(app.receipt?.url.includes('private_token'), false);
});
