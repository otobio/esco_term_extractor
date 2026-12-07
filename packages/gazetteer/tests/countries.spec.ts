import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadCountryAltNames,
  mergeCountries,
  parseCountryInfo,
  reportCollisions,
  type CountryInfoRow,
} from '../src/countries.ts';
import type { CountryDef } from '../src/location-store.ts';

/*
 * Synthetic countryInfo / alternateNames fixtures only: country names are opaque
 * strings and ISO codes are made up, so the assertions describe generator rules,
 * not real geography.
 */

function infoLine(iso: string, name: string, geonameId: string, languages: string): string {
  const cols = Array<string>(19).fill('');
  cols[0] = iso;
  cols[4] = name;
  cols[15] = languages;
  cols[16] = geonameId;
  return cols.join('\t');
}

function altLine(geonameId: string, lang: string, name: string, historic = '', colloquial = ''): string {
  return ['1', geonameId, lang, name, '', '', colloquial, historic].join('\t');
}

const row = (iso: string, name: string, geonameId: string, languages: string[] = []): CountryInfoRow => ({
  iso,
  name,
  geonameId,
  languages,
});

describe('parseCountryInfo', () => {
  it('skips comment lines and keeps primary language subtags', () => {
    const text = ['# header', infoLine('AA', 'Aland', '11', 'es-ES,ca'), infoLine('BB', 'Bland', '22', 'de')].join('\n');
    expect(parseCountryInfo(text)).toEqual([
      { iso: 'AA', name: 'Aland', geonameId: '11', languages: ['es', 'ca'] },
      { iso: 'BB', name: 'Bland', geonameId: '22', languages: ['de'] },
    ]);
  });
});

describe('loadCountryAltNames', () => {
  it('keeps supported and own-language names and drops the rest', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'countries-'));
    const path = join(dir, 'alternateNamesV2.txt');
    const lines = [
      altLine('11', 'de', 'Deutschland'),
      altLine('11', 'ro', 'Germania'),
      altLine('11', 'fr', 'Allemagne'),
      altLine('11', '', 'Duitschland'),
      altLine('11', 'en', 'Old Realm', '1'),
      altLine('11', 'link', 'https://example.org/aland'),
      altLine('11', 'abbr', 'AAL'),
      altLine('11', 'ru', 'Германия'),
      altLine('11', 'en', 'Aal'),
      altLine('11', 'en', 'Aalish Region', '', '1'),
      altLine('99', 'en', 'Unrelated'),
    ];
    await writeFile(path, `${lines.join('\n')}\n`);
    const alts = await loadCountryAltNames(path, [row('AA', 'Aland', '11', ['de'])]);
    expect(alts.get('aa')?.sort()).toEqual(['Deutschland', 'Duitschland', 'Germania']);
  });
});

describe('mergeCountries', () => {
  const overrides: CountryDef[] = [
    { code: 'nl', name: 'Netherlands', aliases: ['Olanda'] },
    { code: 'us', name: 'United States', aliases: ['USA'] },
  ];

  it('lets the override name win and unions the aliases', () => {
    const info = [row('NL', 'The Netherlands', '1')];
    const alts = new Map([['nl', ['Holland']]]);
    const { countries } = mergeCountries(info, alts, overrides);
    const nl = countries.find((c) => c.code === 'nl');
    expect(nl?.name).toBe('Netherlands');
    expect(nl?.aliases?.sort()).toEqual(['Holland', 'Olanda', 'The Netherlands']);
  });

  it('keeps an override alias that is short', () => {
    const { countries } = mergeCountries([row('US', 'United States', '2')], new Map(), overrides);
    expect(countries.find((c) => c.code === 'us')?.aliases).toContain('USA');
  });

  it('drops a generated alternate name listed as excluded but keeps the country name and overrides', () => {
    const info = [row('NL', 'The Netherlands', '1')];
    const alts = new Map([['nl', ['Plainword', 'Holland']]]);
    const { countries } = mergeCountries(info, alts, overrides, new Set(['plainword']));
    expect(countries.find((c) => c.code === 'nl')?.aliases?.sort()).toEqual(['Holland', 'Olanda', 'The Netherlands']);
  });

  it('drops a generated surface owned by two countries and reports it', () => {
    const info = [row('CD', 'Alpha Republic', '3'), row('CG', 'Beta Republic', '4')];
    const alts = new Map([
      ['cd', ['Zeta']],
      ['cg', ['Zeta']],
    ]);
    const { countries, report } = mergeCountries(info, alts, []);
    expect(countries.flatMap((c) => c.aliases ?? [])).not.toContain('Zeta');
    expect(report.dropped).toEqual([{ surface: 'zeta', isos: ['cd', 'cg'] }]);
  });

  it('keeps a shared surface for the country whose override claims it', () => {
    const info = [row('CD', 'Alpha Republic', '3'), row('CG', 'Beta Republic', '4')];
    const alts = new Map([
      ['cd', ['Zeta']],
      ['cg', ['Zeta']],
    ]);
    const claim: CountryDef[] = [{ code: 'cg', name: 'Beta Republic', aliases: ['Zeta'] }];
    const { countries } = mergeCountries(info, alts, claim);
    expect(countries.find((c) => c.code === 'cg')?.aliases).toContain('Zeta');
    expect(countries.find((c) => c.code === 'cd')?.aliases ?? []).not.toContain('Zeta');
  });
});

describe('reportCollisions', () => {
  it('lists a country surface that equals an existing place surface', () => {
    const countries: CountryDef[] = [{ code: 'ne', name: 'Nigerlike' }];
    const existing = new Map([['nigerlike', ['Nigerlike State [ng]']]]);
    expect(reportCollisions(countries, existing)).toEqual(['nigerlike (NE) ~ Nigerlike State [ng]']);
  });
});
