import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { exportCsv, makeBackup, mergeBackup, parseBackup } from '../src/backup.ts';
import type { TrackerData } from '../src/backup.ts';
import { applicationView, dashboard, documentedSupport, timeline } from '../src/dashboard.ts';
import type { Application, HiringEventType } from '../src/model.ts';
import { addEvent, cleanEvent, cleanMetadata, emptyState } from '../src/state.ts';

const start = '2026-12-01T09:00:00.000Z';
const now = new Date('2026-12-07T09:00:00.000Z');
const digest = 'a'.repeat(64);

function application(job: string, fields: Partial<Application> = {}): Application {
  return {
    id: `id-${job}`,
    posting: { key: `eu/example/${job}`, board: 'example', jobId: job, url: `https://job-boards.eu.greenhouse.io/example/jobs/${job}` },
    capture: { title: 'Frontend Engineer', employer: 'Example', resume: { filename: 'resume.pdf', sha256: digest } },
    attemptedAt: start, confirmedAt: start,
    ...fields,
  };
}

function outcome(type: HiringEventType, day: string, evidence = 'Synthetic evidence') {
  const event = cleanEvent({
    id: `${type}:${day}`, type, occurredAt: `2026-12-${day}T09:00:00Z`,
    recordedAt: now.toISOString(), source: 'Manual', evidence,
    interviewStartsAt: type === 'Interview Scheduled' ? '2026-12-09T09:00:00Z' : undefined,
  });
  assert.ok(event);
  return event;
}

function fixture(): TrackerData {
  const invited = application('1', {
    metadata: { country: 'Germany', permitSupport: 'Yes', supportSource: 'Job Posting', supportEvidence: 'Work permit support explicitly offered.' },
    events: [outcome('Interview Invited', '02'), outcome('Interview Scheduled', '03'), outcome('Rejected', '04')],
  });
  const pending = application('2', { confirmedAt: undefined, metadata: { country: 'Germany' } });
  const rejected = application('3', { metadata: { country: 'Netherlands' }, events: [outcome('Rejected', '04')] });
  const unanswered = application('4', { metadata: { country: 'Germany', permitSupport: 'Yes', supportSource: 'Company Policy' } });
  const applications = Object.fromEntries([invited, pending, rejected, unanswered].map(app => [app.posting.key, app]));
  return { state: { ...emptyState(), applications }, settings: { resumeHashes: { [digest]: '8.0' } } };
}

test('counts an invitation once and retains it after rejection', () => {
  const data = fixture();
  const views = Object.values(data.state.applications).map(app => applicationView(app, data.settings));
  const result = dashboard(views, {}, 14, now.getTime());
  assert.deepEqual(result.overall, {
    confirmed: 3, invited: 1, rate: 1 / 3, pending: 1, rejectedBeforeInterview: 1,
    noResponse: 1, recent: 3, medianReplyDays: 2, timed: 2,
  });
  assert.deepEqual(result.versions, [{ version: '8.0', confirmed: 3, invited: 1, rate: 1 / 3 }]);
  assert.deepEqual(dashboard(views, { permit: documentedSupport }).versions,
    [{ version: '8.0', confirmed: 1, invited: 1, rate: 1 }]);
  assert.equal(views[0].stage, 'Rejected');
  assert.equal(dashboard(views, { version: '7.0' }, 14, now.getTime()).versions.length, 0);
  const bounded = dashboard(views, { country: 'Germany', from: Date.parse(start) }, 2, now.getTime());
  assert.equal(bounded.overall.confirmed, 2);
  assert.equal(bounded.overall.pending, 1);
  assert.equal(bounded.overall.recent, 0);
  assert.equal(dashboard([], {}).overall.rate, undefined);
});

test('requires evidence for outcomes and a date for scheduled interviews', () => {
  const event = outcome('Employer Replied', '05');
  const app = application('5', { confirmedAt: undefined });
  assert.equal(cleanEvent({ ...event, evidence: '' }), undefined);
  assert.equal(cleanEvent({ ...event, type: 'Interview Scheduled' }), undefined);
  assert.equal(addEvent(app, outcome('Submission Confirmed', '02')), true);
  assert.equal(addEvent(app, event), true);
  assert.equal(addEvent(app, { ...event, id: 'same-event-different-id' }), false);
  assert.deepEqual(timeline(app).map(item => item.type), ['Pending Confirmation', 'Submitted', 'Employer Replied']);
});

