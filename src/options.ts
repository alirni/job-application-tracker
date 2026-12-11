import { applicationView, channels, dashboard, documentedSupport, timeline } from './dashboard.ts';
import type { ApplicationView, Filters } from './dashboard.ts';
import { BACKUP_LIMIT, exportCsv, makeBackup } from './backup.ts';
import type { TrackerData } from './backup.ts';
import { eventTypes, sha256, supportSources, supportValues } from './model.ts';
import type { Application } from './model.ts';
import type { Settings } from './state.ts';
import { emailOutcomeTypes } from './mail.ts';
import type { MailReview } from './mail.ts';
import { crossSiteAccess } from './cross-site.ts';

function get<K extends HTMLElement>(id: string): K {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element ${id}.`);
  return element as K;
}

const filtersForm = get<HTMLFormElement>('filters');
const filtersToggle = get<HTMLButtonElement>('toggle-filters');
const filtersPanel = get('dashboard-filters');
const settingsButton = get<HTMLButtonElement>('open-settings');
const settingsDialog = get<HTMLDialogElement>('settings');
const details = get<HTMLDialogElement>('details');
const eventForm = get<HTMLFormElement>('event');
const metadataForm = get<HTMLFormElement>('metadata');
const countFormat = new Intl.NumberFormat('en');
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
const oneDecimal = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });
const dateTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
let data: TrackerData = { state: { applications: {}, pending: {} }, settings: { resumeHashes: {} } };
let views: ApplicationView[] = [];
let activeKey: string | undefined;
let emailState = { reviews: [] as MailReview[], status: '' };

interface Result { ok: boolean; error?: string }
async function request<T extends Result>(message: object): Promise<T> {
  const result = await chrome.runtime.sendMessage(message) as T;
  if (!result?.ok) throw new Error(result?.error ?? 'The request failed.');
  return result;
}

function formSelect(form: HTMLFormElement, name: string): HTMLSelectElement {
  return form.elements.namedItem(name) as HTMLSelectElement;
}

function options(select: HTMLSelectElement, values: readonly string[], emptyLabel?: string) {
  const previous = select.value;
  const nodes = values.map(value => new Option(value, value));
  if (emptyLabel) nodes.unshift(new Option(emptyLabel, ''));
  select.replaceChildren(...nodes);
  if (Array.from(select.options).some(option => option.value === previous)) select.value = previous;
}

function shownDate(value: string | undefined): string {
  return value ? dateFormat.format(new Date(value)) : '—';
}

function localDateTime(): string {
  const date = new Date();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function content(id: string, value: string | number) {
  get(id).textContent = typeof value === 'number' ? countFormat.format(value) : value;
}

function dateBoundary(value: string, end: boolean): number | undefined {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return;
  const parsed = new Date(value + 'T00:00:00');
  if (!Number.isFinite(parsed.getTime())) return;
  if (end) parsed.setDate(parsed.getDate() + 1);
  return parsed.getTime();
}

function currentFilters(): Filters {
  const form = new FormData(filtersForm);
  const value = (name: string) => String(form.get(name) ?? '') || undefined;
  return {
    provider: value('provider'), channel: value('channel'), version: value('version'), country: value('country'),
    permit: value('permit'), source: value('source'),
    referral: value('referral'), from: dateBoundary(value('from') ?? '', false),
    through: dateBoundary(value('through') ?? '', true),
  };
}

function metricRate(confirmed: number, rate: number | undefined) {
  return rate === undefined ? 'No confirmed applications'
    : `${percent.format(rate)} of ${countFormat.format(confirmed)} confirmed`;
}

function render() {
  const filters = currentFilters();
  const activeFilters = [...new FormData(filtersForm).values()].filter(Boolean).length;
  filtersToggle.textContent = activeFilters ? `Filters (${countFormat.format(activeFilters)})` : 'Filters';
  const recentInput = get<HTMLInputElement>('recent-days');
  const recentDays = recentInput.validity.valid && recentInput.valueAsNumber >= 1 ? recentInput.valueAsNumber : 14;
  const invalidDates = filters.from !== undefined && filters.through !== undefined && filters.from >= filters.through;
  get('filter-error').hidden = !invalidDates;
  content('filter-error', invalidDates ? 'Submitted from must be on or before Submitted through.' : '');
  const { overall, versions, selected } = dashboard(views, filters, recentDays);
  content('confirmed', overall.confirmed);
  content('invites', overall.invited);
  content('invite-rate', metricRate(overall.confirmed, overall.rate));
  content('rejected', overall.rejectedBeforeInterview);
  content('no-response', overall.noResponse);
  content('recent', overall.recent);
  content('reply', overall.medianReplyDays === undefined ? '—' : `${oneDecimal.format(overall.medianReplyDays)} days`);
  content('timed', `${countFormat.format(overall.timed)} timed responses`);
  content('pending', `${countFormat.format(overall.pending)} pending confirmation across all dates`);
  get('resume-performance-rows').replaceChildren(...versions.map(({ version, invited, confirmed, rate }) => {
    const row = document.createElement('tr');
    const label = document.createElement('th');
    label.scope = 'row';
    label.textContent = version;
    row.append(label);
    for (const value of [countFormat.format(confirmed), countFormat.format(invited), percent.format(rate)]) {
      row.insertCell().textContent = value;
    }
    return row;
  }));
  get('resume-performance-table').hidden = versions.length === 0;
  get('resume-performance-empty').hidden = versions.length > 0;

  const search = get<HTMLInputElement>('search').value.trim().toLocaleLowerCase();
  const matching = selected.filter(view => !search || [view.employer, view.title, view.location, view.app.posting.jobId]
    .some(value => value?.toLocaleLowerCase().includes(search)));
  content('application-count', matching.length ? `${countFormat.format(matching.length)} shown` : '');
  const rows = matching.map(view => {
    const row = document.createElement('tr');
    const job = row.insertCell();
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'row-button';
    link.textContent = view.title;
    link.addEventListener('click', () => openDetails(view.app.posting.key));
    const company = document.createElement('small');
    company.textContent = `${view.employer} · ${view.provider}`;
    job.append(link, company);
    for (const value of [view.submitted ? shownDate(view.submitted) : shownDate(view.app.attemptedAt) + ' (attempt)',
      view.country, view.version !== 'Unknown' ? view.version : view.app.capture.resume?.filename ?? 'Unknown', view.stage]) {
      row.insertCell().textContent = value;
    }
    return row;
  });
  get('application-rows').replaceChildren(...rows);
  get('table-wrap').hidden = matching.length === 0;
  get('empty').hidden = matching.length > 0;
  content('empty', views.length
    ? 'No applications match the current filters.'
    : 'Applications appear here after a supported submission attempt, an imported receipt, or manual entry.');
}

function renderDetails(key: string, editing = false) {
  const app = data.state.applications[key];
  if (!app) return;
  const view = applicationView(app, data.settings);
  content('detail-company', view.employer);
  content('detail-title', view.title);
  const postingLink = get<HTMLAnchorElement>('detail-link');
  postingLink.hidden = !app.posting.url;
  if (app.posting.url) postingLink.href = app.posting.url;
  else postingLink.removeAttribute('href');
  const resume = app.capture.resume;
  const resumeVersion = app.metadata?.resumeVersionOverride ? `${view.version}, manually selected`
    : view.version !== 'Unknown' ? view.version : resume?.sha256 ? 'Version not registered'
    : resume ? 'File fingerprint unavailable' : 'No résumé observed';
  const facts: [string, string, string?][] = [
    ['Hiring platform', view.provider], ['Application channel', view.channel], ['Stage', view.stage], [view.submitted ? 'Submitted' : 'Submission attempt', dateTime.format(new Date(view.submitted ?? app.attemptedAt))],
    ['Location', view.location ?? 'Unknown'], ['Country', view.country], ['Resume', app.capture.resume?.filename
      ? `${app.capture.resume.filename} (${resumeVersion})` : resumeVersion],
    ['Requested salary', app.capture.salary?.raw ?? 'Unknown'],
    ['Applicant needs work authorization', view.needsWorkAuthorization],
    ['Employer work permit support', view.permit], ['Support source', view.source], ['Referral status', view.referral],
  ];
  if (view.supportEvidence) facts.push(['Support evidence', view.supportEvidence, view.supportEvidenceUrl]);
  const pairs = facts.map(([label, value, url]) => {
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    const wrap = document.createElement('div');
    term.textContent = label;
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = value;
      detail.append(link);
    } else {
      detail.textContent = value;
    }
    wrap.append(term, detail);
    return wrap;
  });
  get('detail-facts').replaceChildren(...pairs);
  const list = timeline(app).map(entry => {
    const item = document.createElement('li');
    const heading = document.createElement('strong');
    heading.textContent = entry.type;
    const source = document.createElement('small');
    source.textContent = `${dateTime.format(new Date(entry.occurredAt))} · ${entry.source}`;
    const evidence = document.createElement('div');
    if (entry.url) {
      const link = document.createElement('a');
      link.href = entry.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = entry.evidence;
      evidence.append(link);
    } else {
      evidence.textContent = entry.evidence;
    }
    item.append(heading, source, evidence);
    if (entry.messageReference) {
      const reference = document.createElement('small');
      reference.textContent = 'Message-ID ' + entry.messageReference;
      item.append(reference);
    }
    if (entry.interviewStartsAt) {
      const scheduled = document.createElement('small');
      scheduled.textContent = `Interview starts ${dateTime.format(new Date(entry.interviewStartsAt))}`;
      item.append(scheduled);
    }
    return item;
  });
  get('history').replaceChildren(...list);
  if (editing) {
    const versions = new Set(Object.values(data.settings.resumeHashes));
    if (app.metadata?.resumeVersionOverride) versions.add(app.metadata.resumeVersionOverride);
    options(formSelect(metadataForm, 'resumeVersionOverride'), [...versions].sort(), 'Use detected version');
    for (const [name, value] of Object.entries({
      country: '', resumeVersionOverride: '', needsWorkAuthorization: '', permitSupport: '',
      supportSource: '', supportEvidence: '', ...app.metadata,
    })) {
      (metadataForm.elements.namedItem(name) as HTMLInputElement).value = value ?? '';
    }
  }
}

function toggleInterviewTime() {
  const enabled = formSelect(eventForm, 'type').value === 'Interview Scheduled';
  get('interview-time').hidden = !enabled;
  const input = eventForm.elements.namedItem('interviewStartsAt') as HTMLInputElement;
  input.required = enabled;
  if (!enabled) input.value = '';
}

function openDetails(key: string) {
  activeKey = key;
  content('detail-feedback', '');
  eventForm.reset();
  (eventForm.elements.namedItem('occurredAt') as HTMLInputElement).value = localDateTime();
  toggleInterviewTime();
  for (const section of details.querySelectorAll('details')) section.open = false;
  renderDetails(key, true);
  details.showModal();
}

async function refresh() {
  const result = await request<Result & {
    applications: Record<string, Application>;
    settings: Settings;
    emailReview: MailReview[];
    mailStatus: string;
    mail?: TrackerData['state']['mail'];
  }>({ type: 'read' });
  emailState = { reviews: result.emailReview ?? [], status: result.mailStatus ?? '' };
  data = {
    state: { applications: result.applications, pending: {}, mail: result.mail ?? undefined },
    settings: result.settings,
  };
  const recentInput = get<HTMLInputElement>('recent-days');
  if (document.activeElement !== recentInput) recentInput.value = String(result.settings.recentDays ?? 14);
  views = Object.values(result.applications).map(app => applicationView(app, result.settings))
    .sort((a, b) => (b.submitted ?? b.app.attemptedAt).localeCompare(a.submitted ?? a.app.attemptedAt));
  const choices = (key: 'version' | 'country' | 'referral') => [...new Set(views.map(view => view[key]))].sort();
  options(formSelect(filtersForm, 'version'), choices('version'), 'All versions');
  options(formSelect(filtersForm, 'country'), choices('country'), 'All countries');
  options(formSelect(filtersForm, 'referral'), choices('referral'), 'All statuses');
  content('registered', `${countFormat.format(Object.keys(result.settings.resumeHashes).length)} registered`);
  render();
  renderMail();
  if (details.open && activeKey) renderDetails(activeKey);
}

async function action(feedbackId: string, operation: () => Promise<string>, button?: HTMLButtonElement) {
  const feedback = get(feedbackId);
  feedback.classList.remove('error');
  feedback.textContent = '';
  if (button) button.disabled = true;
  try {
    feedback.textContent = await operation();
    await refresh();
  } catch (error) {
    feedback.classList.add('error');
    feedback.textContent = error instanceof Error ? error.message : 'The request failed.';
  } finally {
    if (button) button.disabled = false;
  }
}

function submit(form: HTMLFormElement, feedback: string, operation: (values: FormData) => Promise<string>) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    const button = event.submitter instanceof HTMLButtonElement ? event.submitter : undefined;
    void action(feedback, () => operation(new FormData(form)), button);
  });
}

function mailField(label: string, input: HTMLSelectElement | HTMLInputElement) {
  const field = document.createElement('label');
  field.append(label, input);
  return field;
}

function renderMail() {
  const enabled = data.settings.mailEnabled === true;
  content('mail-toggle', enabled ? 'Pause Apple Mail import' : 'Enable Apple Mail bridge');
  get<HTMLButtonElement>('mail-check').disabled = !enabled;
  content('mail-status', emailState.status || (enabled
    ? 'Automatically checks the local queue while Chrome is open.'
    : 'Import is paused. The Apple Mail rule and local bridge are set up separately.'));
  const queue = get('mail-queue');
  const cards = emailState.reviews.map(review => {
    const card = document.createElement('article');
    card.className = 'mail-item';
    const heading = document.createElement('h3');
    heading.textContent = review.subject;
    const summary = document.createElement('p');
    summary.className = 'muted';
    summary.textContent = [dateTime.format(new Date(review.receivedAt)), review.senderDomain, review.outcome ?? 'Outcome needs review']
      .filter(Boolean).join(' · ');
    const detail = document.createElement('p');
    detail.textContent = review.evidence;
    const form = document.createElement('form');
    form.className = 'mail-controls';
    const application = document.createElement('select');
    application.name = 'key';
    application.required = true;
    application.add(new Option('Choose an application', ''));
    for (const view of views) application.add(new Option(`${view.employer} — ${view.title}`, view.app.posting.key));
    if (review.postings.length === 1 && views.some(view => view.app.posting.key === review.postings[0].key)) {
      application.value = review.postings[0].key;
    }
    const outcome = document.createElement('select');
    outcome.name = 'outcome';
    outcome.required = true;
    options(outcome, emailOutcomeTypes, 'Choose an outcome');
    outcome.value = review.outcome ?? '';
    const interview = document.createElement('input');
    interview.name = 'interview';
    interview.type = 'datetime-local';
    if (review.interviewStartsAt) {
      const date = new Date(review.interviewStartsAt);
      interview.value = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    }
    const interviewField = mailField('Interview start', interview);
    const updateInterview = () => {
      interview.required = outcome.value === 'Interview Scheduled';
      interviewField.hidden = !interview.required;
    };
    outcome.addEventListener('change', updateInterview);
    updateInterview();
    const buttons = document.createElement('div');
    buttons.className = 'actions';
    const attach = document.createElement('button');
    attach.type = 'submit';
    attach.textContent = 'Link to application';
    attach.disabled = !views.length;
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'secondary';
    dismiss.textContent = 'Dismiss';
    dismiss.addEventListener('click', () => {
      void action('mail-feedback', async () => {
        await request({ type: 'dismiss-mail', id: review.id });
        return 'Message dismissed from local review.';
      }, dismiss);
    });
    buttons.append(attach, dismiss);
    form.append(mailField('Application', application), mailField('Outcome', outcome), interviewField, buttons);
    submit(form, 'mail-feedback', async fields => {
      const time = String(fields.get('interview') ?? '');
      await request({
        type: 'resolve-mail', id: review.id, key: fields.get('key'), outcome: fields.get('outcome'),
        interviewStartsAt: outcome.value === 'Interview Scheduled' && time ? new Date(time).toISOString() : undefined,
      });
      return 'Email linked to the application history.';
    });
    card.append(heading, summary, detail, form);
    if (review.outcome === 'Submission Confirmed' && review.postings.length === 0) {
      const manual = document.createElement('details');
      const description = document.createElement('summary');
      description.textContent = 'Create application from this receipt';
      const recover = document.createElement('form');
      recover.className = 'mail-controls';
      const employer = document.createElement('input');
      employer.name = 'employer';
      employer.required = true;
      employer.maxLength = 180;
      const title = document.createElement('input');
      title.name = 'title';
      title.required = true;
      title.maxLength = 200;
      const create = document.createElement('button');
      create.textContent = 'Create application';
      create.type = 'submit';
      recover.append(mailField('Employer', employer), mailField('Job title', title), create);
      submit(recover, 'mail-feedback', async fields => {
        await request({ type: 'recover-mail', id: review.id, employer: fields.get('employer'), title: fields.get('title') });
        return 'Application created from the email receipt.';
      });
      manual.append(description, recover);
      card.append(manual);
    }
    return card;
  });
  if (!cards.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'No messages waiting for review.';
    queue.replaceChildren(empty);
  } else queue.replaceChildren(...cards);
}

function download(filename: string, text: string, media: string) {
  const url = URL.createObjectURL(new Blob([text], { type: media }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

options(formSelect(filtersForm, 'provider'), ['Greenhouse', 'Ashby', 'Lever', 'SmartRecruiters', 'Pinpoint', 'HiBob', 'LinkedIn', 'Unknown'], 'All platforms');
options(formSelect(filtersForm, 'channel'), channels, 'All channels');
options(formSelect(filtersForm, 'permit'), [documentedSupport, ...supportValues], 'Any support');
options(formSelect(filtersForm, 'source'), supportSources, 'All sources');
options(formSelect(eventForm, 'type'), eventTypes);
options(formSelect(metadataForm, 'needsWorkAuthorization'), supportValues, 'Use captured answer');
options(formSelect(metadataForm, 'permitSupport'), supportValues, 'Use captured support');
options(formSelect(metadataForm, 'supportSource'), supportSources, 'Use captured source');
filtersToggle.addEventListener('click', () => {
  filtersPanel.hidden = !filtersPanel.hidden;
  filtersToggle.setAttribute('aria-expanded', String(!filtersPanel.hidden));
});
function openSettings() {
  if (!settingsDialog.open) settingsDialog.showModal();
}
settingsButton.addEventListener('click', openSettings);
function openLinkedSettings() {
  if (location.hash === '#settings') openSettings();
}
settingsDialog.addEventListener('close', () => {
  if (location.hash === '#settings') history.replaceState(null, '', location.pathname + location.search);
  settingsButton.focus();
});
window.addEventListener('hashchange', openLinkedSettings);
openLinkedSettings();
const extensionVersion = chrome.runtime.getManifest().version;
content('extension-version', `Version ${extensionVersion}`);
filtersForm.addEventListener('input', render);
filtersForm.addEventListener('reset', () => queueMicrotask(render));
const recentInput = get<HTMLInputElement>('recent-days');
recentInput.addEventListener('input', render);
recentInput.addEventListener('change', () => {
  if (!recentInput.validity.valid || !recentInput.value) {
    recentInput.value = String(data.settings.recentDays ?? 14);
    render();
    return;
  }
  void request({ type: 'set-recent-days', days: recentInput.valueAsNumber }).catch((error: unknown) => {
    content('settings-feedback', error instanceof Error ? error.message : 'Could not save the recent window.');
  });
});
get('search').addEventListener('input', render);
formSelect(eventForm, 'type').addEventListener('change', toggleInterviewTime);
details.addEventListener('close', () => { activeKey = undefined; });

const mailToggle = get<HTMLButtonElement>('mail-toggle');
mailToggle.addEventListener('click', () => {
  const enabled = !data.settings.mailEnabled;
  void action('mail-feedback', async () => {
    await request({ type: 'set-mail', enabled });
    return enabled ? 'Automatic local mail checks are enabled.' : 'Chrome mail import paused. Pause the Mail rule to stop creating queue files.';
  }, mailToggle);
});
get<HTMLButtonElement>('mail-check').addEventListener('click', event => {
  const button = event.currentTarget as HTMLButtonElement;
  void action('mail-feedback', async () => {
    const result = await request<Result & { count: number }>({ type: 'check-mail' });
    return result.count ? `Checked ${result.count} hiring messages.` : 'No new hiring messages in the local queue.';
  }, button);
});

get('backup').addEventListener('click', () => {
  const backup = makeBackup(data);
  download(`job-tracker-backup-${backup.exportedAt.slice(0, 10)}.json`, JSON.stringify(backup, null, 2), 'application/json');
});
get('applications-csv').addEventListener('click', () => download('applications.csv', exportCsv(data, 'applications'), 'text/csv;charset=utf-8'));
get('events-csv').addEventListener('click', () => download('application-events.csv', exportCsv(data, 'events'), 'text/csv;charset=utf-8'));

const resumeForm = get<HTMLFormElement>('resume');
submit(resumeForm, 'settings-feedback', async fields => {
  const file = fields.get('file');
  if (!(file instanceof File) || !file.size) throw new Error('Choose a resume file.');
  await request({ type: 'register-resume', sha256: await sha256(file), version: fields.get('version') });
  resumeForm.reset();
  return 'Resume version registered.';
});
const manualSubmission = get<HTMLFormElement>('manual-submission');
const manualSubmittedAt = manualSubmission.elements.namedItem('submittedAt') as HTMLInputElement;
manualSubmittedAt.value = localDateTime();
submit(manualSubmission, 'manual-submission-feedback', async fields => {
  const submittedAt = new Date(String(fields.get('submittedAt'))).toISOString();
  await request({ ...Object.fromEntries(fields), type: 'record-submission', submittedAt });
  manualSubmission.reset();
  manualSubmittedAt.value = localDateTime();
  return 'Application recorded.';
});
const crossSiteToggle = get<HTMLButtonElement>('cross-site-toggle');
let tracksOtherSites = false;
async function renderCrossSite() {
  if (!chrome.permissions) return;
  const status = await request<Result & { enabled: boolean }>({ type: 'cross-site-status' });
  tracksOtherSites = status.enabled;
  crossSiteToggle.textContent = tracksOtherSites ? 'Disable cross-site tracking' : 'Enable cross-site tracking';
  crossSiteToggle.disabled = !chrome.permissions;
}
crossSiteToggle.addEventListener('click', () => {
  void action('cross-site-feedback', async () => {
    const enabled = !tracksOtherSites;
    if (enabled && !await chrome.permissions.request(crossSiteAccess)) {
      throw new Error('Chrome did not grant access to additional sites.');
    }
    await request({ type: 'set-cross-site', enabled });
    await renderCrossSite();
    return tracksOtherSites ? 'Cross-site tracking is on. Reload any open job form to start tracking it.' : 'Cross-site tracking is off.';
  }, crossSiteToggle);
});
void renderCrossSite().catch(() => content('cross-site-feedback', 'Could not check Chrome site access.'));
const restoreForm = get<HTMLFormElement>('restore');
submit(restoreForm, 'settings-feedback', async fields => {
  const file = fields.get('backup');
  if (!(file instanceof File) || !file.size || file.size > BACKUP_LIMIT) throw new Error('Choose a JSON backup no larger than 10 MB.');
  const result = await request<Result & { added: number; merged: number }>({ type: 'restore', backup: await file.text() });
  restoreForm.reset();
  return `${result.added} applications added, ${result.merged} matched to existing applications.`;
});
submit(metadataForm, 'detail-feedback', async fields => {
  await request({ type: 'edit-application', key: activeKey, metadata: Object.fromEntries(fields) });
  return 'Application details saved.';
});
submit(eventForm, 'detail-feedback', async fields => {
  const entered = String(fields.get('occurredAt'));
  const interview = String(fields.get('interviewStartsAt') ?? '');
  const type = fields.get('type');
  await request({
    type: 'add-event', key: activeKey, event: {
      type, occurredAt: new Date(entered).toISOString(), evidence: fields.get('evidence'),
      interviewStartsAt: type === 'Interview Scheduled' && interview ? new Date(interview).toISOString() : undefined,
    },
  });
  (eventForm.elements.namedItem('evidence') as HTMLTextAreaElement).value = '';
  return 'Event added to the application history.';
});

function reload() {
  void refresh().then(() => { get('load-error').hidden = true; }).catch((error: unknown) => {
    content('load-error', error instanceof Error ? error.message : 'The tracker could not be loaded.');
    get('load-error').hidden = false;
  });
}
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.tracker) reload(); });
reload();
