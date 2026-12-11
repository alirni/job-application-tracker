import { captureUrl, MAX_RECEIPT_AGE } from './model.ts';
import type { Application, HiringEvent, Posting } from './model.ts';
import { addEvent, cleanCapture, cleanEvent, cleanMetadata, cleanText, dateStamp } from './state.ts';
import type { Settings, TrackerState } from './state.ts';
import { applicationView, timeline } from './dashboard.ts';
import { cleanMailReview, emailedPosting, mailState, manualPostingUrl } from './mail.ts';
import type { MailState } from './mail.ts';

export interface TrackerData {
  state: TrackerState;
  settings: Settings;
}

export const BACKUP_LIMIT = 10 * 1024 * 1024;

interface Backup {
  format: 'job-application-tracker';
  version: 1;
  exportedAt: string;
  recentDays?: number;
  applications: Application[];
  mail?: MailState;
  resumeHashes: Record<string, string>;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function makeBackup(data: TrackerData, now = new Date()): Backup {
  return {
    format: 'job-application-tracker', version: 1, exportedAt: now.toISOString(),
    mail: data.state.mail,
    applications: Object.values(data.state.applications).map(app => ({
      id: app.id, posting: app.posting, capture: app.capture, attemptedAt: app.attemptedAt,
      confirmedAt: app.confirmedAt, receipt: app.receipt, captureOrigin: app.captureOrigin, channel: app.channel, metadata: app.metadata, events: app.events,
    })),
    resumeHashes: data.settings.resumeHashes, recentDays: data.settings.recentDays,
  };
}

function cleanApplication(raw: unknown): Application | undefined {
  const value = object(raw);
  if (!value) return;
  const id = cleanText(value.id, 100);
  const rawPosting = object(value.posting);
  const rawKey = typeof rawPosting?.key === 'string' ? rawPosting.key : '';
  const rawUrl = typeof rawPosting?.url === 'string' ? rawPosting.url : '';
  const customManual = value.captureOrigin === 'Manual' && /^manual\/[a-f0-9-]{36}$/.test(rawKey)
    && typeof rawPosting?.url === 'string' && (!rawUrl || manualPostingUrl(rawUrl) === rawUrl);
  const posting: Posting | undefined = customManual
    ? { key: rawKey, board: 'Unknown', jobId: '', url: rawUrl, provider: 'Unknown' as const }
    : typeof rawPosting?.url === 'string' && rawPosting.url
    ? emailedPosting(rawPosting.url)
    : value.captureOrigin === 'Email' && typeof rawPosting?.key === 'string' && /^email\/[a-f0-9]{64}$/.test(rawPosting.key)
      ? { key: rawPosting.key, board: 'Unknown', jobId: '', url: '', provider: rawPosting.provider === 'HiBob' || rawPosting.provider === 'SmartRecruiters' ? rawPosting.provider : 'Unknown' as const }
      : undefined;
  const attemptedAt = dateStamp(value.attemptedAt);
  const confirmedAt = dateStamp(value.confirmedAt);
  if (!id || !posting || !attemptedAt || (value.confirmedAt !== undefined && !confirmedAt)
    || (confirmedAt && confirmedAt < attemptedAt) || !object(value.capture)) return;

  const rawReceipt = object(value.receipt);
  const receiptUrl = typeof rawReceipt?.url === 'string' ? captureUrl(rawReceipt.url) : undefined;
  const receiptText = cleanText(rawReceipt?.text, 800);
  const receipt = receiptUrl && receiptText ? {
    url: posting.provider === 'HR Manager' ? posting.url : receiptUrl.origin + receiptUrl.pathname, text: receiptText,
  } : undefined;
  if ((value.receipt !== undefined && !receipt) || (receipt && !confirmedAt)) return;

  const events: HiringEvent[] = [];
  if (value.events !== undefined) {
    if (!Array.isArray(value.events)) return;
    for (const rawEvent of value.events) {
      const event = cleanEvent(rawEvent);
      if (!event || events.some(existing => existing.id === event.id)) return;
      events.push(event);
    }
  }
  return {
    id, posting, attemptedAt, confirmedAt, receipt, events,
    captureOrigin: value.captureOrigin === 'Email' || value.captureOrigin === 'Manual' ? value.captureOrigin : undefined,
    channel: value.channel === 'LinkedIn Easy Apply' ? value.channel : undefined,
    capture: cleanCapture(value.capture), metadata: cleanMetadata(value.metadata),
  };
}

export function parseBackup(value: unknown): Backup {
  const raw = object(value);
  if (raw?.format !== 'job-application-tracker' || raw.version !== 1 || !Array.isArray(raw.applications)) {
    throw new Error('Choose a Job Application Tracker JSON backup.');
  }
  const exportedAt = dateStamp(raw.exportedAt);
  const hashes = object(raw.resumeHashes);
  if (!exportedAt || !hashes) throw new Error('This backup has an invalid header.');
  const resumeHashes: Record<string, string> = {};
  for (const [hash, rawVersion] of Object.entries(hashes)) {
    const version = cleanText(rawVersion, 40);
    if (!/^[a-f0-9]{64}$/.test(hash) || !version) throw new Error('This backup contains an invalid resume version.');
    resumeHashes[hash] = version;
  }
  const ids = new Set<string>();
  const postings = new Set<string>();
  const applications: Application[] = [];
  for (const rawApp of raw.applications) {
    const app = cleanApplication(rawApp);
    if (!app || ids.has(app.id) || postings.has(app.posting.key)) {
      throw new Error('This backup contains an invalid or duplicate application.');
    }
    ids.add(app.id);
    postings.add(app.posting.key);
    applications.push(app);
  }
  const recentDays = raw.recentDays;
  if (recentDays !== undefined && (typeof recentDays !== 'number' || !Number.isInteger(recentDays) || recentDays < 1 || recentDays > 365)) {
    throw new Error('This backup contains an invalid recent window.');
  }
  let mail: MailState | undefined;
  if (raw.mail !== undefined) {
    const fields = object(raw.mail);
    if (!Array.isArray(fields?.review) || !Array.isArray(fields.dismissed)
      || !fields.dismissed.every(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id))) {
      throw new Error('This backup contains invalid email review data.');
    }
    const review = fields.review.map(cleanMailReview);
    if (!review.every(entry => entry !== undefined)) throw new Error('This backup contains an invalid email review item.');
    mail = { review, dismissed: fields.dismissed };
  }
  return { format: 'job-application-tracker', version: 1, exportedAt, applications, resumeHashes, recentDays, mail };
}

