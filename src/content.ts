import { applicationScope, captureApplication, clickedSubmission, greenhouseResumeFilename, isApplicationForm, isGreenhouseResumeRemoval, isResumeInput, postingLocation, receiptText } from './forms.ts';
import { applicationPage, captureUrl, postingAt, providerAt, sha256 } from './model.ts';
import type { CaptureMessage, Provider } from './model.ts';
import { postingSupport } from './posting-support.ts';
import { externalJobDetails } from './job-details.ts';

interface Selection {
  id: string;
  filename: string;
  hash?: string;
  digest: Promise<string | undefined>;
}

const selections = new WeakMap<File, Selection>();
const formSelections = new WeakMap<HTMLElement, Selection>();

function hasAttachedFilename(form: HTMLElement, filename: string): boolean {
  const uploadContainers: (Element | null)[] = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="file"]'))
    .filter(isResumeInput)
    .map(input => input.closest('.ashby-application-form-field-entry, .application-field') ?? input.parentElement);
  const externalUpload = form.querySelector('.upload-resume-focus-target');
  if (externalUpload) uploadContainers.push(externalUpload);
  return uploadContainers.some(container => Array.from(container?.querySelectorAll<HTMLElement>('span, div, p') ?? []).some(element =>
    element.children.length === 0 && element.textContent?.trim() === filename
    && !element.closest('[hidden], [aria-hidden="true"]'),
  ));
}

function selectionFor(file: File) {
  const existing = selections.get(file);
  if (existing) return existing;
  const selection: Selection = {
    id: crypto.randomUUID(),
    filename: file.name,
    digest: sha256(file).then(hash => {
      selection.hash = hash;
      return hash;
    }).catch(() => undefined),
  };
  selections.set(file, selection);
  return selection;
}

function send(message: CaptureMessage): Promise<boolean> {
  return chrome.runtime.sendMessage(message).then((reply: { accepted?: boolean }) => reply?.accepted === true).catch(() => false);
}

function currentProvider(): Provider | undefined {
  const url = captureUrl(location.href);
  return url && (providerAt(url) ?? 'Unknown');
}

function recordAttempt(form: HTMLElement, provider: Provider) {
  const url = captureUrl(location.href);
  const posting = url && applicationPage(url);
  if (!posting || !isApplicationForm(form, provider)) return;
  const files = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="file"]'))
    .filter(isResumeInput)
    .flatMap(input => Array.from(input.files ?? []));
  const file = files.length === 1 ? files[0] : undefined;
  const remembered = formSelections.get(form);
  const attached = provider === 'Greenhouse' ? greenhouseResumeFilename(form) : undefined;
  const stillAttached = remembered && (attached ? attached === remembered.filename : hasAttachedFilename(form, remembered.filename));
  const selection = file ? selectionFor(file)
    : files.length === 0 && stillAttached ? remembered : undefined;
  const resume = selection ? {
    filename: selection.filename,
    sha256: selection.hash,
  } : files.length === 0 && attached ? { filename: attached } : undefined;
  const capture = captureApplication(document, form, resume, provider);
  if (provider === 'Unknown') Object.assign(capture, externalJobDetails(document, posting));
  capture.postingSupport = postingSupport(document, posting);
  const attempt = send({ type: 'submit', capture, selectionId: selection?.id });
  if (selection && !selection.hash) {
    void Promise.all([attempt, selection.digest]).then(([accepted, digest]) => {
      if (accepted && digest) void send({
        type: 'resume-digest', filename: selection.filename, selectionId: selection.id, sha256: digest,
      });
    });
  }
}

document.addEventListener('change', event => {
  if (!event.isTrusted || !(event.target instanceof HTMLInputElement) || !isResumeInput(event.target)) return;
  const file = event.target.files?.[0];
  const provider = currentProvider();
  const form = provider && applicationScope(event.target, provider);
  if (!form) return;
  if (file) formSelections.set(form, selectionFor(file));
  else formSelections.delete(form);
}, true);

document.addEventListener('click', event => {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const provider = currentProvider();
  if (!provider) return;
  const button = event.target.closest('button');
  const externalResumeRemoval = provider === 'Unknown' && button?.closest('.upload-resume-focus-target')
    && /\bremove\b/i.test(button.getAttribute('aria-label') ?? button.textContent ?? '');
  if ((provider === 'Greenhouse' && isGreenhouseResumeRemoval(event.target)) || externalResumeRemoval) {
    const form = applicationScope(event.target, provider);
    if (form) formSelections.delete(form);
    return;
  }
  const form = clickedSubmission(event.target, provider);
  if (form) recordAttempt(form, provider);
}, true);

document.addEventListener('submit', event => {
  const provider = currentProvider();
  if (!provider || !event.isTrusted || !(event.target instanceof HTMLFormElement)) return;
  if (provider === 'Unknown') {
    const button = (event as SubmitEvent).submitter;
    if (!button || clickedSubmission(button, provider) !== event.target) return;
  }
  recordAttempt(event.target, provider);
}, true);

let lastReceipt = '';
let lastPostingDetails = '';
let lastReady = '';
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
  void send({ type: 'receipt', evidence, referrer: provider === 'Lever' || provider === 'Unknown' ? document.referrer : undefined }).then(accepted => {
    if (accepted) lastReceipt = receiptKey;
  }).finally(() => { receiptInFlight = false; });
}

function scanPage() {
  const url = captureUrl(location.href);
  const posting = url && postingAt(url);
  const provider = url && (providerAt(url) ?? 'Unknown');
  if (url && provider) {
    const formSelector = provider === 'Ashby' ? '#form[role="tabpanel"]' : provider === 'Unknown' ? 'form, [role="form"]' : 'form';
    const ready = Boolean(applicationPage(url) && [...document.querySelectorAll<HTMLElement>(formSelector)]
      .some(form => !form.closest('[hidden], [aria-hidden="true"]') && isApplicationForm(form, provider)));
    const readiness = (url.origin + url.pathname) + ':' + ready;
    if (readiness !== lastReady) {
      lastReady = readiness;
      void send({ type: 'tracking-ready', ready });
    }
  }
  if (posting && provider && url.pathname.replace(/\/$/, '').toLowerCase() === new URL(posting.url).pathname.toLowerCase()) {
    const job = provider === 'Unknown' ? externalJobDetails(document, posting) : { location: postingLocation(document, provider) };
    const details = { ...job, postingSupport: postingSupport(document, posting) };
    const signature = JSON.stringify([posting.key, details]);
    if ((details.location || details.title || details.employer || details.postingSupport !== undefined) && signature !== lastPostingDetails) {
      lastPostingDetails = signature;
      void send({ type: 'posting-details', details });
    }
  }
  scanReceipt();
}

const observer = new MutationObserver(() => {
  scanTimer ??= setTimeout(scanPage, 120);
});
observer.observe(document, { subtree: true, childList: true, characterData: true });
document.addEventListener('DOMContentLoaded', scanPage, { once: true });
window.addEventListener('pageshow', scanPage);
