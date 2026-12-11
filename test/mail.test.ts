import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { makeBackup, mergeBackup, parseBackup } from '../src/backup.ts';
import { applicationView, dashboard, timeline } from '../src/dashboard.ts';
import { classifyMail, ingestMail, mailState, recordManualSubmission, recoverApplication } from '../src/mail.ts';
import { postingAt } from '../src/model.ts';
import type { Application } from '../src/model.ts';
import { eligibleMailMetadata } from '../mail/screen.ts';
import { emptyState } from '../src/state.ts';

const now = new Date('2026-12-07T09:00:00.000Z');
const url = 'https://job-boards.greenhouse.io/example/jobs/123456';
const posting = postingAt(new URL(url))!;

function application(): Application {
  return {
    id: 'app', posting, capture: { employer: 'Example Ltd', title: 'Frontend Engineer' },
    attemptedAt: '2026-12-04T09:00:00.000Z', confirmedAt: '2026-12-04T09:10:00.000Z',
  };
}

function raw(id: string, subject: string, body: string, headers = '', receivedAt = now.toISOString()) {
  return {
    messageId: id + '@example.invalid', sender: 'People Team <hiring@example.invalid>', subject, body, headers, receivedAt,
  };
}

async function delivery(...args: Parameters<typeof raw>) {
  const result = await classifyMail(raw(...args));
  assert.ok(result);
  return result;
}

test('screens a shared mailbox by hiring subject or ATS sender before access to message content', () => {
  assert.equal(eligibleMailMetadata('Interview invitation', 'Jane <jane@company.example>'), true);
  assert.equal(eligibleMailMetadata('Application for Frontend Engineer', 'person@company.example'), true);
  assert.equal(eligibleMailMetadata('Application received', 'Ashby <no-reply@ashbyhq.com>'), true);
  assert.equal(eligibleMailMetadata('Your application was received!', 'Bob <no-reply@hibob.com>'), true);
  assert.equal(eligibleMailMetadata('Your application was received!', 'Bob <no-reply@hibob.com.example>'), false);
  assert.equal(eligibleMailMetadata('Application Received', 'Hiring <notifications@pinpoint.email>'), true);
  assert.equal(eligibleMailMetadata('Application Received', 'notifications@pinpoint.email.example'), false);
  assert.equal(eligibleMailMetadata('Application received', 'registrar@school.example'), false);
  assert.equal(eligibleMailMetadata('Your credit card application has been received', 'no-reply@bank.example'), false);
  assert.equal(eligibleMailMetadata('Application received', 'no-reply@ashbyhq.com.example'), false);
  assert.equal(eligibleMailMetadata('Your weekly news from Ashby', 'no-reply@ashbyhq.com'), false);
});

test('recovers a named HiBob receipt without using the candidate session URL', async () => {
  const receipt = raw('hibob', 'Your application was received!',
    'Thank you for applying to the Senior WEB Developer (m/f/d) position at Example Marine. We received your application. https://example.careers.hibob.com/session?token=fixture');
  receipt.sender = 'No-reply (via Bob) <no-reply@hibob.com>';
  const first = await classifyMail(receipt);
  assert.ok(first);
  assert.deepEqual(first.item.postings, []);
  const state = emptyState();
  ingestMail(state, [first, first], now);
  const [app] = Object.values(state.applications);
  assert.equal(app.capture.employer, 'Example Marine');
  assert.equal(app.capture.title, 'Senior WEB Developer (m/f/d)');
  assert.equal(app.posting.provider, 'HiBob');
  assert.equal(app.posting.url, '');
  assert.deepEqual(timeline(app).map(event => event.type), ['Submitted']);
  assert.equal(mailState(state).review.length, 0);
  const second = await classifyMail({ ...receipt, messageId: 'second-hibob@example.invalid' });
  assert.ok(second);
  ingestMail(state, [second], now);
  assert.equal(Object.keys(state.applications).length, 1);
  assert.equal(mailState(state).review.length, 1);
  const backup = makeBackup({ state, settings: { resumeHashes: {} } });
  assert.equal(parseBackup(JSON.parse(JSON.stringify(backup))).applications[0].posting.provider, 'HiBob');
  assert.doesNotMatch(JSON.stringify(backup), /token=fixture/);
});

