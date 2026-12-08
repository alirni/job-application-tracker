import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { makeBackup, parseBackup } from '../src/backup.ts';
import { applicationView, dashboard, timeline } from '../src/dashboard.ts';
import { captureApplication, clickedSubmission, isApplicationForm, isResumeInput, receiptText } from '../src/forms.ts';
import { applicationPage, postingAt, supportedUrl } from '../src/model.ts';
import { applyCapture, emptyState } from '../src/state.ts';

const jobId = 'a46f9ba7-eb84-4a03-80fc-c7c1cb564808';
const ashby = `https://jobs.ashbyhq.com/example/${jobId}`;
const lever = `https://jobs.eu.lever.co/example/${jobId}`;
const start = Date.parse('2026-12-07T13:00:00Z');
const context = (url: string, tab = 1) => ({ url: new URL(url), tab });

test('identifies each hosted application route and keeps original Greenhouse keys stable', () => {
  assert.equal(applicationPage(new URL(ashby)), undefined);
  assert.equal(applicationPage(new URL(ashby + '/application?source=fixture'))?.key, `ashby/us/example/${jobId}`);
  assert.equal(applicationPage(new URL(lever + '/apply'))?.key, `lever/eu/example/${jobId}`);
  assert.equal(applicationPage(new URL(lever + '/thanks')), undefined);
  assert.equal(supportedUrl('https://jobs.lever.co.example.test/'), undefined);
  assert.equal(supportedUrl('http://jobs.lever.co/'), undefined);
  assert.equal(postingAt(new URL('https://boards.greenhouse.io/example/jobs/921'))?.key, 'us/example/921');
});

test('uses the Ashby application panel and distinguishes the final resume from autofill and other files', () => {
  const dom = new JSDOM(`
    <title>Frontend Engineer @ Example</title>
    <h1 class="ashby-job-posting-heading">Frontend Engineer</h1>
    <div><h2>Location</h2><p>Berlin, Germany</p></div>
    <div id="form" role="tabpanel">
      <div class="ashby-application-form-autofill-pane"><h3>Autofill from resume</h3><input id="autofill" type="file"></div>
      <input id="_systemfield_email" type="email" value="fixture@example.invalid">
      <div class="ashby-application-form-field-entry"><label for="_systemfield_resume">Resume</label><input id="_systemfield_resume" type="file"></div>
      <label for="portfolio">Portfolio</label><input id="portfolio" type="file">
      <label for="salary">Expected salary in EUR per year</label><input id="salary" value="80000">
      <button type="submit" class="ashby-application-form-submit-button"><span>Submit Application</span></button>
    </div>`, { url: ashby + '/application' });
  const document = dom.window.document;
  const panel = clickedSubmission(document.querySelector('button span')!, 'Ashby');
  assert.ok(panel);
  assert.equal(panel.tagName, 'DIV');
  assert.equal(isApplicationForm(panel, 'Ashby'), true);
  const resumes = [...panel.querySelectorAll<HTMLInputElement>('input[type="file"]')].filter(isResumeInput);
  assert.deepEqual(resumes.map(file => file.id), ['_systemfield_resume']);
  const capture = captureApplication(document, panel, { filename: 'resume.pdf', sha256: 'a'.repeat(64) }, 'Ashby');
  assert.equal(capture.title, 'Frontend Engineer');
  assert.equal(capture.employer, 'Example');
  assert.equal(capture.location, 'Berlin, Germany');
  assert.deepEqual(capture.salary, { raw: '80000', min: 80000, max: 80000, currency: 'EUR', period: 'Year' });
  assert.doesNotMatch(JSON.stringify(capture), /fixture@example/);
  assert.equal(receiptText(document, 'Ashby'), undefined);
  panel.innerHTML = '<h2>Your application was successfully submitted.</h2>';
  assert.equal(receiptText(document, 'Ashby'), 'Your application was successfully submitted');

  const state = emptyState();
  const page = context(ashby + '/application');
  assert.equal(applyCapture(state, { type: 'submit', capture }, page, start, () => 'ashby-1'), true);
  assert.equal(applyCapture(state, { type: 'submit', capture }, page, start + 25, () => 'duplicate'), true);
  assert.equal(applyCapture(state, { type: 'receipt', evidence: 'Your application was successfully submitted' }, page, start + 50), true);
  const app = Object.values(state.applications)[0];
  assert.deepEqual(timeline(app).map(event => [event.type, event.source]), [['Pending Confirmation', 'Ashby'], ['Submitted', 'Ashby']]);
  assert.equal(app.capture.resume?.filename, 'resume.pdf');
  assert.equal(app.posting.url, ashby);
  assert.equal(Object.keys(state.applications).length, 1);
});

test('recognizes Lever custom submit controls and requires a same-posting form referrer for a public receipt', () => {
  const page = context(lever + '/apply?session=fixture');
  const dom = new JSDOM(`
    <title>Example Ltd - Frontend Engineer</title>
    <section class="posting-header"><h2>Frontend Engineer</h2><div class="location">Berlin</div></section>
    <form id="application-form">
      <input type="email">
      <input id="resume-upload-input" name="resume" type="file">
      <button type="button" id="upload">Attach resume</button>
      <button type="button" id="btn-submit" data-qa="btn-submit">Submit application</button>
    </form>`, { url: page.url.href });
  const document = dom.window.document;
  const form = clickedSubmission(document.querySelector('#btn-submit')!, 'Lever');
  assert.ok(form);
  assert.equal(clickedSubmission(document.querySelector('#upload')!, 'Lever'), undefined);
  assert.equal(isApplicationForm(form, 'Lever'), true);
  const capture = captureApplication(document, form, undefined, 'Lever');
  assert.equal(capture.employer, 'Example Ltd');
  assert.equal(capture.title, 'Frontend Engineer');
  assert.equal(capture.location, 'Berlin');
  const html = new JSDOM('<h3>Application submitted!</h3>', { url: lever + '/thanks' });
  const evidence = receiptText(html.window.document, 'Lever')!;
  assert.equal(evidence, 'Application submitted');

  const state = emptyState();
  const receiptPage = context(lever + '/thanks?private=fixture');
  assert.equal(applyCapture(state, { type: 'submit', capture }, page, start, () => 'lever-1'), true);
  assert.equal(applyCapture(state, { type: 'receipt', evidence }, receiptPage, start + 5), false);
  assert.equal(applyCapture(state, { type: 'receipt', evidence, referrer: ashby + '/application' }, receiptPage, start + 6), false);
  assert.equal(applyCapture(state, { type: 'receipt', evidence, referrer: page.url.href }, context(lever + '/thanks', 2), start + 7), false);
  assert.equal(applyCapture(state, { type: 'receipt', evidence, referrer: page.url.href }, receiptPage, start + 8), true);
  const app = Object.values(state.applications)[0];
  assert.equal(app.receipt?.url, lever + '/thanks');
  assert.equal(app.posting.provider, 'Lever');

  const settings = { resumeHashes: {} };
  const restored = parseBackup(JSON.parse(JSON.stringify(makeBackup({ state, settings }))));
  assert.equal(restored.applications[0].posting.provider, 'Lever');
  const rows = restored.applications.map(entry => applicationView(entry, settings));
  assert.equal(dashboard(rows, { provider: 'Lever' }).overall.confirmed, 1);
  assert.equal(dashboard(rows, { provider: 'Ashby' }).overall.confirmed, 0);
});
