import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import type { Application } from '../src/model.ts';

const optionsUrl = 'chrome-extension://synthetic/options.html';
const id = 'synthetic';

async function background(apiAvailable: boolean, siteAccess = false, initialApps: Record<string, Application> = {}) {
  let listener: (message: object, sender: object, reply: (result: Reply) => void) => void = () => {
    throw new Error('Background listener did not register.');
  };
  interface Reply {
    ok: boolean;
    error?: string;
    accepted?: boolean;
    enabled?: boolean;
    applications?: Record<string, Application>;
    settings?: { mailEnabled?: boolean };
  }
  const hostCalls: string[] = [];
  const badgeTexts = new Map<number | undefined, string>();
  const scripts = new Map<string, { id: string; matches: string[] }>();
  const schedule = new Set<string>();
  let store: Record<string, unknown> = { tracker: { state: { applications: initialApps, pending: {} }, settings: {} } };
  const session: Record<string, unknown> = {};
  const chrome = {
    runtime: {
      id,
      getURL: () => optionsUrl,
      onStartup: { addListener() {} },
      onMessage: { addListener(fn: typeof listener) { listener = fn; } },
      sendNativeMessage: apiAvailable ? async (_host: string, message: { type: string }) => {
        hostCalls.push(message.type);
        return { ok: true, entries: [] };
      } : undefined,
    },
    action: {
      onClicked: { addListener() {} },
      setBadgeText: async ({ tabId, text }: { tabId?: number; text: string }) => { badgeTexts.set(tabId, text); },
    },
    permissions: {
      contains: async () => siteAccess,
      remove: async () => { siteAccess = false; return true; },
    },
    scripting: {
      getRegisteredContentScripts: async () => [...scripts.values()],
      registerContentScripts: async (items: { id: string; matches: string[] }[]) => { for (const item of items) scripts.set(item.id, item); },
      updateContentScripts: async (items: { id: string; matches: string[] }[]) => { for (const item of items) scripts.set(item.id, item); },
      unregisterContentScripts: async () => { scripts.clear(); },
    },
    tabs: { onRemoved: { addListener() {} } },
    alarms: {
      onAlarm: { addListener() {}, hasListener: () => true },
      get: async (name: string) => schedule.has(name),
      create: async (name: string) => { schedule.add(name); },
      clear: async (name: string) => { schedule.delete(name); },
    },
    storage: {
      local: {
        setAccessLevel: async () => undefined,
        get: async () => structuredClone(store),
        set: async (value: Record<string, unknown>) => { store = structuredClone(value); },
      },
      session: {
        get: async (keys: string | string[]) => Object.fromEntries([keys].flat().map(key => [key, structuredClone(session[key])])),
        set: async (value: Record<string, unknown>) => { Object.assign(session, structuredClone(value)); },
        remove: async (keys: string | string[]) => { for (const key of [keys].flat()) delete session[key]; },
      },
    },
  };
  const bundle = await build({ entryPoints: ['src/background.ts'], bundle: true, write: false, format: 'iife' });
  runInNewContext(bundle.outputFiles[0].text, { chrome, crypto, URL });
  const send = (message: object, url = optionsUrl + '#email', tab = 1, documentId = 'document') => new Promise<Reply>(
    resolve => listener(structuredClone(message), { id, url, tab: { id: tab }, frameId: 0, documentId }, resolve),
  );
  return { badgeTexts, hostCalls, schedule, send };
}

test('loads the required Native Messaging bindings with the extension and waits for explicit activation', async () => {
  const manifest = JSON.parse(await readFile('extension/manifest.json', 'utf8')) as {
    permissions: string[];
    optional_permissions?: string[];
  };
  assert.ok(manifest.permissions.includes('nativeMessaging'));
  assert.ok(manifest.permissions.includes('alarms'));
  assert.ok(!manifest.optional_permissions?.includes('nativeMessaging'));

  const worker = await background(true);
  const initial = await worker.send({ type: 'read' });
  assert.equal(initial.settings?.mailEnabled, undefined);
  assert.deepEqual(worker.hostCalls, []);
  const enabled = await worker.send({ type: 'set-mail', enabled: true });
  assert.equal(enabled.ok, true);
  assert.deepEqual(worker.hostCalls, ['ping', 'read']);
  assert.ok(worker.schedule.has('apple-mail-import'));
  const paused = await worker.send({ type: 'set-mail', enabled: false });
  assert.equal(paused.ok, true);
  assert.equal(worker.schedule.size, 0);
});

test('reports direct capture readiness per tab and preserves the email fallback for other pages', async () => {
  const worker = await background(true);
  const form = 'https://jobs.lever.co/example/cd39cc4e-056e-444c-8c17-9f97e34ddbce/apply';
  assert.equal((await worker.send({ type: 'tracking-ready', ready: true }, form, 8)).accepted, true);
  assert.equal(worker.badgeTexts.get(8), '✓');
  assert.equal((await worker.send({ type: 'read' })).ok, true);
  assert.equal(worker.badgeTexts.get(undefined), '×');
  assert.equal((await worker.send({ type: 'set-mail', enabled: true })).ok, true);
  assert.equal(worker.badgeTexts.get(undefined), '!');
  assert.equal(worker.badgeTexts.get(8), '✓');
  assert.equal((await worker.send({ type: 'tracking-ready', ready: false }, form, 8)).accepted, true);
  assert.equal(worker.badgeTexts.get(8), '!');
});

