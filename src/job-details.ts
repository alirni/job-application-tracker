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
  const heading = label(document.querySelector('main h1, h1')?.textContent);
  const title = label(data?.title) ?? (heading && !/^(?:apply|apply now|careers|job application|single position)$/i.test(heading)
    ? heading.replace(/^apply(?:\s+(?:for|to)\s+|:\s*)/i, '') : undefined);
  const siteName = document.querySelector('meta[property="og:site_name"]')?.getAttribute('content');
  return { title, employer: label(data?.hiringOrganization?.name) ?? label(siteName), location: places.length ? places.join(' / ') : undefined };
}
