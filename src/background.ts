import { BACKUP_LIMIT, mergeBackup, parseBackup } from './backup.ts';
import type { TrackerData } from './backup.ts';
import { applicationPage, captureUrl, postingAt, providerAt } from './model.ts';
import { disableCrossSiteTracking, ensureCrossSiteRegistration } from './cross-site.ts';
import { applyMail, cleanDelivery, emailOutcomeTypes, ingestMail, MAIL_ALARM, MAIL_BATCH, MAIL_HOST, mailState, recordManualSubmission, recoverApplication, words } from './mail.ts';
import type { MailDelivery } from './mail.ts';
import type { CaptureMessage, PostingDetails } from './model.ts';
import { addEvent, applyCapture, cleanCapture, cleanEvent, cleanMetadata, cleanPostingSupport, cleanText, emptyState, resolveResumeVersion } from './state.ts';

const STORAGE_KEY = 'tracker';
const POSTING_DETAILS_MAX_AGE = 30 * 60 * 1000;
const resumeSessionKey = (tab: number) => `resume-selection:${tab}`;
const maxResumeAge = 2 * 60 * 60 * 1000;
interface ResumeSelection {
  key: string;
  documentId?: string;
  id: string;
  filename: string;
  seenAt: number;
  sha256?: string;
}

const postingSessionKey = (tab: number) => `posting-details:${tab}`;
const pinpointListingsKey = 'pinpoint-listing-details';
interface SessionPostingDetails {
  key: string;
  seenAt: number;
  details: PostingDetails;
}
let storageJob: Promise<unknown> = Promise.resolve();

function serial<T>(operation: () => Promise<T>): Promise<T> {
  const job = storageJob.then(operation);
  storageJob = job.catch(() => undefined);
  return job;
}

async function readLocal(): Promise<TrackerData> {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const old = stored[STORAGE_KEY] as TrackerData | undefined;
  return {
    state: old?.state ?? emptyState(),
    settings: { resumeHashes: old?.settings?.resumeHashes ?? {}, recentDays: old?.settings?.recentDays, mailEnabled: old?.settings?.mailEnabled },
  };
}

function saveLocal(data: TrackerData) {
  return chrome.storage.local.set({ [STORAGE_KEY]: data });
}

chrome.action.onClicked.addListener(() => { void chrome.runtime.openOptionsPage(); });
type BadgeState = 'ready' | 'fallback' | 'offline';
let fallbackBadge: Exclude<BadgeState, 'ready'> = 'fallback';
const badges: Record<BadgeState, { color: string; text: string; title: string }> = {
  ready: { color: '#147246', text: '✓', title: 'Application form detected. No résumé verified yet.' },
  fallback: { color: '#ad5000', text: '!', title: 'No application form detected on this tab. Use email or record a submission in the tracker.' },
  offline: { color: '#a62323', text: '×', title: 'No application form detected on this tab and email import is unavailable. Open the tracker to check or record a submission.' },
};

async function setTrackingBadge(state: BadgeState, tabId?: number, badge = badges[state]) {
  await Promise.all([
    chrome.action.setBadgeText?.({ tabId, text: badge.text }),
    chrome.action.setBadgeBackgroundColor?.({ tabId, color: badge.color }),
    chrome.action.setTitle?.({ tabId, title: badge.title }),
  ]);
}

async function updateFallbackTab(tabId: number) {
  const text = await chrome.action.getBadgeText?.({ tabId });
  if (!text || text === badges.fallback.text || text === badges.offline.text) await setTrackingBadge(fallbackBadge, tabId);
}

function setFallbackBadge(state: typeof fallbackBadge) {
  return serial(async () => {
    fallbackBadge = state;
    await setTrackingBadge(state);
    const tabs = await chrome.tabs.query?.({ active: true }) ?? [];
    await Promise.all(tabs.flatMap(({ id }) => id === undefined ? [] : [updateFallbackTab(id)]));
  });
}
chrome.tabs.onUpdated?.addListener((tabId, change) => {
  if (change.status === 'loading') void serial(() => setTrackingBadge(fallbackBadge, tabId)).catch(() => undefined);
});
chrome.tabs.onActivated?.addListener(({ tabId }) => { void serial(() => updateFallbackTab(tabId)).catch(() => undefined); });
chrome.tabs.onRemoved.addListener(tabId => {
  void serial(async () => {
    await chrome.storage.session.remove([postingSessionKey(tabId), resumeSessionKey(tabId)]);
    const data = await readLocal();
    if (!data.state.pending[tabId]) return;
    delete data.state.pending[tabId];
    await saveLocal(data);
  }).catch(() => undefined);
});
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

