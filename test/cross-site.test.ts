import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { makeBackup, parseBackup } from '../src/backup.ts';
import { applicationView } from '../src/dashboard.ts';
import { clickedSubmission, hrManagerResumeFilename, isApplicationForm, isResumeInput, receiptText, smartResumeInputs } from '../src/forms.ts';
import { externalJobDetails } from '../src/job-details.ts';
import { classifyMail, ingestMail, mailState } from '../src/mail.ts';
import { applicationPage, captureUrl, postingAt } from '../src/model.ts';
import { applyCapture, emptyState } from '../src/state.ts';
import { eligibleMailMetadata } from '../mail/screen.ts';

const postingUrl = 'https://careers.example.invalid/careers/job/563018698423600';
const applyUrl = 'https://careers.example.invalid/careers/apply?pid=563018698423600&utm_source=fixture';
const start = Date.parse('2026-12-09T09:00:00.500Z');
const settings = { resumeHashes: {} };

test('detects SmartRecruiters OneClick and scopes its slotted submit and resume controls', () => {
  const url = new URL('https://jobs.smartrecruiters.com/oneclick-ui/company/Example/publication/00000000-1234-5678-9876-000000000001?dcr_ci=Example');
  const posting = applicationPage(url)!;
  assert.equal(posting.provider, 'SmartRecruiters');
  assert.equal(postingAt(new URL(posting.url))?.key, posting.key);
  const dom = new JSDOM(`<title>Easy apply - Software Engineer - Example</title><h1>Software Engineer</h1>
    <div class="topbar-job-details"><p><spl-icon aria-label="Location"></spl-icon>Oslo, Norway</p></div>
    <oc-oneclick-form><oc-personal-information><spl-input type="email"></spl-input></oc-personal-information>
      <oc-easy-apply><spl-dropzone id="autofill"></spl-dropzone></oc-easy-apply>
      <oc-resume-upload><spl-dropzone id="resume"></spl-dropzone></oc-resume-upload>
      <oc-nav-first-page><spl-button id="submit">Submit</spl-button><spl-button id="next">Next</spl-button></oc-nav-first-page>
    </oc-oneclick-form>`, { url: url.href });
  try {
    const { document } = dom.window;
    const form = document.querySelector<HTMLElement>('oc-oneclick-form')!;
    const shadow = (id: string, html: string) => {
      const root = document.getElementById(id)!.attachShadow({ mode: 'open' });
      root.innerHTML = html;
      return root.firstElementChild!;
    };
    const submit = shadow('submit', '<button type="button"><slot></slot></button>');
    const next = shadow('next', '<button type="button"><slot></slot></button>');
    shadow('autofill', '<input type="file">');
    const resume = shadow('resume', '<input type="file">');
    assert.equal(isApplicationForm(form, 'SmartRecruiters'), true);
    assert.equal(clickedSubmission(submit, 'SmartRecruiters'), form);
    assert.equal(clickedSubmission(next, 'SmartRecruiters'), undefined);
    assert.deepEqual(smartResumeInputs(form), [resume]);
    assert.equal(externalJobDetails(document, posting).employer, 'Example');
    assert.equal(externalJobDetails(document, posting).location, 'Oslo, Norway');
  } finally {
    dom.window.close();
  }
});

test('recognizes the Pinpoint form path and keeps its public posting URL and role', () => {
  const listing = 'https://example.pinpointhq.com/en/postings/00000000-1234-5678-9876-000000000001';
  const url = new URL(listing + '/applications/new');
  const posting = applicationPage(url)!;
  assert.equal(posting.provider, 'Pinpoint');
  assert.equal(posting.url, listing);
  assert.equal(applicationPage(new URL(listing)), undefined);
  const dom = new JSDOM(`<title>New Application | Frontend Engineer | Example Careers</title><h1>Apply</h1>
    <form id="application-form"><input type="email"><input type="file" name="application_form[application][cv]">
      <button type="submit">Submit Application</button></form>`, { url: url.href });
  try {
    const { document } = dom.window;
    const form = document.querySelector('form')!;
    assert.equal(isApplicationForm(form, 'Pinpoint'), true);
    assert.equal(clickedSubmission(form.querySelector('button')!, 'Pinpoint'), form);
    assert.deepEqual(externalJobDetails(document, posting), { title: 'Frontend Engineer', employer: 'Example', location: undefined });
    const state = emptyState();
    const start = Date.parse('2026-12-08T10:00:00Z');
    const capture = { type: 'submit' as const, capture: { resume: { filename: 'resume.pdf', sha256: 'a'.repeat(64) } } };
    assert.equal(applyCapture(state, capture, { url, tab: 1, documentId: 'form' }, start), true);
    const receipt = { type: 'receipt' as const, evidence: 'Application received' };
    const signedReceipt = { url: new URL(listing + '/applications/thanks?token=fixture'), tab: 1, documentId: 'receipt' };
    assert.equal(applyCapture(state, receipt, { ...signedReceipt, tab: 2 }, start + 1000), false);
    assert.equal(applyCapture(state, receipt, { ...signedReceipt, url: new URL(listing + '/applications/thanks') }, start + 1000), false);
    assert.equal(applyCapture(state, receipt, signedReceipt, start + 1000), true);
    assert.equal(state.applications[posting.key].receipt?.url, listing);
    assert.equal(state.applications[posting.key].capture.resume?.sha256, 'a'.repeat(64));
  } finally {
    dom.window.close();
  }
});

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