test('records a submission on an unsupported site and restores its manual evidence', () => {
  const state = emptyState();
  const fields = { employer: 'Example Ltd', title: 'Frontend Engineer', url: 'https://careers.example/jobs/123?session=fixture', submittedAt: now.toISOString() };
  recordManualSubmission(state, fields, now);
  assert.throws(() => recordManualSubmission(state, fields, now), /already recorded/);
  const backup = makeBackup({ state, settings: { resumeHashes: {} } });
  const [app] = parseBackup(JSON.parse(JSON.stringify(backup))).applications;
  assert.equal(app.posting.url, 'https://careers.example/jobs/123');
  assert.equal(app.captureOrigin, 'Manual');
  assert.deepEqual(timeline(app).map(({ type, source }) => [type, source]), [['Submitted', 'Manual']]);
  assert.equal(dashboard([applicationView(app, { resumeHashes: {} })], {}).overall.confirmed, 1);
});

test('matches a receipt by posting, links a reply by thread, and handles retries without duplicating the application', async () => {
  const receipt = await delivery('first', 'Thank you for applying', 'We received your application. ' + url, '', '2026-12-05T12:00:00.000Z');
  const interview = await delivery('second', 'Interview invitation', 'We would like to invite you to an interview.', 'In-Reply-To: <first@example.invalid>');
  const state = { ...emptyState(), applications: { [posting.key]: application() } };
  ingestMail(state, [interview], now);
  assert.equal(mailState(state).review.length, 1);
  ingestMail(state, [receipt, interview], now);
  assert.equal(mailState(state).review.length, 0);
  assert.equal(Object.keys(state.applications).length, 1);
  const app = state.applications[posting.key];
  assert.deepEqual(app.events?.map(event => event.type), ['Submission Confirmed', 'Interview Invited']);
  assert.equal(app.events?.[1].messageReference, 'second@example.invalid');
  const stats = dashboard([applicationView(app, { resumeHashes: {} })], {}, 14, now.getTime());
  assert.equal(stats.overall.confirmed, 1);
  assert.equal(stats.overall.invited, 1);
});

test('uses a unique employer and role, ignores quoted outcomes, and queues an interview with no exact time', async () => {
  const message = await delivery('reject', 'Update about your application for Frontend Engineer at Example Ltd',
    "We won't move forward with your application.\nOn Fri, Hiring wrote:\n> We would like to invite you to an interview.");
  const scheduled = await delivery('booked', 'Your interview is scheduled', 'Please check your calendar. ' + url);
  const weak = await classifyMail(raw('newsletter', 'December product newsletter', 'Ten ways to use our new product.'));
  assert.equal(weak, undefined);
  assert.equal(message.item.outcome, 'Rejected');
  assert.equal(scheduled.item.interviewStartsAt, undefined);
  const state = { ...emptyState(), applications: { [posting.key]: application() } };
  ingestMail(state, [message, scheduled], now);
  assert.equal(state.applications[posting.key].events?.[0].type, 'Rejected');
  assert.equal(mailState(state).review[0].id, scheduled.item.id);
});

test('recovers an email-confirmed application with one direct posting and keeps other unclear receipts in review', async () => {
  const direct = await delivery('receipt', 'Application received', `We received your application. ${url}`);
  const unclear = await delivery('mobile', 'Application received', 'We received your application.');
  const state = emptyState();
  ingestMail(state, [direct, unclear, direct], now);
  const app = state.applications[posting.key];
  assert.equal(app.captureOrigin, 'Email');
  assert.equal(app.capture.resume, undefined);
  assert.deepEqual(timeline(app).map(event => event.type), ['Submitted']);
  assert.equal(mailState(state).review.length, 1);

  const settings = { resumeHashes: {} };
  const backup = parseBackup(JSON.parse(JSON.stringify(makeBackup({ state, settings }, now))));
  const restored = { state: emptyState(), settings };
  mergeBackup(restored, backup);
  mergeBackup(restored, backup);
  assert.equal(restored.state.applications[posting.key].captureOrigin, 'Email');
  assert.equal(restored.state.mail?.review.length, 1);
  assert.equal(restored.state.applications[posting.key].events?.[0].messageReference, 'receipt@example.invalid');
});

test('handles a LinkedIn email without adding browser access, and verifies a reviewed linkless receipt', async () => {
  const linked = await delivery('linkedin', 'Application received',
    'Your application was submitted through LinkedIn Easy Apply. https://www.linkedin.com/jobs/view/1234567890/');
  const noLink = await delivery('no-link', 'Application received', 'We received your application.');
  const state = emptyState();
  const settings = { resumeHashes: {} };
  ingestMail(state, [linked, noLink], now);
  assert.equal(state.applications['linkedin/1234567890'].channel, 'LinkedIn Easy Apply');
  assert.equal(state.applications['linkedin/1234567890'].posting.provider, 'LinkedIn');
  assert.equal(mailState(state).review.length, 1);
  const app = recoverApplication(state, noLink.item, 'Example Studio', 'Senior Frontend Engineer', now);
  assert.ok(app);
  assert.equal(app.posting.url, '');
  assert.equal(app.capture.title, 'Senior Frontend Engineer');
  assert.equal(recoverApplication(state, noLink.item, 'Example Studio', 'Senior Frontend Engineer'), undefined);
  const backup = parseBackup(JSON.parse(JSON.stringify(makeBackup({ state, settings }, now))));
  assert.equal(backup.applications.find(item => item.id === app.id)?.posting.provider, 'Unknown');
});

