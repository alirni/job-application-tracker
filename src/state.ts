import { applicationPage, eventTypes, matchesReceipt, MAX_RECEIPT_AGE, postingAt, receiptStatement, supportSources, supportValues } from './model.ts';
import type { Application, Capture, CaptureMessage, Pending, ApplicationMetadata, HiringEvent, PostingSupport } from './model.ts';

import type { MailState } from './mail.ts';

export interface TrackerState {
  applications: Record<string, Application>;
  pending: Record<string, Pending>;
  mail?: MailState;
}

export interface CaptureContext {
  url: URL;
  tab: number;
  documentId?: string;
}

export interface Settings {
  resumeHashes: Record<string, string>;
  recentDays?: number;
  mailEnabled?: boolean;
}

export function emptyState(): TrackerState {
  return { applications: {}, pending: {} };
}

export function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return;
  const normalized = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return normalized ? normalized.slice(0, max) : undefined;
}

export function cleanPostingSupport(value: unknown): PostingSupport | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== 'object') return;
  const { status, statement } = value as PostingSupport;
  const quote = cleanText(statement, 400);
  if ((status === 'Yes' || status === 'No') && quote && quote === statement) return { status, statement: quote };
}

export function cleanCapture(input: unknown): Capture {
  if (!input || typeof input !== 'object') return {};
  const capture = input as Capture;
  const filename = cleanText(capture.resume?.filename, 255);
  const salaryRaw = cleanText(capture.salary?.raw, 200);
  const safeAmount = (value?: number) => Number.isFinite(value) && value! >= 0 ? value : undefined;
  return {
    employer: cleanText(capture.employer, 180),
    title: cleanText(capture.title, 200),
    location: cleanText(capture.location, 180),
    resume: filename ? {
      filename,
      sha256: typeof capture.resume?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(capture.resume.sha256)
        ? capture.resume.sha256 : undefined,
    } : undefined,
    salary: salaryRaw ? {
      raw: salaryRaw,
      min: safeAmount(capture.salary?.min),
      max: safeAmount(capture.salary?.max),
      currency: cleanText(capture.salary?.currency, 8),
      period: cleanText(capture.salary?.period, 12),
      basis: cleanText(capture.salary?.basis, 8),
    } : undefined,
    coverLetter: capture.coverLetter === 'Yes' ? 'Yes' : undefined,
    needsWorkAuthorization: capture.needsWorkAuthorization === 'Yes' || capture.needsWorkAuthorization === 'No'
      ? capture.needsWorkAuthorization : undefined,
    postingSupport: cleanPostingSupport(capture.postingSupport),
  };
}

