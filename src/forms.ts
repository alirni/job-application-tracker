import { receiptStatement } from './model.ts';
import type { Capture, Provider, Salary } from './model.ts';

const resumeLabel = /\b(?:resume|résumé|cv)\b/i;
const coverLabel = /\bcover[\s_-]*letter\b/i;

const desiredPayLabel =
  /(?:\b(?:desired|expected|requested|target|minimum)\b.{0,40}\b(?:salary|compensation|pay)\b|\b(?:salary|compensation|pay)\b.{0,35}\b(?:expectations?|requirements?|desired|requested)\b)/i;
const authorizationQuestion =
  /^(?:do|will|would) you\b(?:[ ,]+(?:now|currently|or|and|in the future|at any point))*[ ,]+(?:need|require)\b[^?]{0,120}\b(?:(?:work|employment) (?:visa|permit|authorization|authorisation)|visa sponsorship)\b/i;

export function text(value: string | null | undefined): string {
  return value?.trim().replace(/\s+/g, ' ') ?? '';
}

function accessibleLabel(element: Element): string {
  const ids = element.getAttribute('aria-labelledby')?.split(/\s+/) ?? [];
  return text([element.getAttribute('aria-label'), ...ids.map(id => element.ownerDocument.getElementById(id)?.textContent)]
    .filter(Boolean).join(' '));
}

export function fieldLabel(field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): string {
  return text([accessibleLabel(field), ...Array.from(field.labels ?? [], label => label.textContent)].filter(Boolean).join(' '));
}

function workAuthorizationAnswer(form: HTMLElement): Capture['needsWorkAuthorization'] {
  const answers = new Set<'Yes' | 'No'>();
  const controls = form.querySelectorAll<HTMLSelectElement | HTMLInputElement>('select:not([multiple]), input[type="radio"]:checked');
  for (const control of controls) {
    if (control.matches(':disabled') || control.closest('[hidden], [aria-hidden="true"]')) continue;
    let question = fieldLabel(control);
    let answer: string;
    if (control.tagName === 'SELECT') {
      const option = (control as HTMLSelectElement).selectedOptions[0];
      if (!option || option.matches(':disabled') || !option.value.trim()) continue;
      answer = text(option.label);
    } else {
      answer = question;
      const group = control.closest('fieldset, [role="radiogroup"], .application-question, .ashby-application-form-field-entry');
      if (!group || !form.contains(group)) continue;
      question = accessibleLabel(group) || text(group.querySelector(':scope > legend, :scope > .application-label')?.textContent);
    }
    if (!authorizationQuestion.test(question)) continue;
    if (/^yes$/i.test(answer)) answers.add('Yes');
    if (/^no$/i.test(answer)) answers.add('No');
  }
  if (answers.size === 1) return answers.values().next().value;
}

function uploadLabel(input: HTMLInputElement): string {
  const own = text([input.name, input.id, fieldLabel(input)].join(' ').replace(/[_.-]/g, ' '));
  if (resumeLabel.test(own) || coverLabel.test(own)) return own;
  let group = input.parentElement;
  while (group && group.tagName !== 'FORM' && group.tagName !== 'BODY') {
    if (group.querySelectorAll('input[type="file"]').length > 1) break;
    const label = text(group.querySelector('legend, label, [role="heading"]')?.textContent);
    if (resumeLabel.test(label) || coverLabel.test(label)) return label;
    group = group.parentElement;
  }
  return own;
}

export function isResumeInput(input: HTMLInputElement): boolean {
  if (input.type !== 'file') return false;
  if (input.closest('.upload-resume-dropzone')) return true;
  const label = uploadLabel(input);
  return resumeLabel.test(label) && !coverLabel.test(label);
}

const greenhouseResumeAttachment = '.file-upload[aria-labelledby="upload-label-resume"] .file-upload__filename';

export function greenhouseResumeFilename(form: HTMLElement): string | undefined {
  const name = form.querySelector(`${greenhouseResumeAttachment} > p`);
  if (name && !name.closest('[hidden], [aria-hidden="true"]')) return name.textContent?.trim() || undefined;
}

export function isGreenhouseResumeRemoval(target: Element): boolean {
  return Boolean(target.closest(`${greenhouseResumeAttachment} button`));
}