function callNative(directory: string, request: object): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      '--input-type=module', '-e', "import { runNativeHost } from './mail/host.ts'; await runNativeHost(process.argv[1]);", directory,
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let errors = '';
    child.once('error', reject);
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stderr.on('data', chunk => { errors += chunk; });
    child.once('close', code => {
      if (code !== 0) return reject(new Error(errors || 'Native mail bridge failed.'));
      const packet = Buffer.concat(chunks);
      assert.equal(packet.readUInt32LE(0), packet.length - 4);
      resolve(JSON.parse(packet.subarray(4).toString('utf8')) as Record<string, unknown>);
    });
    const content = Buffer.from(JSON.stringify(request));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(content.length);
    child.stdin.end(Buffer.concat([length, content]));
  });
}

test('transfers a synthetic message over Chrome framing and removes the spool entry only after acknowledgment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'job-mail-test-'));
  const dir = join(root, 'inbox');
  const valid = '10000000-0000-0000-0000-000000000000.json';
  const invalid = '20000000-0000-0000-0000-000000000000.json';
  try {
    await mkdir(dir, { mode: 0o700 });
    await writeFile(join(dir, valid), JSON.stringify(raw('test-bridge', 'Interview invitation', 'Please schedule your interview.')));
    await writeFile(join(dir, invalid), '{');
    const first = await callNative(dir, { type: 'read' });
    assert.equal(first.ok, true);
    assert.equal(first.unreadable, 1);
    assert.equal((first.entries as unknown[]).length, 1);
    assert.deepEqual(await readdir(dir), [valid]);
    assert.equal(await readFile(join(root, 'unreadable', invalid), 'utf8'), '{');
    await assert.rejects(callNative(dir, { type: 'ack', filenames: ['../unreadable/' + invalid] }), /Invalid mail bridge request/);
    await callNative(dir, { type: 'ack', filenames: [valid] });
    assert.equal((await readdir(dir)).length, 0);
    await callNative(dir, { type: 'ack', filenames: [valid] });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test('replays hiring decisions expressed in continuous tense without adding a second event', async () => {
  const state = { ...emptyState(), applications: { [posting.key]: application() } };
  const message = raw('decision', 'Your application at Example Ltd',
    'Thank you for applying for the Frontend Engineer role at Example Ltd. We won’t be moving forward with your application.');
  message.sender = 'Recruiter <person@example.invalid>';
  assert.equal(eligibleMailMetadata(message.subject, message.sender), true);
  const result = await classifyMail(message);
  assert.ok(result);
  assert.equal(result.item.outcome, 'Rejected');
  const oldResult = { ...result, item: { ...result.item, outcome: 'Submission Confirmed' as const } };
  ingestMail(state, [oldResult, result, result], now);
  assert.deepEqual(state.applications[posting.key].events?.map(event => event.type), ['Rejected']);
  const second = await delivery('decision2', 'Thank you for your job application for Frontend Engineer at Example Ltd',
    'Unfortunately, we will not be moving forward with your application at this time.');
  assert.equal(second.item.outcome, 'Rejected');
});

test('recovers a SmartRecruiters confirmation that was previously queued for review', async () => {
  const receipt = raw('smart', 'Thank you for applying to Example Labs',
    'Thank you for submitting your application for the position of Senior Software Engineer, Web Platform. We will review your application and contact you shortly.');
  receipt.sender = 'Example Labs <notification@smartrecruiters.com>';
  assert.equal(eligibleMailMetadata(receipt.subject, receipt.sender), true);
  const result = await classifyMail(receipt);
  assert.ok(result);
  const state = emptyState();
  ingestMail(state, [{ ...result, item: { ...result.item, applicationDetails: undefined } }], now);
  assert.equal(mailState(state).review.length, 1);
  ingestMail(state, [result, result], now);
  assert.equal(mailState(state).review.length, 0);
  const [app] = Object.values(state.applications);
  assert.equal(app.capture.employer, 'Example Labs');
  assert.equal(app.capture.title, 'Senior Software Engineer, Web Platform');
  assert.equal(app.posting.provider, 'SmartRecruiters');
  assert.equal(app.posting.url, '');
  assert.equal(parseBackup(makeBackup({ state, settings: { resumeHashes: {} } })).applications[0].posting.provider, 'SmartRecruiters');
});