export function applyCapture(
  state: TrackerState,
  message: Exclude<CaptureMessage, { type: 'posting-details' | 'tracking-ready' | 'resume-upload' }>,
  context: CaptureContext,
  now: number,
  makeId: () => string = () => crypto.randomUUID(),
): boolean {
  const previous = state.pending[context.tab];
  const stamp = new Date(now).toISOString();

  if (message.type === 'submit') {
    const posting = applicationPage(context.url);
    if (!posting) return false;
    const existing = state.applications[posting.key];
    if (existing?.confirmedAt || existing?.events?.some(event => event.type === 'Submission Confirmed')) return true;
    const capture = cleanCapture(message.capture);
    const selectionId = cleanText(message.selectionId, 80);
    if (previous?.key === posting.key && previous?.selectionId && previous.selectionId === selectionId
      && previous.capture.resume?.filename === capture.resume?.filename && capture.resume) {
      capture.resume.sha256 ??= previous.capture.resume?.sha256;
    }
    state.applications[posting.key] = {
      id: existing?.id ?? makeId(),
      posting,
      capture,
      attemptedAt: existing?.attemptedAt ?? stamp,
      metadata: existing?.metadata,
      events: existing?.events,
    };
    state.pending[context.tab] = {
      key: posting.key, origin: context.url.origin, selectionId,
      documentId: context.documentId, lastAttempt: now, capture,
    };
    return true;
  }

  if (!previous || now - previous.lastAttempt > MAX_RECEIPT_AGE || previous.origin !== context.url.origin) return false;
  const app = state.applications[previous.key];
  if (!app) return false;

  if (message.type === 'resume-digest') {
    if (previous.documentId !== context.documentId || !previous.selectionId
      || previous.selectionId !== message.selectionId || postingAt(context.url)?.key !== previous.key
      || !previous.capture.resume || previous.capture.resume.filename !== message.filename
      || typeof message.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(message.sha256)) return false;
    previous.capture.resume.sha256 = message.sha256;
    const belongsToApp = app.confirmedAt
      ? app.confirmedSelectionId === previous.selectionId
      : Object.values(state.pending).every(other => other.key !== previous.key || other.lastAttempt <= previous.lastAttempt);
    if (belongsToApp && app.capture.resume?.filename === message.filename && app.capture.resume.sha256 !== message.sha256) {
      app.capture.resume.sha256 = message.sha256;
    }
    return true;
  }

  if (message.type !== 'receipt' || typeof message.evidence !== 'string' || receiptStatement(message.evidence) !== message.evidence
    || !matchesReceipt(previous, app, context.url, now, message.referrer, context.documentId)) return false;
  if (!app.confirmedAt) {
    app.confirmedAt = stamp;
    app.confirmedSelectionId = previous.selectionId;
    app.capture = previous.capture;
    app.receipt = { url: app.posting.key.startsWith('external:') ? app.posting.url : context.url.origin + context.url.pathname, text: message.evidence };
  }
  return true;
}

export function resolveResumeVersion(capture: Capture, settings: Settings): string | undefined {
  const digest = capture.resume?.sha256;
  return digest ? settings.resumeHashes[digest] : undefined;
}

function isChoice<T extends string>(value: unknown, choices: readonly T[]): value is T {
  return typeof value === 'string' && choices.includes(value as T);
}

export function cleanMetadata(input: unknown): ApplicationMetadata {
  if (!input || typeof input !== 'object') return {};
  const value = input as ApplicationMetadata;
  return {
    country: cleanText(value.country, 90),
    resumeVersionOverride: cleanText(value.resumeVersionOverride, 40),
    needsWorkAuthorization: isChoice(value.needsWorkAuthorization, supportValues) ? value.needsWorkAuthorization : undefined,
    permitSupport: isChoice(value.permitSupport, supportValues) ? value.permitSupport : undefined,
    supportSource: isChoice(value.supportSource, supportSources) ? value.supportSource : undefined,
    supportEvidence: cleanText(value.supportEvidence, 800),
  };
}

export function dateStamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return;
  const millis = Date.parse(value);
  if (Number.isFinite(millis)) return new Date(millis).toISOString();
}

export function cleanEvent(input: unknown): HiringEvent | undefined {
  if (!input || typeof input !== 'object') return;
  const event = input as HiringEvent;
  const id = cleanText(event.id, 100);
  const occurredAt = dateStamp(event.occurredAt);
  const recordedAt = dateStamp(event.recordedAt);
  const evidence = cleanText(event.evidence, 800);
  const interviewStartsAt = dateStamp(event.interviewStartsAt);
  if (!id || !occurredAt || !recordedAt || !evidence || !isChoice(event.type, eventTypes)
    || !isChoice(event.source, ['Manual', 'Email'] as const)
    || (event.type === 'Interview Scheduled' && !interviewStartsAt)) return;
  return { id, occurredAt, recordedAt, evidence, type: event.type, source: event.source, interviewStartsAt,
    messageReference: event.source === 'Email' ? cleanText(event.messageReference, 300) : undefined };
}

export function addEvent(app: Application, event: HiringEvent): boolean {
  app.events ??= [];
  if (app.events.some(existing => existing.id === event.id
    || (existing.type === event.type && existing.occurredAt === event.occurredAt
      && existing.evidence === event.evidence && existing.interviewStartsAt === event.interviewStartsAt))) {
    return false;
  }
  app.events.push(event);
  return true;
}