export function parseSalary(raw: string, label: string): Salary {
  const result: Salary = { raw };
  const context = `${raw} ${label}`;
  const currencies = new Set(context.toUpperCase().match(/\b(?:EUR|GBP|USD|CAD|PLN|SEK|DKK|NOK|CZK|CHF|AMD|AUD)\b/g));
  if (context.includes('€')) currencies.add('EUR');
  if (context.includes('£')) currencies.add('GBP');
  if (currencies.size === 1) result.currency = [...currencies][0];
  const periods = [
    ['Year', /\b(?:annually|annual|yearly|per year|per annum)\b|\/\s*(?:year|yr)\b/i],
    ['Month', /\b(?:monthly|per month)\b|\/\s*(?:month|mo)\b/i],
    ['Week', /\b(?:weekly|per week)\b|\/\s*(?:week|wk)\b/i],
    ['Day', /\b(?:daily|per day)\b|\/\s*day\b/i],
    ['Hour', /\b(?:hourly|per hour)\b|\/\s*(?:hour|hr)\b/i],
  ] as const;
  const matchedPeriods = periods.filter(([, pattern]) => pattern.test(context));
  if (matchedPeriods.length === 1) result.period = matchedPeriods[0][0];
  const gross = /\bgross\b/i.test(context);
  const net = /\bnet\b/i.test(context);
  if (gross !== net) result.basis = gross ? 'Gross' : 'Net';

  const numeric = raw.replace(/\b(?:EUR|GBP|USD|CAD|PLN|SEK|DKK|NOK|CZK|CHF|AMD|AUD|gross|net|annually|annual|monthly|yearly|weekly|daily|hourly|per year|per annum|per month|per week|per day|per hour)\b/gi, '')
    .replace(/\/\s*(?:year|yr|month|mo|week|wk|day|hour|hr)\b/gi, '')
    .replace(/[€£$]/g, '')
    .trim();
  const matches = /^([\d., ]+)(?:\s*(?:[–—-]|\bto\b)\s*([\d., ]+))?$/i.exec(numeric);
  const amount = (value?: string) => {
    const cleaned = value?.trim().replace(/\s+/g, ' ') ?? '';
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?: \d{3})+)(?:\.\d{1,2})?$/.test(cleaned)) return;
    const number = Number(cleaned.replace(/[, ]/g, ''));
    if (Number.isFinite(number)) return number;
  };
  if (matches) {
    const min = amount(matches[1]);
    const max = matches[2] ? amount(matches[2]) : min;
    if (min !== undefined && max !== undefined && max >= min) {
      result.min = min;
      result.max = max;
    }
  }
  return result;
}

export function applicationScope(target: Element, provider: Provider): HTMLElement | undefined {
  if (provider === 'Ashby') return target.closest<HTMLElement>('#form[role="tabpanel"]') ?? undefined;
  if (provider === 'Unknown') return target.closest<HTMLElement>('form, [role="form"]') ?? undefined;
  return target.closest<HTMLFormElement>('form') ?? undefined;
}

function buttonLabel(button: HTMLButtonElement | HTMLInputElement): string {
  return text(button.getAttribute('aria-label') || (button.tagName === 'INPUT' ? (button as HTMLInputElement).value : button.textContent));
}

const explicitJobSubmission = /^(?:submit (?:my |your |the )?application|send (?:my |your |the )?application)$/i;
const journeySubmit = /^(?:submit|apply|send)$/i;

export function clickedSubmission(target: Element, provider: Provider): HTMLElement | undefined {
  const button = target.closest<HTMLButtonElement | HTMLInputElement>('button, input[type="submit"]');
  if (!button || button.disabled) return;
  if (provider === 'Unknown' && button.matches('[data-apply-next]')) return;
  if (provider === 'Unknown' && button.type === 'submit' && button.matches('[data-apply-submit]')) {
    return applicationScope(button, provider);
  }
  const explicitLeverSubmit = provider === 'Lever' && button.matches('#btn-submit, [data-qa="btn-submit"]');
  const label = buttonLabel(button);
  if (button.type !== 'submit' && !explicitLeverSubmit && !(provider === 'Unknown' && explicitJobSubmission.test(label))) return;
  if (provider === 'Unknown' && journeySubmit.test(label)) return applicationScope(button, provider);
  if (/^(?:submit(?:\s+(?:my|your))?(?:\s+application)?|apply|send (?:my |your |the )?application)$/i.test(label)) return applicationScope(button, provider);
}