test('recognizes a title-based multi-step careers form and confirms only after the final step', () => {
  const url = new URL('https://careers.example.invalid/careers/senior-frontend-engineer/apply?utm_source=fixture');
  const posting = applicationPage(url)!;
  assert.equal(posting.url, 'https://careers.example.invalid/careers/senior-frontend-engineer');
  assert.equal(postingAt(new URL(posting.url))?.key, posting.key);
  assert.equal(captureUrl('https://careers.example.invalid/careers/job-search'), undefined);
  const dom = new JSDOM(`
    <meta property="og:site_name" content="Example Digital">
    <main><h1>Apply for Senior Frontend Engineer</h1>
      <form id="apply-form"><input type="email"><input type="file" name="cv">
        <button type="submit" data-apply-next>Next: Questions</button>
      </form>
    </main>`, { url: url.href });
  try {
    const { document } = dom.window;
    const form = document.querySelector('form')!;
    assert.equal(isApplicationForm(form, 'Unknown'), true);
    assert.equal(clickedSubmission(form.querySelector('button')!, 'Unknown'), undefined);
    assert.equal(receiptText(document, 'Unknown'), undefined);
    form.querySelector('button')!.outerHTML = '<button type="submit" data-apply-submit>Send</button>';
    assert.equal(clickedSubmission(form.querySelector('button')!, 'Unknown'), form);
    const capture = externalJobDetails(document, posting);
    assert.equal(capture.employer, 'Example Digital');
    assert.equal(capture.title, 'Senior Frontend Engineer');
    const state = emptyState();
    const context = { url, tab: 1, documentId: 'same-form' };
    assert.equal(applyCapture(state, { type: 'submit', capture }, context, start), true);
    form.outerHTML = '<h2 data-success-heading>Thanks!</h2><p>We\'ve received your application for Senior Frontend Engineer. We\'ve sent a confirmation.</p>';
    const evidence = receiptText(document, 'Unknown');
    assert.equal(evidence, "We've received your application");
    assert.equal(applyCapture(state, { type: 'receipt', evidence: evidence! }, context, start + 1000), true);
    const [app] = Object.values(state.applications);
    assert.equal(applicationView(app, settings).stage, 'Submitted');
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

test('recognizes a Talentech application by customer and project and ignores other ASP.NET actions', () => {
  const prefix = 'https://candidate.hr-manager.net/ApplicationForm/SinglePageApplicationForm.aspx';
  const url = new URL(prefix + '?ProjectId=123456&cid=1234&departmentId=98765&MediaId=5&token=fixture');
  const posting = applicationPage(url)!;
  assert.equal(posting.provider, 'HR Manager');
  assert.equal(posting.url, prefix + '?cid=1234&departmentId=98765&ProjectId=123456&MediaId=5');
  assert.equal(postingAt(new URL(prefix + '?ProjectId=123456&cid=1234&MediaId=6'))?.key, posting.key);
  assert.notEqual(postingAt(new URL(prefix + '?ProjectId=123456&cid=4321'))?.key, posting.key);
  assert.equal(applicationPage(new URL(prefix + '?cid=1234')), undefined);
  assert.equal(applicationPage(new URL(posting.url + '&projectid=123457')), undefined);
  const dom = new JSDOM(`<title>Talentech - Software Engineer - Application Form</title>
    <form id="aspnetForm"><input type="password"><input type="submit" value="Log in" id="ctl_LoginForm_Button_Login">
    <input type="submit" value="Save" id="ctl_SinglePageApplicationForm1_Button_Save">
    <input type="file" id="ctl_DocumentManager_Ctrl_FileUpload_CandidateDocument">
    <table id="ctl_RadGrid_DocumentList_ctl00"><tbody>
    <tr><td>letter.pdf</td><td>Cover letter</td><td>Remove</td></tr>
    <tr><td>resume.pdf</td><td>CV</td><td>Remove</td></tr>
    </tbody></table><input type="submit" value="Send application" id="ctl_SinglePageApplicationForm1_Button_Apply"></form>`,
  { url: url.href });
  try {
    const { document } = dom.window;
    const form = document.querySelector('form')!;
    assert.equal(isApplicationForm(form, 'HR Manager'), true);
    const [login, save, apply] = form.querySelectorAll('input[type=submit]');
    assert.equal(clickedSubmission(login, 'HR Manager'), undefined);
    assert.equal(clickedSubmission(save, 'HR Manager'), undefined);
    assert.equal(clickedSubmission(apply, 'HR Manager'), form);
    assert.equal(hrManagerResumeFilename(form), 'resume.pdf');
    const details = externalJobDetails(document, posting);
    assert.equal(details.title, 'Software Engineer');
    const state = emptyState();
    const context = { url, tab: 1, documentId: 'form' };
    assert.equal(applyCapture(state, { type: 'submit', capture: details }, context, start), true);
    assert.equal(applicationView(state.applications[posting.key], settings).stage, 'Pending Confirmation');
    assert.equal(applyCapture(state, { type: 'receipt', evidence: 'Application received' }, context, start + 1000), true);
    assert.equal(parseBackup(makeBackup({ state, settings })).applications[0].receipt?.url, posting.url);
  } finally {
    dom.window.close();
  }
});