test('backs up stored records and merges safely without replacing existing evidence', () => {
  const original = fixture();
  const backup = parseBackup(JSON.parse(JSON.stringify(makeBackup(original, now))));
  const current: TrackerData = { state: emptyState(), settings: { resumeHashes: {} } };
  assert.deepEqual(mergeBackup(current, backup, now.getTime()), { added: 4, merged: 0 });
  const previous = current.state.applications['eu/example/1'];
  assert.equal(previous.metadata?.permitSupport, 'Yes');
  previous.metadata!.supportEvidence = 'Reviewed local evidence.';
  const same = parseBackup(JSON.parse(JSON.stringify(makeBackup(original, now))));
  assert.deepEqual(mergeBackup(current, same, now.getTime()), { added: 0, merged: 4 });
  assert.equal(previous.metadata!.supportEvidence, 'Reviewed local evidence.');
  assert.equal(previous.events?.length, 3);
  assert.equal(current.settings.resumeHashes[digest], '8.0');
  assert.throws(() => parseBackup({ ...same, applications: [...same.applications, same.applications[0]] }), /invalid or duplicate/);
  assert.throws(() => parseBackup({ ...same, applications: [{ ...same.applications[0], posting: { url: 'https://outside.test' } }] }), /invalid or duplicate/);
});

test('exports both tables without treating captured text as a spreadsheet formula', () => {
  const data = fixture();
  data.state.applications['eu/example/1'].capture.title = '=HYPERLINK("https://example.test")';
  data.state.applications['eu/example/1'].capture.salary = { raw: '60,000 EUR', min: 60000 };
  data.state.applications['eu/example/1'].events!.push(outcome('Referral Reported', '05', '+note'));
  const applications = exportCsv(data, 'applications');
  const events = exportCsv(data, 'events');
  assert.match(applications, /"'=HYPERLINK\(""https:\/\/example\.test""\)"/);
  assert.match(applications, /"60,000 EUR","60000"/);
  assert.match(events, /"Referral Reported"/);
  assert.match(events, /"'\+note"/);
});

