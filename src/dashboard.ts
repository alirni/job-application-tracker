import { postingProvider } from './model.ts';
import { countryForLocation, countryForPlace } from './country.ts';
import type { Application, HiringEvent, Provider } from './model.ts';
import { resolveResumeVersion } from './state.ts';
import type { Settings } from './state.ts';

export interface TimelineItem {
  type: string;
  occurredAt: string;
  recordedAt: string;
  source: string;
  evidence: string;
  messageReference?: string;
  url?: string;
  interviewStartsAt?: string;
}

const substantive = new Set([
  'Employer Replied', 'Assessment Requested', 'Interview Invited', 'Interview Scheduled', 'Rejected',
]);
const invitations = new Set(['Interview Invited', 'Interview Scheduled']);
const referralOrder = ['Referral Requested', 'Referral Reported', 'Referral Confirmed'];
export const channels = ['Employer Site', 'LinkedIn Easy Apply', 'Unknown'] as const;
type ApplicationChannel = typeof channels[number];

export function timeline(app: Application): TimelineItem[] {
  const result: TimelineItem[] = app.captureOrigin ? [] : [
    {
      type: 'Pending Confirmation', occurredAt: app.attemptedAt, recordedAt: app.attemptedAt,
      source: postingProvider(app.posting), evidence: 'Submission attempt', url: app.posting.url,
    },
  ];
  if (app.confirmedAt) {
    result.push({
      type: 'Submitted', occurredAt: app.confirmedAt, recordedAt: app.confirmedAt, source: postingProvider(app.posting),
      evidence: app.receipt?.text ?? 'Confirmation receipt', url: app.receipt?.url,
    });
  }
  for (const event of app.events ?? []) {
    result.push({ ...event, type: event.type === 'Submission Confirmed' ? 'Submitted' : event.type });
  }
  return result.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt)
    || Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
}

export function submissionAt(app: Application): string | undefined {
  const confirmed = app.events?.filter(event => event.type === 'Submission Confirmed').map(event => event.occurredAt) ?? [];
  if (app.confirmedAt) confirmed.push(app.confirmedAt);
  return confirmed.reduce<string | undefined>((earliest, value) => !earliest || value < earliest ? value : earliest, undefined);
}

export interface ApplicationView {
  app: Application;
  provider: Provider;
  channel: ApplicationChannel;
  employer: string;
  title: string;
  version: string;
  country: string;
  location?: string;
  needsWorkAuthorization: 'Yes' | 'No' | 'Unknown';
  permit: string;
  source: string;
  supportEvidence?: string;
  supportEvidenceUrl?: string;
  referral: string;
  stage: string;
  submitted?: string;
  firstInvite?: string;
  firstReply?: string;
  firstReject?: string;
  documentedPermit: boolean;
}

function firstEvent(events: HiringEvent[], allowed: ReadonlySet<string>): string | undefined {
  return events.find(event => allowed.has(event.type))?.occurredAt;
}

export function applicationView(app: Application, settings: Settings): ApplicationView {
  const submitted = submissionAt(app);
  const events = [...app.events ?? []].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)
    || a.recordedAt.localeCompare(b.recordedAt));
  const postSubmission = submitted ? events.filter(event => event.occurredAt >= submitted) : [];
  const latest = postSubmission.filter(event => substantive.has(event.type)).at(-1);
  const referral = referralOrder.findLast(type => events.some(event => event.type === type));
  const manual = app.metadata;
  const countryFromManualPlace = countryForPlace(manual?.country);
  const location = app.capture.location ?? (countryFromManualPlace ? manual?.country : undefined);
  const hasManualSupport = manual?.permitSupport || manual?.supportEvidence
    || (manual?.supportSource && manual.supportSource !== 'Unknown');
  const captured = hasManualSupport ? undefined : app.capture.postingSupport;
  const source = captured ? 'Job Posting' : manual?.supportSource ?? 'Unknown';
  const permit = captured?.status ?? manual?.permitSupport ?? 'Unknown';
  const supportEvidence = captured?.statement ?? manual?.supportEvidence;
  return {
    app, submitted, source, permit, provider: postingProvider(app.posting),
    supportEvidence, supportEvidenceUrl: captured ? app.posting.url : undefined,
    channel: app.channel ?? (app.captureOrigin ? 'Unknown' : 'Employer Site'),
    employer: app.capture.employer ?? app.posting.board,
    title: app.capture.title ?? 'Unknown position',
    version: app.metadata?.resumeVersionOverride ?? resolveResumeVersion(app.capture, settings) ?? 'Unknown',
    country: countryFromManualPlace ?? manual?.country ?? countryForLocation(location) ?? 'Unknown',
    location,
    needsWorkAuthorization: app.metadata?.needsWorkAuthorization ?? app.capture.needsWorkAuthorization ?? 'Unknown',
    referral: referral ?? 'Unknown',
    stage: latest?.type ?? (submitted ? 'Submitted' : 'Pending Confirmation'),
    documentedPermit: permit === 'Yes' && (source === 'Job Posting' || source === 'Company Policy')
      && Boolean(supportEvidence),
    firstInvite: firstEvent(postSubmission, invitations),
    firstReply: firstEvent(postSubmission, substantive),
    firstReject: firstEvent(postSubmission, new Set(['Rejected'])),
  };
}

