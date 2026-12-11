import { postingAt } from './model.ts';
import type { Capture, Posting } from './model.ts';

export interface StructuredJob {
  '@type'?: unknown;
  url?: unknown;
  title?: unknown;
  description?: unknown;
  hiringOrganization?: { name?: unknown };
  jobLocation?: JobLocation | JobLocation[];
}

interface JobLocation {
  address?: { addressLocality?: unknown; addressRegion?: unknown; addressCountry?: unknown };
}

const regions = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
export function structuredJob(document: Document, posting: Posting): StructuredJob | undefined {
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data: StructuredJob = JSON.parse(script.textContent ?? '');
      if (data?.['@type'] !== 'JobPosting') continue;
      if (typeof data.url === 'string' && postingAt(new URL(data.url, document.URL))?.key !== posting.key) continue;
      return data;
    } catch {
      continue;
    }
  }
}

function label(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') || undefined : undefined;
}

function countryLabel(raw: unknown): string | undefined {
  const country = label(raw) ?? (raw && typeof raw === 'object' && 'name' in raw ? label(raw.name) : undefined);
  return country && /^[a-z]{2}$/i.test(country) ? regions.of(country.toUpperCase()) : country;
}

export function externalJobDetails(document: Document, posting: Posting): Pick<Capture, 'employer' | 'title' | 'location'> {
  const data = structuredJob(document, posting);
  const rawLocations = Array.isArray(data?.jobLocation) ? data.jobLocation : [data?.jobLocation];
  const places = rawLocations.flatMap(location => {
    const address = location?.address;
    const locality = label(address?.addressLocality);
    const region = label(address?.addressRegion);
    const distinctRegion = region && region.split(',')[0].trim() !== locality ? region : undefined;
    const parts = [locality, distinctRegion, countryLabel(address?.addressCountry)];
    return parts.some(Boolean) ? [parts.filter(Boolean).join(', ')] : [];
  });
  const smartHeader = posting.provider === 'SmartRecruiters' ? document.querySelector('.topbar-job-details') : null;
  const smartLocation = smartHeader?.querySelector('[aria-label="Location"]')?.closest('p')?.textContent;
  const heading = label(document.querySelector('main h1, h1')?.textContent)
    ?? label(smartHeader?.querySelector('p')?.textContent);
  const pinpoint = posting.provider === 'Pinpoint' ? /^New Application\s*\|\s*([^|]+)\|\s*(.+?)\s+Careers$/i.exec(document.title) : null;
  const pinpointListing = posting.provider === 'Pinpoint'
    && new URL(document.URL).pathname.replace(/\/$/, '') === new URL(posting.url).pathname;
  const pinpointEmployer = pinpointListing ? /\|\s*([^|]+?)\s+Careers$/i.exec(document.title)?.[1] : undefined;
  const pinpointLocation = pinpointListing ? [...document.querySelectorAll('dl dt')].find(term =>
    /^location\s*:?$/i.test(label(term.textContent) ?? '') && term.nextElementSibling?.tagName === 'DD',
  )?.nextElementSibling?.textContent : undefined;
  const hrManagerTitle = posting.provider === 'HR Manager'
    ? /^Talentech\s+-\s+(.+?)\s+-\s+Application Form$/i.exec(document.title)?.[1]
    : undefined;
  const title = label(data?.title) ?? label(hrManagerTitle) ?? label(pinpoint?.[1]) ?? (heading && !/^(?:apply|apply now|careers|job application|single position)$/i.test(heading)
    ? heading.replace(/^apply(?:\s+(?:for|to)\s+|:\s*)/i, '') : undefined);
  const smartPrefix = title ? title + ' - ' : '';
  const smartPageTitle = document.title.replace(/^Easy apply - /i, '');
  const smartCompany = posting.provider === 'SmartRecruiters' && smartPrefix && smartPageTitle.startsWith(smartPrefix)
    ? label(smartPageTitle.slice(smartPrefix.length)) : undefined;
  const siteName = document.querySelector('meta[property="og:site_name"]')?.getAttribute('content');
  return { title, employer: label(data?.hiringOrganization?.name) ?? label(pinpoint?.[2]) ?? label(pinpointEmployer) ?? smartCompany ?? label(siteName),
    location: places.length ? places.join(' / ') : label(pinpointLocation) ?? label(smartLocation) };
}