test('restores cross-site registration after reload only when the optional permission is granted', async () => {
  const form = 'https://careers.example.invalid/careers/senior-frontend-engineer/apply';
  const capture = { type: 'tracking-ready', ready: true };
  const allowed = await background(true, true);
  assert.equal((await allowed.send({ type: 'cross-site-status' })).enabled, true);
  assert.equal((await allowed.send(capture, form, 13)).accepted, true);
  assert.equal(allowed.badgeTexts.get(13), '✓');
  assert.equal((await allowed.send({ type: 'set-cross-site', enabled: false })).ok, true);
  assert.equal((await allowed.send(capture, form, 13)).accepted, false);
  const denied = await background(true);
  assert.equal((await denied.send({ type: 'cross-site-status' })).enabled, false);
  assert.equal((await denied.send(capture, form, 13)).accepted, false);
});

test('explains how to recover if the running Chrome context has no native API', async () => {
  const worker = await background(false);
  const result = await worker.send({ type: 'set-mail', enabled: true });
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /Reload Job Application Tracker/);
  const status = await worker.send({ type: 'read' });
  assert.equal(status.settings?.mailEnabled, undefined);
  assert.equal(worker.schedule.size, 0);
});

test('carries posting details to their form in the same tab and never attaches them to another posting', async () => {
  const worker = await background(false);
  const listing = 'https://jobs.lever.co/example/cd39cc4e-056e-444c-8c17-9f97e34ddbce';
  const other = 'https://jobs.lever.co/example/984d1e7c-a35e-4707-9ac0-47d946513bb9';
  const support = { status: 'Yes', statement: 'Visa sponsorship is available for this role.' };
  const details = { location: 'Bucharest', postingSupport: support };
  assert.equal((await worker.send({ type: 'posting-details', details }, listing)).accepted, true);
  assert.equal(Object.keys((await worker.send({ type: 'read' })).applications ?? {}).length, 0);
  assert.equal((await worker.send({ type: 'submit', capture: {} }, other + '/apply')).accepted, true);
  assert.equal((await worker.send({ type: 'submit', capture: {} }, listing + '/apply', 2)).accepted, true);
  const readPosting = async (url: string) => Object.values((await worker.send({ type: 'read' })).applications ?? {})
    .find(app => app.posting.url === url)?.capture;
  assert.equal((await readPosting(other))?.location, undefined);
  assert.equal((await readPosting(listing))?.postingSupport, undefined);
  assert.equal((await readPosting(listing))?.location, undefined);
  assert.equal((await worker.send({ type: 'submit', capture: {} }, listing + '/apply')).accepted, true);
  assert.deepEqual((await readPosting(listing))?.postingSupport, support);
  assert.equal((await readPosting(listing))?.location, 'Bucharest');
  assert.equal((await worker.send({ type: 'submit', capture: { location: 'Cluj-Napoca', postingSupport: null } }, listing + '/apply')).accepted, true);
  assert.equal((await readPosting(listing))?.postingSupport, null);
  assert.equal((await readPosting(listing))?.location, 'Cluj-Napoca');
});

test('uses only the matching Pinpoint listing to fill in an application opened in a new tab', async () => {
  const worker = await background(false, true);
  const listing = 'https://example.pinpointhq.com/en/postings/00000000-1234-5678-9876-000000000001';
  const other = 'https://example.pinpointhq.com/en/postings/00000000-1234-5678-9876-000000000002';
  const details = { employer: 'Example', title: 'Frontend Engineer', location: 'Portugal' };
  assert.equal((await worker.send({ type: 'posting-details', details }, listing, 1)).accepted, true);
  assert.equal((await worker.send({ type: 'submit', capture: {} }, other + '/applications/new', 2)).accepted, true);
  assert.equal((await worker.send({ type: 'submit', capture: {} }, listing + '/applications/new', 3)).accepted, true);
  const apps = Object.values((await worker.send({ type: 'read' })).applications ?? {});
  assert.equal(apps.find(app => app.posting.url === other)?.capture.location, undefined);
  assert.equal(apps.find(app => app.posting.url === listing)?.capture.location, 'Portugal');
});

