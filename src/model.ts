export type HostedProvider = 'Greenhouse' | 'Ashby' | 'Lever';
export type Provider = HostedProvider | 'HiBob' | 'LinkedIn' | 'Unknown';

const providers: Readonly<Record<string, HostedProvider>> = {
  'job-boards.greenhouse.io': 'Greenhouse',
  'job-boards.eu.greenhouse.io': 'Greenhouse',
  'boards.greenhouse.io': 'Greenhouse',
  'boards.eu.greenhouse.io': 'Greenhouse',
  'jobs.ashbyhq.com': 'Ashby',
  'jobs.lever.co': 'Lever',
  'jobs.eu.lever.co': 'Lever',
};

export interface Posting {
  key: string;
  board: string;
  jobId: string;
  url: string;
  provider?: Provider;
}

export function providerAt(url: URL): HostedProvider | undefined {
  if (url.protocol === 'https:' && Object.hasOwn(providers, url.host)) return providers[url.host];
}

export function supportedUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (providerAt(url)) return url;
  } catch {
    return undefined;
  }
}

export function hasExternalPostingId(value: string): boolean {
  return /\d{4,}$|^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
}

export function externalPostingAt(url: URL): Posting | undefined {
  if (url.protocol !== 'https:' || url.username || url.password || url.port
    || /(?:^|\.)linkedin\.com$/i.test(url.hostname)) return;
  const path = url.pathname.replace(/\/$/, '');
  const pid = /^\/careers\/(?:apply|job)$/i.test(path) ? url.searchParams.get('pid') : null;
  const route = /^(\/(?:[a-z0-9_-]+\/){0,5}(?:jobs?|careers|positions?|openings|vacancies)\/)([a-z0-9][\w-]{3,149})(?:\/(?:apply|application|confirmation|thank-you|thanks))?$/i.exec(path);
  const canonicalPid = pid && /^\d{6,25}$/.test(pid) ? pid : undefined;
  const jobId = canonicalPid ?? route?.[2];
  const postingSlug = jobId && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/i.test(jobId)
    && !/^(?:job-search|search-jobs|open-positions|view-jobs|all-jobs|current-openings|early-careers|privacy-policy|thank-you|sign-in|application-form|talent-community)$/i.test(jobId);
  if (!jobId || (!postingSlug && !hasExternalPostingId(jobId))) return;
  const publicPath = canonicalPid ? '/careers/job/' + jobId : route![1] + jobId;
  return {
    key: 'external:' + url.hostname + publicPath, board: url.hostname,
    jobId, url: url.origin + publicPath, provider: 'Unknown',
  };
}

export function captureUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (providerAt(url) || externalPostingAt(url)) return url;
  } catch {
    return undefined;
  }
}

export function postingProvider(posting: Posting): Provider {
  return posting.provider ?? 'Greenhouse';
}

export function postingAt(url: URL): Posting | undefined {
  const provider = providerAt(url);
  if (!provider) return externalPostingAt(url);
  const [board, segment, ...rest] = url.pathname.slice(1).replace(/\/$/, '').split('/');
  if (!board || !/^[\w.-]+$/.test(board)) return;
  const region = url.hostname.includes('.eu.') ? 'eu' : 'us';
  if (provider === 'Greenhouse') {
    const jobId = rest[0];
    if (segment?.toLowerCase() !== 'jobs' || !jobId || !/^\d+$/.test(jobId)) return;
    // Existing Greenhouse records keep their original storage key.
    return {
      board, jobId, provider,
      key: `${region}/${board.toLowerCase()}/${jobId}`,
      url: `${url.origin}/${board}/jobs/${jobId}`,
    };
  }
  if (!segment || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(segment)) return;
  const jobId = segment.toLowerCase();
  return {
    board, jobId, provider,
    key: `${provider.toLowerCase()}/${region}/${board.toLowerCase()}/${jobId}`,
    url: `${url.origin}/${board}/${jobId}`,
  };
}

export function applicationPage(url: URL): Posting | undefined {
  const posting = postingAt(url);
  if (!posting) return;
  const path = url.pathname.replace(/\/$/, '').toLowerCase();
  const base = new URL(posting.url).pathname.toLowerCase();
  switch (postingProvider(posting)) {
    case 'Greenhouse': return [base, base + '/apply', base + '/application'].includes(path) ? posting : undefined;
    case 'Ashby': return path === base + '/application' ? posting : undefined;
    case 'Lever': return path === base + '/apply' ? posting : undefined;
    case 'Unknown': return /\/(?:confirmation|thank-you|thanks)$/i.test(path) ? undefined : posting;
  }
}

