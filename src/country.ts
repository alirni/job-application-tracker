const regionNames = new Intl.DisplayNames('en', { type: 'region' });
const countryCodes = ('AD AL AM AT AU BA BE BG BY CA CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IL IN IS IT LI LT LU LV '
  + 'MC MD ME MK MT NL NO NZ PL PT RO RS SE SI SK TR UA US VA').split(' ');

function normalize(value: string): string {
  return value.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

const countries = new Map(countryCodes.map(code => {
  const name = regionNames.of(code)!;
  return [normalize(name), name];
}));
const aliases = new Map([
  ['uk', 'United Kingdom'], ['u.k.', 'United Kingdom'],
  ['england', 'United Kingdom'], ['scotland', 'United Kingdom'],
  ['wales', 'United Kingdom'], ['northern ireland', 'United Kingdom'],
  ['usa', 'United States'], ['u.s.a.', 'United States'],
  ['czech republic', 'Czechia'],
]);
const places = new Map([
  ['bucharest', 'Romania'], ['bucuresti', 'Romania'],
  ['bratislava', 'Slovakia'], ['copenhagen', 'Denmark'], ['helsinki', 'Finland'],
  ['ljubljana', 'Slovenia'], ['reykjavik', 'Iceland'], ['tallinn', 'Estonia'],
  ['vilnius', 'Lithuania'], ['zagreb', 'Croatia'], ['yerevan', 'Armenia'],
  ['british columbia', 'Canada'], ['nova scotia', 'Canada'], ['quebec', 'Canada'],
]);

export function countryForPlace(place: string | undefined): string | undefined {
  return place ? places.get(normalize(place)) : undefined;
}

function countryForPart(location: string): string | undefined {
  const clean = normalize(location).replace(/\s*(?:\((?:hybrid|remote|on[- ]site)\)|\s[-–—]\s(?:hybrid|remote|on[- ]site))$/, '');
  const components = clean.split(/\s*[,()]\s*/);
  const matches = new Set(components.flatMap(component => {
    const country = countries.get(component) ?? aliases.get(component) ?? places.get(component);
    return country ? [country] : [];
  }));
  if (matches.size === 1) return matches.values().next().value;
}

export function countryForLocation(location: string | undefined): string | undefined {
  if (!location) return;
  const parts = location.split(/\s*[/;|•\n]\s*|\s+or\s+/i).map(countryForPart);
  const [country] = parts;
  if (country && parts.every(part => part === country)) return country;
}