export interface Filters {
  search?: string;
  provider?: string;
  channel?: string;
  version?: string;
  country?: string;
  permit?: string;
  source?: string;
  referral?: string;
  from?: number;
  through?: number;
}

export const documentedSupport = 'Documented support';

function matches(row: ApplicationView, filters: Filters): boolean {
  const { employer, title, app, version, country, location, permit, source, referral, submitted } = row;
  const search = filters.search?.trim().toLocaleLowerCase();
  if (search && ![employer, title, app.posting.jobId, location].some(value => value?.toLocaleLowerCase().includes(search))) return false;
  if ((filters.provider && row.provider !== filters.provider)
    || (filters.channel && row.channel !== filters.channel)) return false;
  if (filters.version && version !== filters.version) return false;
  if (filters.permit === documentedSupport ? !row.documentedPermit : filters.permit && permit !== filters.permit) return false;
  if ((filters.country && country !== filters.country) || (filters.source && source !== filters.source)
    || (filters.referral && referral !== filters.referral)) return false;
  if (filters.from !== undefined || filters.through !== undefined) {
    if (!submitted) return false;
    const time = Date.parse(submitted);
    if ((filters.from !== undefined && time < filters.from) || (filters.through !== undefined && time >= filters.through)) return false;
  }
  return true;
}

function median(values: number[]): number | undefined {
  if (!values.length) return;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

function calculate(rows: ApplicationView[], recentCutoff: number, now: number) {
  const confirmed = rows.filter(row => row.submitted);
  const invited = confirmed.filter(row => row.firstInvite).length;
  const replyDays = confirmed.flatMap(row => row.firstReply
    ? [(Date.parse(row.firstReply) - Date.parse(row.submitted!)) / 86_400_000] : []);
  return {
    confirmed: confirmed.length,
    invited,
    rate: confirmed.length ? invited / confirmed.length : undefined,
    pending: rows.length - confirmed.length,
    rejectedBeforeInterview: confirmed.filter(row => row.firstReject && (!row.firstInvite || row.firstReject < row.firstInvite)).length,
    noResponse: confirmed.length - replyDays.length,
    recent: confirmed.filter(row => {
      const millis = Date.parse(row.submitted!);
      return millis >= recentCutoff && millis <= now;
    }).length,
    medianReplyDays: median(replyDays),
    timed: replyDays.length,
  };
}

export function dashboard(rows: ApplicationView[], filters: Filters, recentDays = 14, now = Date.now()) {
  const cutoff = now - recentDays * 86_400_000;
  const selected = rows.filter(row => matches(row, filters));
  const pendingInFilters = rows.filter(row => !row.submitted && matches(row, {
    ...filters, from: undefined, through: undefined,
  })).length;
  const versionCounts = new Map<string, { confirmed: number; invited: number }>();
  for (const row of selected) {
    if (!row.submitted) continue;
    const counts = versionCounts.get(row.version) ?? { confirmed: 0, invited: 0 };
    counts.confirmed++;
    if (row.firstInvite) counts.invited++;
    versionCounts.set(row.version, counts);
  }
  const versions = [...versionCounts].map(([version, counts]) => ({
    version, ...counts, rate: counts.invited / counts.confirmed,
  })).sort((a, b) => Number(a.version === 'Unknown') - Number(b.version === 'Unknown')
    || b.version.localeCompare(a.version, undefined, { numeric: true }));
  return {
    selected,
    overall: { ...calculate(selected, cutoff, now), pending: pendingInFilters },
    versions,
  };
}