export function postingLocation(document: Document, provider: Provider): string | undefined {
  const selectors = provider === 'Lever' ? '.posting-header .location, .posting-headline .location'
    : provider === 'Ashby' ? '.ashby-job-posting-location' : '.job__location, #app_body .location';
  const hidden = 'form, [hidden], [aria-hidden="true"]';
  const ashbyLocation = provider === 'Ashby' && Array.from(document.querySelectorAll('h2'))
    .find(heading => !heading.closest(hidden) && text(heading.textContent) === 'Location')?.nextElementSibling;
  const candidates = [ashbyLocation || undefined, ...document.querySelectorAll(selectors)];
  for (const candidate of candidates) {
    if (!candidate || candidate.closest(hidden)) continue;
    const location = text(candidate.textContent);
    if (location) return location;
  }
}

export function captureApplication(
  document: Document, form: HTMLElement, captureResume?: Capture['resume'], provider: Provider = 'Greenhouse',
): Capture {
  const titleSelector = provider === 'Lever' ? '.posting-header h2, h1'
    : provider === 'Ashby' ? '.ashby-job-posting-heading, h1' : 'main h1, #app_body h1, h1';
  const title = text(document.querySelector(titleSelector)?.textContent);
  const companyMeta = text(document.querySelector('meta[property="og:site_name"]')?.getAttribute('content'));
  const companyTitle = title && provider === 'Ashby' && document.title.startsWith(title + ' @ ')
    ? document.title.slice(title.length + 3)
    : title && provider === 'Lever' && document.title.endsWith(' - ' + title)
      ? document.title.slice(0, -(title.length + 3))
      : /^Job Application for .+ at (.+?)(?:\s*\|\s*Greenhouse)?$/i.exec(document.title)?.[1];
  const employer = text(document.querySelector('.company-name')?.textContent).replace(/^at\s+/i, '')
    || text(companyTitle)
    || (companyMeta && !/^(?:greenhouse(?: software)?|ashby|lever)$/i.test(companyMeta) ? companyMeta : '');
  const pay = Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), select, textarea'))
    .map(field => ({ field, label: fieldLabel(field) }))
    .filter(({ label }) => desiredPayLabel.test(label))
    .map(({ field, label }) => ({ label, value: text(field.value) }))
    .filter(({ value }) => value && value.length <= 200);
  const coverLetter = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="file"]'))
    .some(field => coverLabel.test(uploadLabel(field)) && Boolean(field.files?.length));
  return {
    title: title || undefined,
    employer: employer || undefined,
    location: postingLocation(document, provider),
    resume: captureResume,
    salary: pay.length === 1 ? parseSalary(pay[0].value, pay[0].label) : undefined,
    coverLetter: coverLetter ? 'Yes' : undefined,
    needsWorkAuthorization: workAuthorizationAnswer(form),
  };
}

export function receiptText(document: Document, provider: Provider = 'Greenhouse'): string | undefined {
  const panel = provider === 'Ashby' ? document.querySelector('#form[role="tabpanel"]') : null;
  const scope = panel ?? document;
  const candidates = scope.querySelectorAll<HTMLElement>(
    'h1, h2, h3, [role="status"], .application-confirmation, #application_confirmation, [data-success-heading] + p',
  );
  for (const element of candidates) {
    if (element.closest('form, [hidden], [aria-hidden="true"]')) continue;
    const style = document.defaultView?.getComputedStyle(element);
    if (style?.display === 'none' || style?.visibility === 'hidden') continue;
    const content = text(element.textContent);
    // Retain only the recognized receipt wording, never personalized page text.
    const evidence = receiptStatement(content);
    if (evidence) return evidence;
  }
}

export function isApplicationForm(form: HTMLElement, provider: Provider = 'Greenhouse'): boolean {
  if (!form.querySelector('input[type="email"], input[autocomplete="email"], input[name="email"], #email')) return false;
  if (provider === 'Ashby') {
    return form.matches('#form[role="tabpanel"]') && Boolean(form.querySelector('.ashby-application-form-submit-button, button[type="submit"]'));
  }
  if (provider === 'Lever') return form.matches('form#application-form');
  if (provider === 'Unknown') {
    if (form.querySelector('input[type="password"]')) return false;
    const hasResume = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="file"]')).some(isResumeInput);
    return Array.from(form.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input[type="submit"]'))
      .some(button => explicitJobSubmission.test(buttonLabel(button))
        || (hasResume && button.type === 'submit'
          && (button.matches('[data-apply-next], [data-apply-submit]') || journeySubmit.test(buttonLabel(button))
            || /^(?:next|continue)(?:\s*[:–—-]|$)/i.test(buttonLabel(button)))));
  }
  return form.matches('form#application-form')
    || Array.from(form.querySelectorAll<HTMLInputElement>('input[type="file"]')).some(isResumeInput);
}
