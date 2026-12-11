import { externalPostingAt, hasExternalPostingId, postingAt, supportedUrl } from './model.ts';
import type { Application, HiringEventType, Posting } from './model.ts';
import { cleanText, dateStamp } from './state.ts';
import type { TrackerState } from './state.ts';

export const MAIL_HOST = 'com.job_application_tracker.mail';
export const MAIL_ALARM = 'apple-mail-import';
export const MAIL_BATCH = 20;

export type EmailOutcome = Exclude<HiringEventType, 'Referral Requested'>;

export interface MailReview {
  id: string;
  messageId?: string;
  receivedAt: string;
  subject: string;
  senderDomain?: string;
  outcome?: EmailOutcome;
  evidence: string;
  interviewStartsAt?: string;
  channel?: 'LinkedIn Easy Apply';
  postings: Posting[];
  references: string[];
  hiBobApplication?: { employer: string; title: string };
  applicationDetails?: { employer: string; title: string };
}

export interface MailDelivery {
  item: MailReview;
  matchingText: string;
}

export interface MailState {
  review: MailReview[];
  dismissed: string[];
}

const rules: { type: EmailOutcome; detail: string; pattern: RegExp }[] = [
  { type: 'Rejected', detail: 'The employer explicitly declined to proceed.',
    pattern: /\b(?:we (?:will not|won['’]t|are unable to|cannot) (?:be able to )?(?:be )?(?:mov(?:e|ing) forward|proceed(?:ing)?)|we (?:have )?decided (?:not to (?:move forward|proceed)|to move forward with other candidates)|your application (?:was|has been) (?:unsuccessful|rejected))\b/i },
  { type: 'Interview Scheduled', detail: 'The message states that an interview has been scheduled.',
    pattern: /\b(?:(?:your |the )?interview (?:is|has been|was) (?:scheduled|confirmed|booked)|we(?:'ve| have) (?:scheduled|booked) (?:your|an) interview)\b/i },
  { type: 'Interview Invited', detail: 'The employer explicitly invited the applicant to an interview.',
    pattern: /\b(?:interview invitation|invitation to interview|we(?:'d| would) like to invite you (?:to|for) (?:an? |a first[- ]round )?interview|you(?:'re| are) invited to (?:an? )?interview|please (?:choose|schedule|book) (?:a time for )?(?:your|an) interview)\b/i },
  { type: 'Assessment Requested', detail: 'The employer asked the applicant to complete an assessment.',
    pattern: /\b(?:please (?:complete|submit) (?:the |this |our |your )?(?:technical assessment|coding assessment|online assessment|take[- ]home (?:test|assignment|exercise)|coding (?:test|challenge))|we(?:'d| would) like you to complete (?:a |the |our )?(?:technical assessment|coding assessment|take[- ]home (?:test|assignment)|coding challenge))\b/i },
  { type: 'Referral Confirmed', detail: 'The employer explicitly acknowledged a referral.',
    pattern: /\b(?:we (?:have )?received your referral|we (?:have )?confirmed your referral|your employee referral (?:has been|was) confirmed)\b/i },
  { type: 'Referral Reported', detail: 'The sender states that they referred the applicant.',
    pattern: /\b(?:I (?:have )?referred you|I(?:'ve| have) submitted (?:your|a) referral|I submitted your referral)\b/i },
  { type: 'Submission Confirmed', detail: 'The message explicitly acknowledges receipt of the application.',
    pattern: /\b(?:(?:thank you|thanks) for (?:applying|submitting your application)|we(?: have|['’]ve)? (?:successfully )?received your application|your application (?:has been|was) (?:successfully )?(?:received|submitted)|^application received\b)/i },
  { type: 'Employer Replied', detail: 'The sender is following up regarding the application.',
    pattern: /\b(?:I(?:'m| am) (?:writing|reaching out) (?:to follow up )?(?:about|regarding) your application|we(?:'re| are) (?:writing|reaching out) (?:about|regarding) your application)\b/i },
];

export const emailOutcomeTypes = rules.map(rule => rule.type);

const reviewSignal = /\b(?:interview|assessment|application (?:status|update|for)|your application|recruiting|recruiter|candidate|referral|hiring process)\b/i;
const digestPattern = /^[a-f0-9]{64}$/;
const possibleTime = /\b\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)\b/g;

function firstMessageText(body: string): string {
  return body.slice(0, 24_000)
    .split(/(?:^|\n)(?:On .{0,400} wrote:|[- ]{2,}(?:Original Message|Forwarded message)[- ]*|From:[^\n]+\n(?:Sent|Date):)/im, 1)[0]
    .split(/\r?\n/).filter(line => !/^\s*>/.test(line)).join('\n');
}

async function digest(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function normalizedId(value: string): string | undefined {
  const id = value.trim().replace(/^<|>$/g, '');
  return /^[^\s<>@]+@[^\s<>@]+$/.test(id) && id.length <= 300 ? id : undefined;
}

export function emailedPosting(value: string): Posting | undefined {
  const hosted = supportedUrl(value);
  if (hosted) return postingAt(hosted);
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    if (/^[a-z0-9-]+\.careers\.hibob\.com$/.test(url.host)) {
      const job = /^\/jobs\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?:\/apply)?\/?$/i.exec(url.pathname)?.[1]?.toLowerCase();
      const board = url.hostname.split('.')[0];
      if (job) return { key: `hibob/${board}/${job}`, jobId: job, board, url: `${url.origin}/jobs/${job}`, provider: 'HiBob' };
    }
    if (!['www.linkedin.com', 'linkedin.com'].includes(url.host)) return externalPostingAt(url);
    const id = /^\/jobs\/view\/(\d+)\/?$/i.exec(url.pathname)?.[1];
    if (id) return { key: 'linkedin/' + id, jobId: id, board: 'LinkedIn', url: 'https://www.linkedin.com/jobs/view/' + id, provider: 'LinkedIn' };
  } catch {
    return undefined;
  }
}

export function manualPostingUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.origin + url.pathname;
  } catch {
    return undefined;
  }
}

export function recordManualSubmission(state: TrackerState, fields: {
  employer: unknown; title: unknown; url: unknown; submittedAt: unknown;
}, now = new Date()): void {
  const employer = cleanText(fields.employer, 180);
  const title = cleanText(fields.title, 200);
  const submittedAt = dateStamp(fields.submittedAt);
  if (!employer || !title || !submittedAt || submittedAt > now.toISOString()) {
    throw new Error('Enter the employer, job title, and an application time in the past.');
  }
  const enteredUrl = cleanText(fields.url, 1500);
  const knownPosting = enteredUrl && emailedPosting(enteredUrl);
  const url = knownPosting ? knownPosting.url : enteredUrl && manualPostingUrl(enteredUrl);
  if (enteredUrl && !url) throw new Error('Enter a public HTTPS posting link or leave it blank.');
  const existing = knownPosting ? state.applications[knownPosting.key] : url
    ? Object.values(state.applications).find(app => app.posting.url === url) : undefined;
  if (existing?.confirmedAt || existing?.events?.some(event => event.type === 'Submission Confirmed')) {
    throw new Error('This posting is already recorded as submitted.');
  }
  const id = existing?.id ?? crypto.randomUUID();
  const posting = knownPosting || { key: 'manual/' + id, board: 'Unknown', jobId: '', url: url || '', provider: 'Unknown' as const };
  const app: Application = existing ?? {
    id, posting, attemptedAt: submittedAt, capture: { employer, title }, captureOrigin: 'Manual',
  };
  (app.events ??= []).push({
    id: crypto.randomUUID(), type: 'Submission Confirmed', occurredAt: submittedAt,
    recordedAt: now.toISOString(), source: 'Manual', evidence: 'Applicant reported submitting the application.',
  });
  state.applications[app.posting.key] = app;
}

export async function classifyMail(input: unknown): Promise<MailDelivery | undefined> {
  if (!input || typeof input !== 'object') return;
  const raw = input as Record<string, unknown>;
  const subject = cleanText(raw.subject, 220) ?? '(No subject)';
  const receivedAt = dateStamp(raw.receivedAt);
  const messageId = typeof raw.messageId === 'string' ? normalizedId(raw.messageId) : undefined;
  if (!receivedAt || !messageId || typeof raw.body !== 'string') return;
  const body = firstMessageText(raw.body);
  const text = subject + '\n' + body;
  const matched = rules.filter(rule => rule.pattern.test(subject) || rule.pattern.test(body.replace(/\s+/g, ' ')));
  if (!matched.length && !reviewSignal.test(text)) return;

  // Generic acknowledgments can accompany a more specific decision.
  const specifics = matched.filter(rule => rule.type !== 'Submission Confirmed' && rule.type !== 'Employer Replied');
  const result = specifics.length === 1 ? specifics[0] : specifics.length > 1 ? undefined : matched[0];
  const dates = [...new Set((body.match(possibleTime) ?? []).map(dateStamp).filter(Boolean))];
  const urlMatches = text.match(/https:\/\/[^\s<>"'\])]+/gi) ?? [];
  const postings = new Map<string, Posting>();
  for (const match of urlMatches.slice(0, 40)) {
    const posting = emailedPosting(match.replace(/[.,;!?]+$/, ''));
    if (posting) postings.set(posting.key, posting);
  }
  const rawHeaders = typeof raw.headers === 'string' ? raw.headers.slice(0, 32_000).replace(/\r?\n[ \t]+/g, ' ') : '';
  const parentHeaders = rawHeaders.match(/^(?:In-Reply-To|References):[^\r\n]+/gim) ?? [];
  const parents = parentHeaders.flatMap(header => header.match(/<[^<>]+>/g) ?? [])
    .map(normalizedId).filter((id): id is string => Boolean(id));
  const references = await Promise.all([...new Set(parents)].slice(-24).map(digest));
  const senderDomain = typeof raw.sender === 'string' ? /@([a-z0-9.-]+)\b/i.exec(raw.sender)?.[1]?.toLowerCase() : undefined;
  const hiBob = result?.type === 'Submission Confirmed' && senderDomain === 'hibob.com'
    ? /\bthank you for applying to the (.{1,200}?) position at (.{1,180}?)\.\s+we (?:have )?received your application\b/i.exec(body.replace(/\s+/g, ' '))
    : undefined;
  const title = cleanText(hiBob?.[1], 200);
  const employer = cleanText(hiBob?.[2], 180);
  const smartEmployer = senderDomain === 'smartrecruiters.com' && result?.type === 'Submission Confirmed'
    ? /^thank you for applying to (.{1,160})$/i.exec(subject)?.[1]
    : undefined;
  const smartTitle = smartEmployer
    ? /\bthank you for submitting your application for the position of (.{1,180}?)\.\s+we will review your application\b/i.exec(body.replace(/\s+/g, ' '))?.[1]
    : undefined;
  const namedReceipt = result?.type === 'Submission Confirmed'
    ? /\b(?:(?:thank you|thanks) for applying (?:to|for)|we (?:have )?received your application for) (?:the )?(.{1,180}?) (?:position|role|job) (?:at|with) (.{1,160}?)(?:[.!](?:\s|$)|$)/i.exec(body.replace(/\s+/g, ' '))
    : undefined;
  const namedEmployer = cleanText(smartTitle ? smartEmployer : namedReceipt?.[2], 180);
  const namedTitle = cleanText(smartTitle ?? namedReceipt?.[1], 200);
  return {
    item: {
      id: await digest(messageId), messageId, receivedAt, subject, senderDomain, outcome: result?.type,
      evidence: result?.detail ?? 'The message may concern a hiring outcome and needs review.',
      channel: result?.type === 'Submission Confirmed' && /\bLinkedIn Easy Apply\b/i.test(text) ? 'LinkedIn Easy Apply' : undefined,
      interviewStartsAt: result?.type === 'Interview Scheduled' && dates.length === 1 ? dates[0] : undefined,
      postings: [...postings.values()].slice(0, 8), references,
      hiBobApplication: employer && title ? { employer, title } : undefined,
      applicationDetails: namedEmployer && namedTitle ? { employer: namedEmployer, title: namedTitle } : undefined,
    },
    matchingText: body.slice(0, 5000),
  };
}

export function mailState(state: TrackerState): MailState {
  return state.mail ??= { review: [], dismissed: [] };
}

export function words(value: string): string {
  return ' ' + value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
}

export function matchMail(state: TrackerState, item: MailReview, matchingText = ''): Application | undefined {
  // Apple Mail reports received times with whole-second precision.
  const lastAttempt = Date.parse(item.receivedAt) + 999;
  const apps = Object.values(state.applications).filter(app => Date.parse(app.attemptedAt) <= lastAttempt);
  if (item.postings.length) {
    // Conflicting linked postings need review, including links that are new to the tracker.
    if (item.postings.length !== 1) return;
    return apps.find(app => app.posting.key === item.postings[0].key);
  }
  const related = apps.filter(app => app.events?.some(event => item.references.includes(event.id.replace(/^mail:/, ''))));
  if (related.length) return related.length === 1 ? related[0] : undefined;
  const named = item.applicationDetails ?? item.hiBobApplication;
  const content = words(item.subject + '\n' + matchingText);
  const possible = apps.filter(({ capture }) => {
    if (!capture.employer || !capture.title) return false;
    const employer = words(capture.employer);
    const title = words(capture.title);
    return employer.length >= 5 && title.length >= 7 && ((content.includes(employer) && content.includes(title))
      || (named && words(named.employer) === employer && words(named.title) === title));
  });
  if (possible.length === 1) {
    const [app] = possible;
    if ((item.hiBobApplication || item.applicationDetails) && (app.confirmedAt || app.events?.some(event => event.type === 'Submission Confirmed'))) return;
    return app;
  }
}

export function applyMail(app: Application, item: MailReview, outcome: EmailOutcome, scheduled?: string, now = new Date()): boolean {
  const interviewStartsAt = outcome === 'Interview Scheduled' ? dateStamp(scheduled ?? item.interviewStartsAt) : undefined;
  if (outcome === 'Interview Scheduled' && !interviewStartsAt) return false;
  if (app.events?.some(event => event.id === 'mail:' + item.id)) return true;
  const description = cleanText(`${item.evidence} Subject: ${item.subject}`, 760) ?? item.evidence;
  if (!app.channel && app.captureOrigin === 'Email' && item.channel) app.channel = item.channel;
  (app.events ??= []).push({
    id: 'mail:' + item.id, type: outcome, occurredAt: item.receivedAt, recordedAt: now.toISOString(),
    source: 'Email', evidence: description, interviewStartsAt, messageReference: item.messageId,
  });
  return true;
}

function knownMessage(state: TrackerState, id: string): boolean {
  const mail = mailState(state);
  return mail.dismissed.includes(id)
    || Object.values(state.applications).some(app => app.events?.some(event => event.id === 'mail:' + id));
}

export function recoverApplication(state: TrackerState, item: MailReview, company?: string, role?: string, now = new Date()): Application | undefined {
  if (item.outcome !== 'Submission Confirmed' || item.postings.length > 1) return;
  const named = item.hiBobApplication ?? item.applicationDetails;
  const employer = cleanText(company ?? named?.employer, 180);
  const title = cleanText(role ?? named?.title, 200);
  if (!item.postings.length && employer && title && Object.values(state.applications).some(app =>
    app.capture.employer && app.capture.title && words(app.capture.employer) === words(employer)
    && words(app.capture.title) === words(title),
  )) return;
  const posting = item.postings[0] ?? (employer && title ? {
    key: 'email/' + item.id, board: 'Unknown', jobId: '', url: '', provider: item.hiBobApplication ? 'HiBob' as const
      : item.senderDomain === 'smartrecruiters.com' ? 'SmartRecruiters' as const : 'Unknown' as const,
  } : undefined);
  if (!posting || Object.hasOwn(state.applications, posting.key)) return;
  // A careers slug can also be a navigation link. Require named receipt evidence before creating a new row from one.
  if (posting.key.startsWith('external:') && !hasExternalPostingId(posting.jobId) && (!employer || !title)) return;
  const recovered: Application = {
    id: crypto.randomUUID(), posting, capture: { employer, title }, attemptedAt: item.receivedAt, captureOrigin: 'Email',
  };
  applyMail(recovered, item, item.outcome, undefined, now);
  state.applications[posting.key] = recovered;
  return recovered;
}

export function ingestMail(state: TrackerState, deliveries: MailDelivery[], now = new Date()) {
  const queue = mailState(state);
  for (const { item, matchingText } of [...deliveries].sort((a, b) => a.item.receivedAt.localeCompare(b.item.receivedAt))) {
    if (queue.dismissed.includes(item.id)) continue;
    if (knownMessage(state, item.id)) {
      // Replayed decisions can correct an acknowledgment inferred from a courtesy opener.
      if (item.outcome === 'Rejected') {
        const app = matchMail(state, item, matchingText);
        const event = app?.events?.find(event => event.id === 'mail:' + item.id);
        if (event?.type === 'Submission Confirmed' && event.source === 'Email') {
          event.type = 'Rejected';
          event.evidence = cleanText(`${item.evidence} Subject: ${item.subject}`, 760) ?? item.evidence;
        }
      }
      continue;
    }
    const previous = queue.review.findIndex(review => review.id === item.id);
    if (previous !== -1 && queue.review[previous].outcome && !item.outcome) continue;
    if (previous !== -1) queue.review.splice(previous, 1);
    const app = matchMail(state, item, matchingText);
    // A recognized receipt with exactly one direct posting can also register an application that the browser did not see.
    if (!app && recoverApplication(state, item, undefined, undefined, now)) continue;
    if (app && item.outcome && applyMail(app, item, item.outcome, undefined, now)) continue;
    queue.review.push(item);
  }
  // A previous or manually matched email may now identify an earlier item in the same thread.
  queue.review = queue.review.filter(item => {
    const app = matchMail(state, item);
    return !app || !item.outcome || !applyMail(app, item, item.outcome, undefined, now);
  });
}

export function cleanMailReview(raw: unknown): MailReview | undefined {
  if (!raw || typeof raw !== 'object') return;
  const value = raw as Partial<MailReview>;
  const receivedAt = dateStamp(value.receivedAt);
  const subject = cleanText(value.subject, 220);
  const evidence = cleanText(value.evidence, 400);
  if (typeof value.id !== 'string' || !digestPattern.test(value.id) || !receivedAt || !subject || !evidence) return;
  if (!Array.isArray(value.postings) || value.postings.length > 8 || !Array.isArray(value.references)
    || value.references.length > 24 || !value.references.every(id => typeof id === 'string' && digestPattern.test(id))) return;
  const postings = value.postings.map(posting => {
    return typeof posting?.url === 'string' ? emailedPosting(posting.url) : undefined;
  });
  if (!postings.every((posting): posting is Posting => Boolean(posting))) return;
  const outcome = rules.find(rule => rule.type === value.outcome)?.type;
  if (value.outcome !== undefined && !outcome) return;
  const senderDomain = cleanText(value.senderDomain, 130);
  const employer = cleanText(value.hiBobApplication?.employer, 180);
  const title = cleanText(value.hiBobApplication?.title, 200);
  const namedEmployer = cleanText(value.applicationDetails?.employer, 180);
  const namedTitle = cleanText(value.applicationDetails?.title, 200);
  return {
    id: value.id, messageId: typeof value.messageId === 'string' ? normalizedId(value.messageId) : undefined,
    receivedAt, subject, evidence, postings, references: value.references,
    senderDomain, outcome,
    hiBobApplication: outcome === 'Submission Confirmed' && senderDomain === 'hibob.com' && employer && title ? { employer, title } : undefined,
    applicationDetails: outcome === 'Submission Confirmed' && namedEmployer && namedTitle ? { employer: namedEmployer, title: namedTitle } : undefined,
    channel: value.channel === 'LinkedIn Easy Apply' ? value.channel : undefined, interviewStartsAt: dateStamp(value.interviewStartsAt),
  };
}

export function cleanDelivery(raw: unknown): MailDelivery | undefined {
  if (!raw || typeof raw !== 'object') return;
  const value = raw as Partial<MailDelivery>;
  const item = cleanMailReview(value.item);
  if (item && typeof value.matchingText === 'string') return { item, matchingText: value.matchingText.slice(0, 5000) };
}
