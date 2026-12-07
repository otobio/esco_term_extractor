import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATA_DIR, openGazetteerSync } from '../src/gazetteer-bin.ts';
import { parseCountryInfo } from '../src/countries.ts';
import { DEFAULT_EUROPEAN_COUNTRIES, DEFAULT_GEONAMES, gazetteerCountryBucket } from '../src/location-store.ts';

const gaz = openGazetteerSync();
const info = parseCountryInfo(readFileSync(join(DATA_DIR, 'geonames', 'countryInfo.txt'), 'utf8'));
const resolveStructured = (text: string, country?: string) => gaz!.resolve([], text, country);

describe.skipIf(!gaz)('country coverage in the packed gazetteer', () => {
  it('has a country node for every countryInfo row', () => {
    const missing = info.filter((row) => resolveStructured(row.name).every((t) => t.termType !== 'depth0'));
    expect(missing.map((row) => row.iso)).toEqual([]);
  });

  it.each([
    ...DEFAULT_GEONAMES.map((g) => [g.countryName, g.iso]),
    ...DEFAULT_EUROPEAN_COUNTRIES.map((c) => [c.name, c.code]),
  ])('keeps previously supported country %s', (name, iso) => {
    const terms = resolveStructured(name);
    expect(terms.some((t) => t.termType === 'depth0' && t.languageCode === gazetteerCountryBucket(iso))).toBe(true);
  });

  it.each(DEFAULT_EUROPEAN_COUNTRIES.flatMap((c) => (c.aliases ?? []).map((a) => [a, c.code])))(
    'override alias %s resolves to %s',
    (alias, iso) => {
      const terms = resolveStructured(alias);
      expect(terms.some((t) => t.termType === 'depth0' && t.languageCode === gazetteerCountryBucket(iso))).toBe(true);
    },
  );

  it('resolves GeoNames own-language and new country names', () => {
    const cases: Array<[string, string]> = [
      ['Deutschland', 'de'],
      ['España', 'es'],
      ['Kenya', 'ke'],
      ['Polska', 'pl'],
    ];
    for (const [text, iso] of cases) {
      expect(resolveStructured(text).some((t) => t.termType === 'depth0' && t.languageCode === iso)).toBe(true);
    }
  });

  it('abstains on a free-text surface shared by two countries', () => {
    const terms = gaz!.resolve([{ text: 'Congo', source: 'text' }]);
    expect(terms.filter((t) => t.termType === 'depth0')).toEqual([]);
  });
});

describe.skipIf(!gaz)('synthetic countries never reuse a hierarchy locale code', () => {
  it('keeps Estonian places under Estonia, not Ethiopia', () => {
    const tallinn = resolveStructured('Tallinn', 'et');
    const countries = tallinn.filter((t) => t.termType === 'depth0');
    expect(countries.map((t) => t.canonicalKey)).toEqual(['location:depth0:estonia']);
  });

  it('gives Ethiopia its own language code, distinct from the Estonian locale', () => {
    const ethiopia = resolveStructured('Ethiopia').filter((t) => t.termType === 'depth0');
    expect(ethiopia.length).toBeGreaterThan(0);
    expect(ethiopia.every((t) => t.languageCode !== 'et')).toBe(true);
  });
});

describe.skipIf(!gaz)('home villages sharing a country name', () => {
  it.each(['Moldova', 'Siria'])('%s in a ro listing resolves the country, not the village', (name) => {
    const terms = gaz!.resolve([], name, 'ro', { foreign: 'keep', trustBareForeignCountry: true });
    expect(terms.map((t) => t.termType)).toEqual(['depth0']);
    expect(terms[0].languageCode).not.toBe('ro');
  });
});

describe.skipIf(!gaz)('common-word countries in the packed gazetteer', () => {
  const trusted = { foreign: 'keep' as const, trustBareForeignCountry: true };
  const free = (text: string) =>
    gaz!.resolve([{ text, source: 'text' }], undefined, 'ro', trusted).filter((t) => t.termType === 'depth0');

  it.each(['Michael Jordan is our manager', 'Contact Chad at hr', 'Turkey sandwiches'])('rejects bare "%s"', (text) => {
    expect(free(text)).toEqual([]);
  });

  it('still resolves a bare non-ambiguous country and a cued common-word country', () => {
    expect(free('clients in Germany').length).toBeGreaterThan(0);
    expect(free('country Jordan').length).toBeGreaterThan(0);
  });

  it('keeps a structured common-word country', () => {
    expect(gaz!.resolve([], 'Jordan', 'ro', trusted).some((t) => t.termType === 'depth0')).toBe(true);
  });
});