let mailJob: Promise<number> | undefined;
let mailStatus = '';

async function bridge(message: object): Promise<Record<string, unknown>> {
  if (typeof chrome.runtime.sendNativeMessage !== 'function') {
    throw new Error('Chrome has not loaded Native Messaging. Reload Job Application Tracker in chrome://extensions, then reopen the dashboard.');
  }
  let reply: Record<string, unknown> | undefined;
  try {
    reply = await chrome.runtime.sendNativeMessage(MAIL_HOST, message) as Record<string, unknown> | undefined;
  } catch (error) {
    if (error instanceof Error && /native messaging host (?:not found|is forbidden)|no such native application/i.test(error.message)) {
      throw new Error('Install the local Apple Mail bridge for this extension ID first.');
    }
    throw error;
  }
  if (!reply?.ok) throw new Error(typeof reply?.error === 'string' ? reply.error : 'Apple Mail bridge did not respond.');
  return reply;
}

async function pollMail(): Promise<number> {
  const enabled = await serial(async () => (await readLocal()).settings.mailEnabled);
  if (!enabled) throw new Error('Enable the Apple Mail bridge first.');
  const reply = await bridge({ type: 'read' });
  if (!Array.isArray(reply.entries) || reply.entries.length > MAIL_BATCH) throw new Error('Apple Mail bridge returned an invalid queue.');
  const acknowledged: string[] = [];
  const deliveries: MailDelivery[] = [];
  for (const entry of reply.entries) {
    if (typeof entry?.filename !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/i.test(entry.filename)) continue;
    if (entry.delivery !== null) {
      const delivery = cleanDelivery(entry.delivery);
      if (!delivery) continue;
      deliveries.push(delivery);
    }
    acknowledged.push(entry.filename);
  }
  if (deliveries.length) {
    const saved = await serial(async () => {
      const data = await readLocal();
      if (!data.settings.mailEnabled) return false;
      ingestMail(data.state, deliveries);
      await saveLocal(data);
      return true;
    });
    if (!saved) return 0;
  }
  if (acknowledged.length) await bridge({ type: 'ack', filenames: acknowledged });
  mailStatus = reply.unreadable
    ? 'One or more invalid queue files were moved to the local unreadable folder.'
    : 'Local bridge connected.';
  return deliveries.length;
}

function refreshMail() {
  if (mailJob) return mailJob;
  mailJob = pollMail().then(count => {
    void setFallbackBadge('fallback').catch(() => undefined);
    return count;
  }).catch((error: unknown) => {
    mailStatus = error instanceof Error ? error.message : 'Could not check Apple Mail.';
    void setFallbackBadge('offline').catch(() => undefined);
    throw error;
  }).finally(() => { mailJob = undefined; });
  return mailJob;
}

function onMailAlarm(alarm: chrome.alarms.Alarm) {
  if (alarm.name === MAIL_ALARM) void refreshMail().catch(() => undefined);
}

chrome.alarms?.onAlarm.addListener(onMailAlarm);

async function configureAlarm(enabled: boolean) {
  if (!chrome.alarms) return;
  if (!chrome.alarms.onAlarm.hasListener(onMailAlarm)) chrome.alarms.onAlarm.addListener(onMailAlarm);
  if (enabled) {
    if (!await chrome.alarms.get(MAIL_ALARM)) await chrome.alarms.create(MAIL_ALARM, { periodInMinutes: 2 });
  } else {
    await chrome.alarms.clear(MAIL_ALARM);
  }
}

async function restartMail() {
  const enabled = (await serial(readLocal)).settings.mailEnabled;
  await configureAlarm(Boolean(enabled));
  if (enabled) await refreshMail();
  else await setFallbackBadge('offline');
}
chrome.runtime.onStartup.addListener(() => { void restartMail().catch(() => undefined); });
void restartMail().catch(() => undefined);
void ensureCrossSiteRegistration().catch(() => undefined);
chrome.runtime.onInstalled?.addListener(() => { void ensureCrossSiteRegistration().catch(() => undefined); });