test('adds the exact public listing and location to an email-only SmartRecruiters row', async () => {
  const key = 'email/' + 'a'.repeat(64);
  const app: Application = {
    id: 'existing-row',
    posting: { key, url: '', provider: 'SmartRecruiters', board: 'Unknown', jobId: '' },
    capture: { employer: 'Example', title: 'Senior Software Engineer, Web Platform' },
    captureOrigin: 'Email',
    attemptedAt: '2026-12-09T12:09:00.000Z',
    events: [{
      id: 'mail:receipt', type: 'Submission Confirmed', source: 'Email', evidence: 'Receipt',
      occurredAt: '2026-12-09T12:09:00.000Z', recordedAt: '2026-12-09T12:11:00.000Z',
    }],
  };
  const worker = await background(false, true, { [key]: app });
  const listing = 'https://jobs.smartrecruiters.com/oneclick-ui/company/Example/publication/00000000-1234-5678-9876-000000000001';
  const details = { ...app.capture, title: 'Senior Software Engineer - Web Platform', location: 'Oslo, Norway' };
  assert.equal((await worker.send({ type: 'posting-details', details }, listing)).accepted, true);
  const rows = Object.values((await worker.send({ type: 'read' })).applications ?? {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, app.id);
  assert.equal(rows[0].posting.url, listing);
  assert.equal(rows[0].capture.location, 'Oslo, Norway');
  assert.equal(rows[0].events?.[0].occurredAt, app.events?.[0].occurredAt);
});

test('shows the ready badge on the HR Manager application after cross-site tracking is enabled', async () => {
  const worker = await background(true, true);
  const form = 'https://candidate.hr-manager.net/ApplicationForm/SinglePageApplicationForm.aspx?cid=1234&ProjectId=123456';
  assert.equal((await worker.send({ type: 'tracking-ready', ready: true }, form, 10)).accepted, true);
  assert.equal(worker.badgeTexts.get(10), '✓');
});

test('keeps an exact CV digest through an HR Manager upload and a full form navigation', async () => {
  const worker = await background(true, true);
  const root = 'https://candidate.hr-manager.net/ApplicationForm/SinglePageApplicationForm.aspx?cid=1234&ProjectId=';
  const job = root + '123456';
  const alternate = root + '345678';
  const filename = 'Frontend Engineer.pdf';
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  const selected = (id: string) => ({ type: 'resume-upload', selection: { filename, id } });
  const digest = (selectionId: string, sha256: string) => ({ type: 'resume-digest', filename, selectionId, sha256 });
  const submit = { type: 'submit', capture: { resume: { filename } } };
  assert.equal((await worker.send(selected('older'), job, 7, 'upload')).accepted, true);
  assert.equal((await worker.send(digest('older', hashA), job, 7, 'upload')).accepted, true);
  assert.equal((await worker.send(submit, job, 7, 'after-first-upload')).accepted, true);
  const apps = async () => Object.values((await worker.send({ type: 'read' })).applications ?? {});
  assert.equal((await apps()).find(app => app.posting.url === job)?.capture.resume?.sha256, hashA);
  assert.equal((await worker.send(submit, alternate, 7, 'other-project')).accepted, true);
  assert.equal((await worker.send(submit, job, 8, 'other-tab')).accepted, true);
  assert.equal((await apps()).find(app => app.posting.url === job)?.capture.resume?.sha256, undefined);
  assert.equal((await worker.send(selected('current'), job, 7, 'upload')).accepted, true);
  assert.equal((await worker.send(digest('older', hashA), job, 7, 'upload')).accepted, false);
  assert.equal((await worker.send(submit, job, 7, 'after-upload')).accepted, true);
  assert.equal((await apps()).find(app => app.posting.url === job)?.capture.resume?.sha256, undefined);
  assert.equal((await worker.send(digest('current', hashB), job, 7, 'upload')).accepted, true);
  assert.equal((await apps()).find(app => app.posting.url === job)?.capture.resume?.sha256, hashB);
  assert.equal((await apps()).find(app => app.posting.url === alternate)?.capture.resume?.sha256, undefined);
  assert.equal((await worker.send({ type: 'resume-upload' }, job, 7, 'after-upload')).accepted, true);
  assert.equal((await worker.send(submit, job, 7, 'after-removal')).accepted, true);
  assert.equal((await apps()).find(app => app.posting.url === job)?.capture.resume?.sha256, undefined);
});

test('reports the exact registered résumé before submit and stores that same fingerprint', async () => {
  const worker = await background(false);
  const job = 'https://jobs.ashbyhq.com/example/00000000-1234-5678-9876-000000000001/application';
  const file = { filename: 'Resume.pdf', sha256: 'a'.repeat(64) };
  const observation = { type: 'tracking-ready', ready: true, resume: file };
  assert.equal((await worker.send(observation, job, 12)).accepted, true);
  assert.equal(worker.badgeTexts.get(12), 'CV?');
  assert.equal((await worker.send({ type: 'register-resume', sha256: file.sha256, version: '8.3' })).ok, true);
  await worker.send(observation, job, 12);
  assert.equal(worker.badgeTexts.get(12), '8.3');
  await worker.send({ type: 'submit', capture: { resume: file } }, job, 12);
  const [app] = Object.values((await worker.send({ type: 'read' })).applications ?? {});
  assert.equal(app.capture.resume?.sha256, file.sha256);
});