export function mergeBackup(data: TrackerData, backup: Backup, now = Date.now()) {
  const occupied = new Set(Object.values(data.state.applications).map(app => app.id));
  let added = 0;
  let merged = 0;
  for (const imported of backup.applications) {
    const current = data.state.applications[imported.posting.key];
    if (current) {
      const activeAttempt = Object.values(data.state.pending).some(
        pending => pending.key === current.posting.key && now - pending.lastAttempt <= MAX_RECEIPT_AGE,
      );
      if (!current.confirmedAt && imported.confirmedAt && !activeAttempt) {
        current.confirmedAt = imported.confirmedAt;
        current.receipt = imported.receipt;
        current.capture = imported.capture;
      }
      current.attemptedAt = current.attemptedAt < imported.attemptedAt ? current.attemptedAt : imported.attemptedAt;
      const known = Object.fromEntries(Object.entries(current.metadata ?? {}).filter(([, value]) => value !== undefined));
      current.metadata = { ...imported.metadata, ...known };
      for (const event of imported.events ?? []) addEvent(current, event);
      merged++;
    } else {
      const app = occupied.has(imported.id) ? { ...imported, id: crypto.randomUUID() } : imported;
      data.state.applications[app.posting.key] = app;
      occupied.add(app.id);
      added++;
    }
  }
  if (backup.mail) {
    const queue = mailState(data.state);
    const attached = new Set(Object.values(data.state.applications).flatMap(app => (app.events ?? []).map(event => event.id)));
    queue.dismissed = [...new Set([...queue.dismissed, ...backup.mail.dismissed])];
    const known = new Set(queue.review.map(item => item.id));
    queue.review = queue.review.filter(item => !queue.dismissed.includes(item.id) && !attached.has('mail:' + item.id));
    for (const item of backup.mail.review) {
      if (known.has(item.id) || queue.dismissed.includes(item.id) || attached.has('mail:' + item.id)) continue;
      queue.review.push(item);
      known.add(item.id);
    }
  }
  data.settings.resumeHashes = { ...backup.resumeHashes, ...data.settings.resumeHashes };
  data.settings.recentDays ??= backup.recentDays;
  return { added, merged };
}

type Cell = string | number | undefined;
function csvCell(value: Cell): string {
  // A spreadsheet must open captured titles and evidence as text.
  const raw = String(value ?? '');
  const safe = typeof value === 'string' && /^[\s\uFEFF]*[=+@-]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function exportCsv(data: TrackerData, kind: 'applications' | 'events'): string {
  const apps = Object.values(data.state.applications);
  const rows: Cell[][] = kind === 'applications' ? [[
    'Application ID', 'Employer', 'Job Title', 'Country', 'Location', 'ATS', 'Employer Job ID',
    'Job URL', 'Application Channel', 'Submitted At', 'Resume Version', 'Resume Filename', 'Resume SHA-256',
    'Requested Salary', 'Salary Minimum', 'Salary Maximum', 'Currency', 'Pay Period', 'Gross or Net',
    'Needs Work Authorization', 'Employer Work Permit Support', 'Support Source', 'Support Evidence', 'Support Evidence URL',
    'Cover Letter Included', 'Referral Status', 'Current Stage',
  ], ...apps.map(app => {
    const view = applicationView(app, data.settings);
    const { salary, resume } = app.capture;
    return [
      app.id, view.employer, view.title, view.country, view.location, view.provider, app.posting.jobId,
      app.posting.url, view.channel, view.submitted, view.version, resume?.filename, resume?.sha256, salary?.raw,
      salary?.min, salary?.max, salary?.currency, salary?.period, salary?.basis, view.needsWorkAuthorization,
      view.permit, view.source, view.supportEvidence, view.supportEvidenceUrl, app.capture.coverLetter, view.referral, view.stage,
    ];
  })] : [[
    'Application ID', 'Event Type', 'Occurred At', 'Recorded At', 'Source', 'Evidence Reference', 'Details', 'Interview Starts At',
  ], ...apps.flatMap(app => timeline(app).map(event => [
    app.id, event.type, event.occurredAt, event.recordedAt, event.source, event.url ?? event.messageReference, event.evidence, event.interviewStartsAt,
  ]))];
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
