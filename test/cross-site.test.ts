import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { makeBackup, parseBackup } from '../src/backup.ts';
import { applicationView } from '../src/dashboard.ts';
import { clickedSubmission, isApplicationForm, isResumeInput } from '../src/forms.ts';
import { externalJobDetails } from '../src/job-details.ts';
import { classifyMail, ingestMail, mailState } from '../src/mail.ts';
import { applicationPage, captureUrl, postingAt } from '../src/model.ts';
import { applyCapture, emptyState } from '../src/state.ts';
import { eligibleMailMetadata } from '../mail/screen.ts';

const postingUrl = 'https://careers.example.invalid/careers/job/563018698423600';
const applyUrl = 'https://careers.example.invalid/careers/apply?pid=563018698423600&utm_source=fixture';
const start = Date.parse('2026-12-09T09:00:00.500Z');
const settings = { resumeHashes: {} };

test('recognizes a query-based careers form without treating other forms or session URLs as applications', () => {
  const posting = applicationPage(new URL(applyUrl))!;
  assert.equal(posting.url, postingUrl);
  assert.equal(posting.key, postingAt(new URL(postingUrl))?.key);
  assert.equal(captureUrl('https://careers.example.invalid/careers/apply?token=fixture'), undefined);
  assert.equal(captureUrl('https://linkedin.com/jobs/view/563018698423600'), undefined);
  const schema = {
    '@type': 'JobPosting', url: applyUrl, title: 'Frontend Engineer',
    hiringOrganization: { name: 'Example Telecom' },
    jobLocation: { address: { addressLocality: 'Bucharest', addressRegion: 'Bucharest,RO', addressCountry: { name: 'RO' } } },
  };
  const dom = new JSDOM(`
    <script type="application/ld+json">${JSON.stringify(schema)}</script>
    <form id="application"><input type="email"><span class="upload-resume-dropzone"><input type="file"></span>
      <span class="file-upload-resume"><input type="file"></span><button type="submit">Submit application</button></form>
    <form id="login"><input type="email"><input type="password"><button type="submit">Sign in</button></form>
  `, { url: applyUrl });
  try {
    const { document } = dom.window;
    const form = document.querySelector<HTMLElement>('#application')!;
    assert.equal(isApplicationForm(form, 'Unknown'), true);
    assert.equal(clickedSubmission(form.querySelector('button')!, 'Unknown'), form);
    assert.equal(isApplicationForm(document.querySelector<HTMLElement>('#login')!, 'Unknown'), false);
    assert.equal([...form.querySelectorAll<HTMLInputElement>('input[type="file"]')].filter(isResumeInput).length, 1);
    assert.deepEqual(externalJobDetails(document, posting), {
      title: 'Frontend Engineer', employer: 'Example Telecom', location: 'Bucharest, Romania',
    });
  } finally {
    dom.window.close();
  }
});

test('joins an external form with its email receipt in the same second and preserves the evidence after restore', async () => {
  const state = emptyState();
  const context = { url: new URL(applyUrl), tab: 7, documentId: 'form' };
  assert.equal(applyCapture(state, { type: 'submit', capture: {
    employer: 'Example Telecom', title: 'Frontend Engineer', location: 'Bucharest, Romania',
  } }, context, start), true);
  assert.equal(applyCapture(state, { type: 'receipt', evidence: 'Thank you for applying' },
    { ...context, documentId: 'unrelated-page' }, start + 10), false);
  const delivery = await classifyMail({
    subject: 'Thank you for applying to Example Telecom',
    sender: 'Talent <hiring@example.invalid>', messageId: 'test@example.invalid',
    receivedAt: '2026-12-09T09:00:00.000Z',
    body: `We received your application for the Frontend Engineer position at Example Telecom. ${postingUrl}`,
  });
  assert.ok(delivery);
  ingestMail(state, [delivery, delivery]);
  assert.equal(Object.keys(state.applications).length, 1);
  assert.equal(mailState(state).review.length, 0);
  const [app] = parseBackup(JSON.parse(JSON.stringify(makeBackup({ state, settings })))).applications;
  const result = applicationView(app, settings);
  assert.equal(result.stage, 'Submitted');
  assert.equal(result.country, 'Romania');
  assert.equal(app.events?.length, 1);
  assert.equal(app.posting.url, postingUrl);
});

test('recovers a clear named email from an employer outside the supported site list', async () => {
  assert.equal(eligibleMailMetadata('Thank you for applying for the Frontend Engineer role', 'No reply <no-reply@example.invalid>'), true);
  assert.equal(eligibleMailMetadata('Thank you for applying to Example Bank', 'No reply <no-reply@example.invalid>'), false);
  const delivery = await classifyMail({
    subject: 'Thank you for applying to Example Telecom',
    sender: 'Careers <jobs@example.invalid>', messageId: 'named-receipt@example.invalid',
    receivedAt: '2026-12-09T09:00:00.000Z',
    body: 'We received your application for the Frontend Engineer role at Example Telecom. We will be in touch.',
  });
  assert.ok(delivery);
  const state = emptyState();
  ingestMail(state, [delivery]);
  const [app] = Object.values(state.applications);
  assert.equal(applicationView(app, settings).stage, 'Submitted');
  assert.equal(app.capture.title, 'Frontend Engineer');
  assert.equal(app.capture.employer, 'Example Telecom');
});