type PageMessage = { type: 'read' }
  | { type: 'cross-site-status' }
  | { type: 'set-cross-site'; enabled: boolean }
  | { type: 'record-submission'; employer: unknown; title: unknown; url: unknown; submittedAt: unknown }
  | { type: 'register-resume'; sha256: string; version: string }
  | { type: 'edit-application'; key: string; metadata: unknown }
  | { type: 'add-event'; key: string; event: Record<string, unknown> }
  | { type: 'restore'; backup: string }
  | { type: 'set-recent-days'; days: number }
  | { type: 'set-mail'; enabled: boolean }
  | { type: 'check-mail' }
  | { type: 'dismiss-mail'; id: string }
  | { type: 'recover-mail'; id: string; employer: string; title: string }
  | { type: 'resolve-mail'; id: string; key: string; outcome: string; interviewStartsAt?: string };

async function handlePage(message: PageMessage) {
  if (message.type === 'cross-site-status') return { ok: true, enabled: await ensureCrossSiteRegistration() };
  if (message.type === 'set-cross-site') {
    if (message.enabled) {
      if (!await ensureCrossSiteRegistration()) throw new Error('Chrome has not granted cross-site tracking access.');
    } else {
      await disableCrossSiteTracking();
    }
    return { ok: true };
  }
  if (message.type === 'check-mail') return { ok: true, count: await refreshMail() };
  if (message.type === 'set-mail') {
    if (message.enabled === true) await bridge({ type: 'ping' });
    await serial(async () => {
      const data = await readLocal();
      data.settings.mailEnabled = message.enabled === true;
      await saveLocal(data);
    });
    await configureAlarm(message.enabled === true);
    if (message.enabled) await refreshMail();
    else {
      mailStatus = '';
      await setFallbackBadge('offline');
    }
    return { ok: true };
  }
  return await serial(async () => {
    const data = await readLocal();
    switch (message.type) {
      case 'read':
        return { ok: true, applications: data.state.applications, settings: data.settings,
          emailReview: data.state.mail?.review ?? [], mail: data.state.mail, mailStatus };
      case 'record-submission':
        recordManualSubmission(data.state, message);
        break;
      case 'register-resume': {
        const version = cleanText(message.version, 40);
        const digest = message.sha256;
        if (!version || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
          throw new Error('Choose a resume file and enter its version.');
        }
        data.settings.resumeHashes[digest] = version;
        break;
      }
      case 'edit-application':
      case 'add-event': {
        const key = message.key;
        const app = typeof key === 'string' && Object.hasOwn(data.state.applications, key)
          ? data.state.applications[key] : undefined;
        if (!app) throw new Error('The application could not be found.');
        if (message.type === 'edit-application') {
          const metadata = cleanMetadata(message.metadata);
          const version = metadata.resumeVersionOverride;
          if (version && version !== app.metadata?.resumeVersionOverride && !Object.values(data.settings.resumeHashes).includes(version)) {
            throw new Error('Choose a registered resume version.');
          }
          app.metadata = metadata;
        } else {
          const event = cleanEvent({
            ...message.event, id: crypto.randomUUID(), recordedAt: new Date().toISOString(), source: 'Manual',
          });
          if (!event) throw new Error('Enter the event, its date, and the supporting evidence. Scheduled interviews also need a start time.');
          if (Date.parse(event.occurredAt) > Date.now()) throw new Error('The event date must be in the past.');
          if (!addEvent(app, event)) throw new Error('This event is already in the application history.');
        }
        break;
      }
      case 'dismiss-mail':
      case 'recover-mail':
      case 'resolve-mail': {
        const queue = mailState(data.state);
        const item = queue.review.find(entry => entry.id === message.id);
        if (!item) throw new Error('This message has already been reviewed.');
        if (message.type === 'resolve-mail') {
          const key = message.key;
          const app = typeof key === 'string' && Object.hasOwn(data.state.applications, key)
            ? data.state.applications[key] : undefined;
          const outcome = emailOutcomeTypes.find(type => type === message.outcome);
          if (!app || !outcome) throw new Error('Choose an application and the outcome supported by the message.');
          if (!applyMail(app, item, outcome, message.interviewStartsAt)) throw new Error('Enter the scheduled interview time.');
        } else if (message.type === 'recover-mail') {
          const employer = cleanText(message.employer, 180);
          const title = cleanText(message.title, 200);
          if (!employer || !title || !recoverApplication(data.state, item, employer, title)) {
            throw new Error('Enter the employer and exact job title. If the application is already tracked, link the email to that entry.');
          }
        } else {
          queue.dismissed.push(item.id);
        }
        queue.review = queue.review.filter(entry => entry.id !== item.id);
        ingestMail(data.state, []);
        break;
      }
      case 'set-recent-days':
        if (!Number.isInteger(message.days) || message.days < 1 || message.days > 365) {
          throw new Error('Set the recent window between 1 and 365 days.');
        }
        data.settings.recentDays = message.days;
        break;
      case 'restore': {
        if (typeof message.backup !== 'string' || new TextEncoder().encode(message.backup).byteLength > BACKUP_LIMIT) {
          throw new Error('Choose a JSON backup no larger than 10 MB.');
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(message.backup);
        } catch {
          throw new Error('This file is not valid JSON.');
        }
        const result = mergeBackup(data, parseBackup(parsed));
        await saveLocal(data);
        return { ok: true, ...result };
      }
      default:
        return { ok: false };
    }
    await saveLocal(data);
    return { ok: true };
  });
}

