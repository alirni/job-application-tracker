import { applicationScope, ashbyAutofill, ashbyFileControl, ashbyResumeAttachment, ashbyResumeField, captureApplication, clickedSubmission, greenhouseResumeFilename, hrManagerResumeFilename, hrManagerResumeNames, isApplicationForm, isGreenhouseResumeRemoval, isHrManagerCvRemoval, isHrManagerCvUpload, isResumeInput, postingLocation, receiptText, smartResumeInputs } from './forms.ts';
import { applicationPage, captureUrl, postingAt, postingProvider, providerAt, sha256 } from './model.ts';
import type { CaptureMessage, Provider, Resume } from './model.ts';
import { postingSupport } from './posting-support.ts';
import { externalJobDetails } from './job-details.ts';

interface Selection {
  id: string;
  filename: string;
  hash?: string;
}

const selections = new WeakMap<File, Selection>();
const formSelections = new WeakMap<HTMLElement, Selection>();
const ashbyAutofillSelections = new WeakMap<HTMLElement, Selection>();
const watchedSmartInputs = new WeakSet<HTMLInputElement>();
const reportedHrUploads = new WeakSet<File>();
const clickedAttempts = new WeakMap<HTMLElement, number>();

function hasAttachedFilename(form: HTMLElement, filename: string): boolean {
  const uploadContainers: (Element | null)[] = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="file"]'))
    .filter(isResumeInput)
    .map(input => input.closest('.ashby-application-form-field-entry, .application-field') ?? input.parentElement);
  const externalUpload = form.querySelector('.upload-resume-focus-target');
  if (externalUpload) uploadContainers.push(externalUpload);
  const smartUpload = form.querySelector('oc-resume-upload');
  if (smartUpload) uploadContainers.push(smartUpload);
  const scopes = [...uploadContainers, ...Array.from(smartUpload?.querySelectorAll('spl-dropzone') ?? [], zone => zone.shadowRoot)];
  return scopes.some(container => Array.from(container?.querySelectorAll<HTMLElement>('span, div, p') ?? []).some(element =>
    element.children.length === 0 && element.textContent?.trim() === filename
    && !element.closest('[hidden], [aria-hidden="true"]'),
  ));
}

function selectionFor(file: File) {
  const existing = selections.get(file);
  if (existing) return existing;
  const selection: Selection = { id: crypto.randomUUID(), filename: file.name };
  selections.set(file, selection);
  void sha256(file).then(hash => {
    selection.hash = hash;
    void send({ type: 'resume-digest', filename: selection.filename, selectionId: selection.id, sha256: hash });
    scheduleScan();
  }).catch(() => undefined);
  return selection;
}

async function send(message: CaptureMessage): Promise<boolean> {
  try {
    const reply: { accepted?: boolean } | undefined = await chrome.runtime.sendMessage(message);
    return reply?.accepted === true;
  } catch {
    return false;
  }
}

function currentProvider(): Provider | undefined {
  const url = captureUrl(location.href);
  const posting = url && postingAt(url);
  return url && (providerAt(url) ?? (posting && postingProvider(posting)));
}

function selectedResume(form: HTMLElement, provider: Provider): { resume?: Resume; selectionId?: string } {
  if (provider === 'Ashby') {
    const attachment = ashbyResumeAttachment(form);
    if (!attachment?.complete) return {};
    const autofillCompleted = /^Autofill completed!/i.test(form.querySelector(
      ashbyAutofill + ' .ashby-application-form-autofill-input-form-alert',
    )?.textContent?.trim() ?? '');
    const selection = formSelections.get(form) ?? (autofillCompleted ? ashbyAutofillSelections.get(form) : undefined);
    if (selection?.filename === attachment.filename) {
      return { resume: { filename: selection.filename, sha256: selection.hash }, selectionId: selection.id };
    }
    return { resume: { filename: attachment.filename } };
  }
  const inputs = provider === 'HR Manager' ? [] : provider === 'SmartRecruiters' ? smartResumeInputs(form)
    : [...form.querySelectorAll<HTMLInputElement>('input[type="file"]')].filter(isResumeInput);
  const files = inputs.flatMap(input => [...input.files ?? []]);
  const file = files.length === 1 ? files[0] : undefined;
  const remembered = formSelections.get(form);
  const attached = provider === 'Greenhouse' ? greenhouseResumeFilename(form)
    : provider === 'HR Manager' ? hrManagerResumeFilename(form) : undefined;
  const stillAttached = remembered && (attached ? attached === remembered.filename : hasAttachedFilename(form, remembered.filename));
  const selection = file ? selectionFor(file)
    : files.length === 0 && stillAttached ? remembered : undefined;
  const resume = selection ? {
    filename: selection.filename,
    sha256: selection.hash,
  } : files.length === 0 && attached ? { filename: attached } : undefined;
  return { resume, selectionId: selection?.id };
}

