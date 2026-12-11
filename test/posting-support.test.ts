import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { exportCsv, makeBackup, parseBackup } from '../src/backup.ts';
import { applicationView, dashboard, documentedSupport } from '../src/dashboard.ts';
import { postingAt } from '../src/model.ts';
import { postingSupport } from '../src/posting-support.ts';
import { applyCapture, emptyState } from '../src/state.ts';

const greenhouse = 'https://job-boards.eu.greenhouse.io/example/jobs/123456';
const ashby = 'https://jobs.ashbyhq.com/example/984d1e7c-a35e-4707-9ac0-47d946513bb9';
const lever = 'https://jobs.lever.co/example/984d1e7c-a35e-4707-9ac0-47d946513bb9';
const yes = 'Visa sponsorship is available for this role.';
const no = 'This position does not offer visa sponsorship.';

function classify(markup: string, url = greenhouse) {
  const dom = new JSDOM(markup, { url });
  try {
    return postingSupport(dom.window.document, postingAt(new URL(url))!);
  } finally {
    dom.window.close();
  }
}

test('retains an exact statement from each supported provider description', () => {
  assert.deepEqual(classify(`<div class="job__description"><p>Join us. <b>${yes}</b></p></div>`), { status: 'Yes', statement: yes });
  assert.deepEqual(classify(`<div class="posting-page"><section class="section-wrapper"><div>${no}</div></section></div>`, lever),
    { status: 'No', statement: no });
  const structured = { '@type': 'JobPosting', url: ashby, description: `<ul><li>${yes}</li></ul>` };
  const metadata = `<script type="application/ld+json">${JSON.stringify(structured)}</script>`;
  assert.deepEqual(classify(metadata, ashby), { status: 'Yes', statement: yes });
  assert.equal(classify(metadata, ashby.replace('/example/', '/another/')), undefined);
});

test('ignores form fields, hidden text, ambiguous wording, restrictions, and conflicting statements', () => {
  const description = (body: string) => `<article class="job__description">${body}</article>`;
  assert.equal(classify(`<form><div class="job__description">${yes}</div></form>`), undefined);
  assert.equal(classify(description(`<p hidden>${yes}</p><p>Do you need visa sponsorship?</p>`)), null);
  assert.equal(classify(description('<p>Visa sponsorship may be available depending on eligibility.</p>')), null);
  assert.equal(classify(description('<p>We offer visa sponsorship only for current permit holders.</p>')), null);
  assert.equal(classify(description(`<p>${yes}</p><p>Applicants must already be authorized to work in Germany.</p>`)), null);
  assert.equal(classify(description(`<p>${yes}</p><p>${no}</p>`)), null);
});

test('confirmed posting evidence survives backup and counts under the documented support filter', () => {
  const state = emptyState();
  const url = new URL(greenhouse);
  const now = Date.now();
  const resume = { filename: 'resume.pdf', sha256: 'a'.repeat(64) };
  const settings = { resumeHashes: { [resume.sha256]: '8.0' } };
  const context = { url, tab: 1, documentId: 'form' };
  const capture = { resume, postingSupport: { status: 'Yes' as const, statement: yes }, needsWorkAuthorization: 'No' as const };
  assert.equal(applyCapture(state, { type: 'submit', capture }, context, now), true);
  const receiptUrl = new URL(greenhouse + '/confirmation');
  assert.equal(applyCapture(state, { type: 'receipt', evidence: 'Thank you for applying' }, { ...context, url: receiptUrl }, now + 1), true);

  const [app] = parseBackup(JSON.parse(JSON.stringify(makeBackup({ state, settings })))).applications;
  const view = applicationView(app, settings);
  assert.equal(view.needsWorkAuthorization, 'No');
  assert.equal(view.source, 'Job Posting');
  assert.equal(view.supportEvidenceUrl, greenhouse);
  assert.equal(dashboard([view], { permit: documentedSupport }).overall.confirmed, 1);
  assert.ok(exportCsv({ state, settings }, 'applications').includes(`"${yes}","${greenhouse}"`));
  app.metadata = { permitSupport: 'No', supportSource: 'Company Policy', supportEvidence: 'Separate manual evidence.' };
  const override = applicationView(app, settings);
  assert.equal(override.permit, 'No');
  assert.equal(override.supportEvidence, 'Separate manual evidence.');
  assert.equal(override.supportEvidenceUrl, undefined);
  assert.equal(dashboard([override], { permit: documentedSupport }).overall.confirmed, 0);
});