chrome.runtime.onMessage.addListener((message: CaptureMessage | PageMessage, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !message || typeof message !== 'object') return false;
  if (sender.url?.split(/[?#]/, 1)[0] === chrome.runtime.getURL('options.html')) {
    void handlePage(message as PageMessage).then(reply, (error: unknown) => {
      reply({ ok: false, error: error instanceof Error ? error.message : 'The request failed.' });
    });
    return true;
  }
  const url = sender.url && captureUrl(sender.url);
  const tab = sender.tab?.id;
  if (!url || tab === undefined || sender.frameId !== 0) return false;
  const context = { url, tab, documentId: sender.documentId };
  void serial(async () => {
    const now = Date.now();
    if (!providerAt(url) && !await ensureCrossSiteRegistration()) {
      await setTrackingBadge(fallbackBadge, tab);
      return false;
    }
    const capture = message as CaptureMessage;
    const sessionKey = postingSessionKey(tab);
    if (capture.type === 'posting-details') {
      const posting = postingAt(url);
      const employer = cleanText(capture.details?.employer, 180);
      const title = cleanText(capture.details?.title, 200);
      const location = cleanText(capture.details?.location, 180);
      const postingSupport = cleanPostingSupport(capture.details?.postingSupport);
      if (!posting || url.pathname.replace(/\/$/, '').toLowerCase() !== new URL(posting.url).pathname.toLowerCase()
        || (!employer && !title && !location && postingSupport === undefined)) return false;
      const cached: SessionPostingDetails = { key: posting.key, seenAt: now, details: { employer, title, location, postingSupport } };
      await chrome.storage.session.set({ [sessionKey]: cached });
      if (posting.provider === 'Pinpoint') {
        const listings = (await chrome.storage.session.get(pinpointListingsKey))[pinpointListingsKey] as SessionPostingDetails[] | undefined;
        await chrome.storage.session.set({ [pinpointListingsKey]: [cached, ...(listings ?? [])
          .filter(listing => listing.key !== posting.key && now - listing.seenAt <= POSTING_DETAILS_MAX_AGE)].slice(0, 20) });
      }
      if (posting.provider === 'Pinpoint' || posting.provider === 'SmartRecruiters') {
        const data = await readLocal();
        let app = data.state.applications[posting.key];
        if (!app && posting.provider === 'SmartRecruiters' && employer && title && location) {
          const candidates = Object.values(data.state.applications).filter(candidate =>
            candidate.captureOrigin === 'Email' && candidate.posting.provider === posting.provider
            && !candidate.posting.url && candidate.capture.employer && words(candidate.capture.employer) === words(employer)
            && candidate.capture.title && words(candidate.capture.title) === words(title),
          );
          if (candidates.length === 1) {
            [app] = candidates;
            delete data.state.applications[app.posting.key];
            app.posting = posting;
            data.state.applications[posting.key] = app;
            app.capture.location ||= location;
            await saveLocal(data);
            return true;
          }
        }
        if (app && ((employer && !app.capture.employer) || (title && !app.capture.title) || (location && !app.capture.location))) {
          app.capture.employer ||= employer;
          app.capture.title ||= title;
          app.capture.location ||= location;
          await saveLocal(data);
        }
      }
      return true;
    }
    if (capture.type === 'submit' && capture.capture
      && (!capture.capture.location || !capture.capture.title || !capture.capture.employer || capture.capture.postingSupport === undefined)) {
      const posting = applicationPage(url);
      const keys = posting?.provider === 'Pinpoint' ? [sessionKey, pinpointListingsKey] : [sessionKey];
      const stored = await chrome.storage.session.get(keys);
      const sameTab = stored[sessionKey] as SessionPostingDetails | undefined;
      const listings = stored[pinpointListingsKey] as SessionPostingDetails[] | undefined;
      const cached = sameTab?.key === posting?.key ? sameTab : listings?.find(listing => listing.key === posting?.key);
      if (cached && posting?.key === cached.key && now - cached.seenAt <= POSTING_DETAILS_MAX_AGE) {
        capture.capture.employer ||= cached.details.employer;
        capture.capture.title ||= cached.details.title;
        capture.capture.location ||= cached.details.location;
        if (capture.capture.postingSupport === undefined) capture.capture.postingSupport = cached.details.postingSupport;
      }
    }
    const posting = applicationPage(url);
    const selectionKey = resumeSessionKey(tab);
    let storedSelection: ResumeSelection | undefined;
    if (posting && (capture.type === 'resume-upload' || capture.type === 'resume-digest'
      || (capture.type === 'submit' && capture.capture?.resume) || (capture.type === 'tracking-ready' && capture.resume))) {
      const value = (await chrome.storage.session.get(selectionKey))[selectionKey] as ResumeSelection | undefined;
      if (value?.key === posting.key && now - value.seenAt <= maxResumeAge) storedSelection = value;
    }
    if (capture.type === 'resume-upload') {
      if (posting?.provider !== 'HR Manager') return false;
      const id = cleanText(capture.selection?.id, 80);
      const filename = cleanText(capture.selection?.filename, 255);
      if (id && filename) {
        const selection: ResumeSelection = { key: posting.key, documentId: context.documentId, id, filename, seenAt: now };
        await chrome.storage.session.set({ [selectionKey]: selection });
      } else if (storedSelection) await chrome.storage.session.remove(selectionKey);
      return true;
    }

    const attached = capture.type === 'submit' ? capture.capture?.resume
      : capture.type === 'tracking-ready' ? capture.resume : undefined;
    if ((capture.type === 'submit' || capture.type === 'tracking-ready') && attached && storedSelection
      && storedSelection.filename === cleanText(attached.filename, 255)) {
      const matches = posting?.provider === 'HR Manager'
        || (capture.selectionId === storedSelection.id && context.documentId === storedSelection.documentId);
      if (matches) {
        capture.selectionId = storedSelection.id;
        attached.sha256 ??= storedSelection.sha256;
      }
    }

    if (capture.type === 'tracking-ready') {
      if (!posting || capture.ready !== true) {
        await setTrackingBadge(fallbackBadge, tab);
      } else if (!attached) {
        await setTrackingBadge('ready', tab);
      } else {
        const resume = cleanCapture({ resume: attached });
        const version = resolveResumeVersion(resume, (await readLocal()).settings);
        const validLabel = version && /^[a-z0-9.]{1,4}$/i.test(version) ? version : 'CV✓';
        await setTrackingBadge('ready', tab, version ? {
          ...badges.ready, text: validLabel, title: `Résumé version ${version} verified for this application.`,
        } : {
          color: badges.fallback.color, text: 'CV?', title: resume.resume?.sha256
            ? 'Résumé fingerprint detected. Register this file to assign a version.'
            : 'Résumé attachment detected. Its fingerprint could not be verified.',
        });
      }
      return true;
    }

    const data = await readLocal();
    let digestStored = false;
    let captureContext = context;
    if (capture.type === 'resume-digest' && posting && /^[a-f0-9]{64}$/.test(capture.sha256)) {
      const id = cleanText(capture.selectionId, 80);
      const filename = cleanText(capture.filename, 255);
      const isUpload = posting.provider === 'HR Manager';
      const matches = storedSelection?.id === id && storedSelection?.filename === filename
        && storedSelection?.documentId === context.documentId;
      if (id && filename && (!isUpload || matches)) {
        const selection: ResumeSelection = { key: posting.key, documentId: context.documentId, id, filename, seenAt: now, sha256: capture.sha256 };
        await chrome.storage.session.set({ [selectionKey]: selection });
        digestStored = true;
        const attempt = data.state.pending[tab];
        if (isUpload && attempt?.key === posting.key && attempt.selectionId === id) {
          captureContext = { ...context, documentId: attempt.documentId };
        }
      }
    }
    const accepted = applyCapture(data.state, capture, captureContext, now);
    if (accepted) await saveLocal(data);
    return accepted || digestStored;
  }).then(accepted => reply({ accepted }), () => reply({ accepted: false }));
  return true;
});