export interface Resume {
  filename: string;
  sha256?: string;
  version?: string;
}

export interface Salary {
  raw: string;
  min?: number;
  max?: number;
  currency?: string;
  period?: string;
  basis?: string;
}

export interface PostingSupport {
  status: 'Yes' | 'No';
  statement: string;
}

export interface Capture {
  employer?: string;
  title?: string;
  location?: string;
  resume?: Resume;
  salary?: Salary;
  coverLetter?: 'Yes';
  needsWorkAuthorization?: 'Yes' | 'No';
  postingSupport?: PostingSupport | null;
}

export type PostingDetails = Pick<Capture, 'employer' | 'title' | 'location' | 'postingSupport'>;

export type CaptureMessage =
  | { type: 'submit'; capture: Capture; selectionId?: string }
  | { type: 'resume-digest'; filename: string; selectionId: string; sha256: string }
  | { type: 'posting-details'; details: PostingDetails }
  | { type: 'tracking-ready'; ready: boolean }
  | { type: 'receipt'; evidence: string; referrer?: string };

export interface Application {
  id: string;
  posting: Posting;
  capture: Capture;
  attemptedAt: string;
  confirmedAt?: string;
  confirmedSelectionId?: string;
  receipt?: { url: string; text: string };
  captureOrigin?: 'Email' | 'Manual';
  channel?: 'LinkedIn Easy Apply';
  metadata?: ApplicationMetadata;
  events?: HiringEvent[];
}


export const supportValues = ['Yes', 'No', 'Unknown'] as const;
export const supportSources = ['Job Posting', 'Company Policy', 'Unknown'] as const;
export const eventTypes = [
  'Submission Confirmed', 'Employer Replied', 'Assessment Requested', 'Interview Invited',
  'Interview Scheduled', 'Rejected', 'Referral Requested', 'Referral Reported', 'Referral Confirmed',
] as const;
export type HiringEventType = typeof eventTypes[number];

export interface ApplicationMetadata {
  country?: string;
  resumeVersionOverride?: string;
  needsWorkAuthorization?: typeof supportValues[number];
  permitSupport?: typeof supportValues[number];
  supportSource?: typeof supportSources[number];
  supportEvidence?: string;
}

export interface HiringEvent {
  id: string;
  type: HiringEventType;
  occurredAt: string;
  recordedAt: string;
  source: 'Manual' | 'Email';
  evidence: string;
  messageReference?: string;
  interviewStartsAt?: string;
}

export interface Pending {
  key: string;
  origin: string;
  documentId?: string;
  lastAttempt: number;
  selectionId?: string;
  capture: Capture;
}

export const MAX_RECEIPT_AGE = 30 * 60 * 1000;

export function matchesReceipt(
  pending: Pending, app: Application, url: URL, now: number, referrer?: string, documentId?: string,
): boolean {
  if (pending.origin !== url.origin || now - pending.lastAttempt > MAX_RECEIPT_AGE) return false;
  const provider = postingProvider(app.posting);
  const posting = postingAt(url);
  if (provider === 'Lever') {
    if (posting?.key !== app.posting.key || !/\/thanks\/?$/i.test(url.pathname)) return false;
    // Lever's public thank-you URL can also be opened directly.
    const previousPage = referrer && supportedUrl(referrer);
    return Boolean(previousPage && previousPage.origin === url.origin && applicationPage(previousPage)?.key === posting.key);
  }
  if (provider === 'Unknown') {
    if (posting?.key !== app.posting.key) return false;
    if (documentId && documentId === pending.documentId) return true;
    const previousPage = referrer && captureUrl(referrer);
    return Boolean(previousPage && /\/(?:confirmation|thank-you|thanks)\/?$/i.test(url.pathname)
      && applicationPage(previousPage)?.key === app.posting.key);
  }
  if (posting) return posting.key === app.posting.key;
  if (provider !== 'Greenhouse') return false;
  const board = url.pathname.split('/')[1];
  return Boolean(board && board.toLowerCase() === app.posting.board.toLowerCase());
}

export async function sha256(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

const receipts = [
  /^thank you for (?:applying|your application|submitting your application)\b/i,
  /^(?:we(?: have|['’]ve)? received your application|your application (?:has been|was) (?:successfully )?(?:received|submitted)|application (?:submitted|received)|you have successfully submitted your application)\b/i,
];

export function receiptStatement(value: string): string | undefined {
  for (const pattern of receipts) {
    const match = pattern.exec(value);
    if (match) return match[0];
  }
}