function recordAttempt(form: HTMLElement, provider: Provider) {
  const url = captureUrl(location.href);
  const posting = url && applicationPage(url);
  if (!posting || !isApplicationForm(form, provider)) return;
  const { resume, selectionId } = selectedResume(form, provider);
  const capture = captureApplication(document, form, resume, provider);
  if (posting.key.startsWith('external:')) Object.assign(capture, externalJobDetails(document, posting));
  capture.postingSupport = postingSupport(document, posting);
  void send({ type: 'submit', capture, selectionId });
}

function rememberHrUpload(event: Event) {
  if (!event.isTrusted || !(event.target instanceof HTMLInputElement) || !isHrManagerCvUpload(event.target)) return;
  const input = event.target;
  const file = input.files?.length === 1 ? input.files[0] : undefined;
  if (!file || !input.form || reportedHrUploads.has(file)) return;
  reportedHrUploads.add(file);
  // The site uploads immediately on change. Observe the File before its handler clears the input.
  // A pre-existing CV with this name could still be the attached file if the upload fails.
  if (hrManagerResumeNames(input.form).includes(file.name)) {
    void send({ type: 'resume-upload' });
    return;
  }
  const selection = selectionFor(file);
  void send({ type: 'resume-upload', selection: { filename: file.name, id: selection.id } });
}

function rememberAshbyFile(form: HTMLElement, target: Element, file: File | undefined) {
  const field = ashbyResumeField(form);
  const isAutofill = Boolean(target.closest(ashbyAutofill));
  if (!isAutofill && !field?.contains(target)) return;
  // Clear earlier observations even if a replacement has the same filename.
  formSelections.delete(form);
  ashbyAutofillSelections.delete(form);
  if (file && ashbyResumeAttachment(form)?.filename !== file.name) {
    const selections = isAutofill ? ashbyAutofillSelections : formSelections;
    selections.set(form, selectionFor(file));
  }
  scheduleScan();
}

document.addEventListener('input', event => {
  if (currentProvider() === 'HR Manager') rememberHrUpload(event);
}, true);
document.addEventListener('change', event => {
  if (!event.isTrusted || !(event.target instanceof HTMLInputElement)) return;
  const provider = currentProvider();
  if (provider === 'HR Manager') {
    rememberHrUpload(event);
    return;
  }
  if (provider === 'Ashby') {
    const form = applicationScope(event.target, provider);
    if (form && event.target.type === 'file') rememberAshbyFile(form, event.target, event.target.files?.[0]);
    return;
  }
  if (!isResumeInput(event.target)) return;
  const file = event.target.files?.[0];
  const form = provider && applicationScope(event.target, provider);
  if (!form) return;
  if (file) formSelections.set(form, selectionFor(file));
  else formSelections.delete(form);
  scheduleScan();
}, true);

document.addEventListener('drop', event => {
  if (!event.isTrusted || event.dataTransfer?.files.length !== 1) return;
  const provider = currentProvider();
  if (!provider) return;
  const targets = provider === 'Ashby' ? ashbyFileControl + ', ' + ashbyAutofill
    : 'oc-resume-upload, .upload-resume-dropzone';
  const upload = event.composedPath().find((element): element is Element =>
    element instanceof Element && element.matches(targets));
  if (!upload) return;
  const form = applicationScope(upload, provider);
  if (!form) return;
  if (provider === 'Ashby') rememberAshbyFile(form, upload, event.dataTransfer.files[0]);
  else {
    formSelections.set(form, selectionFor(event.dataTransfer.files[0]));
    scheduleScan();
  }
}, true);

document.addEventListener('click', event => {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const provider = currentProvider();
  if (!provider) return;
  const target = provider === 'SmartRecruiters'
    ? event.composedPath().find((element): element is Element => element instanceof Element) ?? event.target
    : event.target;
  const button = target.closest('button');
  const externalResumeRemoval = provider === 'Unknown' && button?.closest('.upload-resume-focus-target')
    && /\bremove\b/i.test(button.getAttribute('aria-label') ?? button.textContent ?? '');
  if ((provider === 'Greenhouse' && isGreenhouseResumeRemoval(event.target)) || externalResumeRemoval) {
    const form = applicationScope(event.target, provider);
    if (form) formSelections.delete(form);
    return;
  }
  if (provider === 'Ashby' && target.closest('.ashby-application-form-input-file-item-delete')) {
    const form = applicationScope(target, provider);
    if (form && ashbyResumeField(form)?.contains(target)) {
      formSelections.delete(form);
      ashbyAutofillSelections.delete(form);
      scheduleScan();
    }
  }
  if (provider === 'HR Manager' && isHrManagerCvRemoval(target)) void send({ type: 'resume-upload' });
  const form = clickedSubmission(target, provider);
  if (form) {
    clickedAttempts.set(form, performance.now());
    recordAttempt(form, provider);
  }
}, true);