test('renders the local dashboard and opens the retained application history', async () => {
  const data = fixture();
  Object.assign(data.state.applications['eu/example/3'], { captureOrigin: 'Email', channel: 'LinkedIn Easy Apply' });
  Object.assign(data.state.applications['eu/example/4'], { captureOrigin: 'Email' });
  data.settings.resumeHashes['b'.repeat(64)] = '8.3';
  data.state.applications['eu/example/4'].capture.resume!.sha256 = 'b'.repeat(64);
  const output = await build({ entryPoints: ['src/options.ts'], bundle: true, write: false, format: 'iife' });
  const markup = await readFile('extension/options.html', 'utf8');
  const manifest = JSON.parse(await readFile('extension/manifest.json', 'utf8')) as { version: string };
  const versionLabel = `Version ${manifest.version}`;
  const browser = new JSDOM(markup, {
    url: 'https://extension.test/options.html', runScripts: 'outside-only',
    beforeParse(window) {
      Object.assign(window, { chrome: {
        runtime: { getManifest: () => manifest, sendMessage: async (message: { type: string; key?: string; metadata?: unknown }) => {
          if (message.type === 'edit-application' && message.key) {
            data.state.applications[message.key].metadata = cleanMetadata(message.metadata);
            return { ok: true };
          }
          assert.equal(message.type, 'read');
          return { ok: true, applications: data.state.applications, settings: data.settings };
        } },
        storage: { onChanged: { addListener: () => undefined } },
      } });
      window.HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
    },
  });
  try {
    browser.window.eval(output.outputFiles[0].text);
    await new Promise<void>(resolve => setImmediate(resolve));
    const { document } = browser.window;
    const settings = document.querySelector<HTMLDialogElement>('#settings')!;
    const settingsButton = document.querySelector<HTMLButtonElement>('#open-settings')!;
    assert.equal(settings.open, false);
    settingsButton.click();
    assert.equal(settings.open, true);
    assert.equal(settings.querySelector('#extension-version')?.textContent, versionLabel);
    assert.equal(settings.querySelector('form[method="dialog"] button')?.getAttribute('aria-label'), 'Close settings');
    settings.open = false;
    settings.dispatchEvent(new browser.window.Event('close'));
    assert.equal(document.activeElement, settingsButton);

    const filters = document.getElementById('dashboard-filters')!;
    const filtersButton = document.querySelector<HTMLButtonElement>('#toggle-filters')!;
    assert.equal(filters.hidden, true);
    assert.equal(filtersButton.getAttribute('aria-expanded'), 'false');
    filtersButton.click();
    assert.equal(filters.hidden, false);
    assert.equal(filtersButton.getAttribute('aria-expanded'), 'true');
    assert.equal(document.getElementById('confirmed')?.textContent, '3');
    const stats = () => Array.from(document.querySelectorAll('#resume-performance-rows tr'), row =>
      Array.from(row.children, cell => cell.textContent));
    assert.deepEqual(stats(), [['8.3', '1', '0', '0%'], ['8.0', '2', '1', '50%']]);
    assert.equal(document.querySelectorAll('#application-rows tr').length, 4);
    document.querySelector<HTMLButtonElement>('.row-button')?.click();
    assert.ok((document.getElementById('details') as HTMLDialogElement).open);
    assert.match(document.getElementById('history')?.textContent ?? '', /Interview Invited.*Rejected/);

    const channel = document.querySelector<HTMLSelectElement>('select[name="channel"]')!;
    for (const [value, count, breakdown] of [
      ['LinkedIn Easy Apply', 1, [['8.0', '1', '0', '0%']]],
      ['Unknown', 1, [['8.3', '1', '0', '0%']]],
      ['Employer Site', 2, [['8.0', '1', '1', '100%']]],
      ['', 4, [['8.3', '1', '0', '0%'], ['8.0', '2', '1', '50%']]],
    ] as const) {
      channel.value = value;
      channel.dispatchEvent(new browser.window.Event('input', { bubbles: true }));
      assert.equal(document.querySelectorAll('#application-rows tr').length, count);
      assert.deepEqual(stats(), breakdown);
    }

    const version = document.querySelector<HTMLSelectElement>('select[name="version"]')!;
    const permit = document.querySelector<HTMLSelectElement>('select[name="permit"]')!;
    const change = (select: HTMLSelectElement, value: string) => {
      select.value = value;
      select.dispatchEvent(new browser.window.Event('input', { bubbles: true }));
    };
    change(version, '8.3');
    assert.deepEqual(stats(), [['8.3', '1', '0', '0%']]);
    filtersButton.click();
    assert.equal(filters.hidden, true);
    assert.equal(filtersButton.textContent, 'Filters (1)');
    assert.deepEqual(stats(), [['8.3', '1', '0', '0%']]);
    filtersButton.click();
    assert.equal(version.value, '8.3');
    change(permit, documentedSupport);
    assert.equal(stats().length, 0);
    assert.equal(document.getElementById('resume-performance-empty')?.hidden, false);
    change(version, '');
    assert.deepEqual(stats(), [['8.0', '1', '1', '100%']]);
    change(permit, '');

    const correction = document.querySelector<HTMLSelectElement>('select[name="resumeVersionOverride"]')!;
    correction.value = '8.3';
    correction.form!.dispatchEvent(new browser.window.Event('submit', { cancelable: true }));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.match(document.getElementById('detail-facts')?.textContent ?? '', /8\.3, manually selected/);
    assert.deepEqual(stats(), [['8.3', '2', '1', '50%'], ['8.0', '1', '0', '0%']]);
    const restored = parseBackup(JSON.parse(JSON.stringify(makeBackup(data))));
    assert.equal(restored.applications.find(app => app.posting.jobId === '1')?.metadata?.resumeVersionOverride, '8.3');
  } finally {
    browser.window.close();
  }
});
