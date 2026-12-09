import { postingAt, postingProvider } from './model.ts';
import type { Posting, PostingSupport } from './model.ts';

const descriptionSelectors = {
  Greenhouse: '.job__description, #app_body #content',
  Ashby: '.ashby-job-posting-description',
  Lever: '.posting-page .section-wrapper:not(.accent-section)',
};
const ignored = 'form, script, style, noscript, template, [hidden], [aria-hidden="true"]';
const blocks = 'p, div, section, article, li, br, h1, h2, h3, h4, h5, h6';
const visa = String.raw`(?:(?:work|employment) visa sponsorship|visa sponsorship|work permit sponsorship|sponsorship for (?:a )?(?:work visa|work permit))`;
const role = String.raw`(?: for this (?:role|position|job|vacancy))?`;
const offers = new RegExp(String.raw`^(?:we (?:offer|provide|can provide|will provide) ${visa}|we (?:can|will) sponsor (?:a )?(?:work visas?|work permits?)|${visa} (?:is (?:available|offered|provided)|will be provided))${role}[.!]?$`, 'i');
const declines = new RegExp(String.raw`^(?:no ${visa}|${visa} (?:is (?:not available|not offered|not provided|unavailable)|will not be provided)|we (?:do not|don't|cannot|can't|will not|won't|are unable to) (?:offer |provide |support )${visa}|we (?:cannot|can't|will not|won't) sponsor (?:a )?(?:work visas?|work permits?)|this (?:role|position|job|vacancy) (?:is not eligible for|does not offer) ${visa})${role}(?: at this time)?[.!]?$`, 'i');
const qualifier = /\b(?:must|need to|required to) (?:already|currently) (?:hold|have|be)\b[^.!?]{0,100}\b(?:work permit|authori[sz](?:ed|ation) to work|work authori[sz]ation|right to work|eligible to work)\b|\bsponsorship\b[^.!?]{0,50}\b(?:only|limited to|case[- ]by[- ]case|subject to|existing work permits?|transfers?)\b/i;
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

function descriptionText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (node.nodeType === 1 && (node as Element).matches(ignored)) return '';
  const body = Array.from(node.childNodes, descriptionText).join('');
  return node.nodeType === 1 && (node as Element).matches(blocks) ? '\n' + body + '\n' : body;
}

function structuredDescription(document: Document, posting: Posting): string {
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    let data: { '@type'?: unknown; description?: unknown; url?: unknown } | null;
    try {
      data = JSON.parse(script.textContent ?? '');
    } catch {
      continue;
    }
    if (data?.['@type'] !== 'JobPosting' || typeof data.description !== 'string') continue;
    if (typeof data.url === 'string') {
      try {
        if (postingAt(new URL(data.url, document.URL))?.key !== posting.key) continue;
      } catch {
        continue;
      }
    }
    const template = document.createElement('template');
    template.innerHTML = data.description;
    return descriptionText(template.content);
  }
  return '';
}

export function postingSupport(document: Document, posting: Posting): PostingSupport | null | undefined {
  const provider = postingProvider(posting);
  if (provider === 'Unknown' || provider === 'LinkedIn' || provider === 'HiBob') return;
  const description = Array.from(document.querySelectorAll(descriptionSelectors[provider]))
    .filter(element => !element.closest(ignored)).map(descriptionText).join('\n').trim()
    || structuredDescription(document, posting).trim();
  if (!description) return;

  const statements = new Map<PostingSupport['status'], string>();
  for (const line of description.split('\n')) {
    for (const { segment } of sentences.segment(line)) {
      const statement = segment.trim().replace(/\s+/g, ' ');
      const normalized = statement.replaceAll('’', "'");
      if (offers.test(normalized)) statements.set('Yes', statement);
      if (declines.test(normalized)) statements.set('No', statement);
    }
  }
  if (statements.size !== 1) return null;
  const [status, statement] = [...statements][0];
  if (status === 'Yes' && qualifier.test(description.replace(/\s+/g, ' '))) return null;
  return { status, statement };
}