document.addEventListener('submit', event => {
  const provider = currentProvider();
  if (!provider || !event.isTrusted || !(event.target instanceof HTMLFormElement)) return;
  const clicked = clickedAttempts.get(event.target);
  clickedAttempts.delete(event.target);
  if (clicked !== undefined && performance.now() - clicked < 500) return;
  if (provider === 'Unknown' || provider === 'Pinpoint' || provider === 'HR Manager') {
    const button = (event as SubmitEvent).submitter;
    if (!button || clickedSubmission(button, provider) !== event.target) return;
  }
  recordAttempt(event.target, provider);
}, true);

let lastReceipt = '';
let lastPostingDetails = '';
let lastReady = '';
let readyAttempts = 0;
let readyPending = false;
let receiptInFlight = false;
let scanTimer: ReturnType<typeof setTimeout> | undefined;
function scanReceipt() {
  scanTimer = undefined;
  if (receiptInFlight) return;
  const provider = currentProvider();
  if (!provider || (provider === 'Lever' && !/\/thanks\/?$/i.test(location.pathname))) return;
  const evidence = receiptText(document, provider);
  if (!evidence) return;
  const receiptKey = location.origin + location.pathname + ':' + evidence;
  if (receiptKey === lastReceipt) return;
  receiptInFlight = true;
  void send({ type: 'receipt', evidence, referrer: document.referrer || undefined }).then(accepted => {
    if (accepted) lastReceipt = receiptKey;
  }).finally(() => { receiptInFlight = false; });
}

function reportReadiness(key: string, ready: boolean, evidence?: { resume?: Resume; selectionId?: string }) {
  if (key !== lastReady) {
    lastReady = key;
    readyAttempts = 0;
  }
  if (readyPending || readyAttempts >= 3) return;
  readyAttempts++;
  readyPending = true;
  void send({ type: 'tracking-ready', ready, ...evidence }).then(accepted => {
    readyPending = false;
    if (accepted && key === lastReady) readyAttempts = 3;
    else if (readyAttempts < 3) setTimeout(scanPage, key === lastReady ? 400 : 0);
  });
}

function watchSmartInputs(form: HTMLElement) {
  for (const input of smartResumeInputs(form)) {
    if (watchedSmartInputs.has(input)) continue;
    watchedSmartInputs.add(input);
    input.addEventListener('change', event => {
      if (!event.isTrusted) return;
      const file = input.files?.[0];
      if (file) formSelections.set(form, selectionFor(file));
      else formSelections.delete(form);
      scheduleScan();
    }, true);
  }
}

function scanPage() {
  const url = captureUrl(location.href);
  const posting = url && postingAt(url);
  const provider = posting && postingProvider(posting);
  if (url && provider) {
    const formSelector = provider === 'Ashby' ? '#form[role="tabpanel"]'
      : provider === 'SmartRecruiters' ? 'oc-oneclick-form' : 'form, [role="form"]';
    const form = applicationPage(url) && [...document.querySelectorAll<HTMLElement>(formSelector)]
      .find(form => !form.closest('[hidden], [aria-hidden="true"]') && isApplicationForm(form, provider));
    if (form && provider === 'SmartRecruiters') watchSmartInputs(form);
    const evidence = form ? selectedResume(form, provider) : undefined;
    reportReadiness(JSON.stringify([posting.key, Boolean(form), evidence]), Boolean(form), evidence);
  }
  if (posting && provider && url.pathname.replace(/\/$/, '').toLowerCase() === new URL(posting.url).pathname.toLowerCase()) {
    const job = posting.key.startsWith('external:') ? externalJobDetails(document, posting) : { location: postingLocation(document, provider) };
    const details = { ...job, postingSupport: postingSupport(document, posting) };
    const signature = JSON.stringify([posting.key, details]);
    if ((details.location || details.title || details.employer || details.postingSupport !== undefined) && signature !== lastPostingDetails) {
      lastPostingDetails = signature;
      void send({ type: 'posting-details', details });
    }
  }
  scanReceipt();
}

function scheduleScan() {
  scanTimer ??= setTimeout(scanPage, 120);
}

const observer = new MutationObserver(scheduleScan);
observer.observe(document, { subtree: true, childList: true, characterData: true });
document.addEventListener('DOMContentLoaded', scanPage, { once: true });
window.addEventListener('pageshow', scanPage);
window.addEventListener('focus', () => { lastReady = ''; scanPage(); });
