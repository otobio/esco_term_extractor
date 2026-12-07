import { describe, expect, it } from 'vitest';
import { GazetteerIndex, type LocationEdge } from '../src/gazetteer-index.ts';
import { GAZETTEER_CONFIG, GazetteerResolver } from '../src/resolver.ts';
import { splitLocationClauses } from '../src/tokenizer.ts';
import type { DictionaryTerm, ResolveOptions, SupportedLanguage } from '../src/types.ts';

const HOME: SupportedLanguage = 'ro';
const FOREIGN_A: SupportedLanguage = 'hu';
const FOREIGN_B: SupportedLanguage = 'lv';
const FOREIGN_C: SupportedLanguage = 'lt';

interface Spec {
  key: string;
  depth: number;
  name: string;
  code: SupportedLanguage;
  parent?: string;
}

const specs: Spec[] = [
  { key: 'home:country', depth: 0, name: 'Homeland', code: HOME },
  { key: 'home:state', depth: 1, name: 'Homestate', code: HOME, parent: 'home:country' },
  { key: 'home:town', depth: 2, name: 'Hometown', code: HOME, parent: 'home:state' },
  { key: 'a:country', depth: 0, name: 'Alphaland', code: FOREIGN_A },
  { key: 'a:town', depth: 1, name: 'Alphatown', code: FOREIGN_A, parent: 'a:country' },
  { key: 'b:country', depth: 0, name: 'Betaland', code: FOREIGN_B },
  { key: 'b:town', depth: 1, name: 'Betatown', code: FOREIGN_B, parent: 'b:country' },
  { key: 'c:country', depth: 0, name: 'Commonia', code: FOREIGN_C },
  { key: 'c:town', depth: 1, name: 'Commontown', code: FOREIGN_C, parent: 'c:country' },
];

const toTerm = (s: Spec): DictionaryTerm => ({
  canonicalKey: s.key,
  bucket: 'location',
  termType: `depth${s.depth}`,
  displayName: s.name,
  value: s.name,
  languageCode: s.code,
  aliases: [],
});
const edges: LocationEdge[] = specs.filter((s) => s.parent).map((s) => ({ parentKey: s.parent!, childKey: s.key }));
const index = GazetteerIndex.fromTerms(specs.map(toTerm), edges, { majorCities: new Map(), exonyms: new Map() });
const resolver = new GazetteerResolver(index, { ...GAZETTEER_CONFIG, stopNames: new Set(), subdivisions: [] });

const countries = (text: string, options: ResolveOptions = {}, home: { code?: SupportedLanguage } = { code: HOME }) =>
  resolver
    .resolve(splitLocationClauses(text, 'text'), undefined, home.code, options)
    .filter((t) => t.ancestors !== undefined && t.termType === 'depth0')
    .map((t) => t.canonicalKey);

describe('foreign country trust ladder in free text', () => {
  it('accepts a country in location shape without the flag', () => {
    expect(countries('Hometown, Alphaland')).toEqual(['a:country']);
  });

  it('rejects a country inside a sentence without the flag', () => {
    expect(countries('We have clients in Hometown, Alphaland and more')).toEqual([]);
    expect(countries('clients in Alphaland with Betaland')).toEqual([]);
    expect(countries('Alphaland sandwiches')).toEqual([]);
  });

  it('rejects a country after a long preceding clause', () => {
    expect(countries('We have many clients in Hometown, Alphaland')).toEqual([]);
  });

  it('accepts a bare country when the caller trusts the source', () => {
    expect(countries('Alphaland', { trustBareForeignCountry: true })).toEqual(['a:country']);
    expect(countries('clients in Alphaland', { trustBareForeignCountry: true })).toEqual(['a:country']);
  });

  it('never gates the home country', () => {
    expect(countries('we hire in Homeland')).toEqual(['home:country']);
  });

  it('is inactive when no home country is given', () => {
    expect(countries('clients in Alphaland', {}, {})).toEqual(['a:country']);
  });

  it('keeps structured values always trusted', () => {
    const terms = resolver.resolve([], 'Alphaland', HOME).map((t) => t.canonicalKey);
    expect(terms).toContain('a:country');
  });
});

describe('common-word countries need evidence even when bare mentions are trusted', () => {
  const guarded = new GazetteerResolver(index, {
    ...GAZETTEER_CONFIG,
    stopNames: new Set(),
    subdivisions: [],
    tierCues: new Map([[HOME, new Map([['country', 0]])]]),
    commonWordCountries: new Set(['c:country']),
  });
  const trusted = { trustBareForeignCountry: true };
  const resolved = (text: string, options: ResolveOptions = trusted) =>
    guarded
      .resolve(splitLocationClauses(text, 'text'), undefined, HOME, options)
      .filter((t) => t.ancestors !== undefined && t.termType === 'depth0')
      .map((t) => t.canonicalKey);

  it('rejects a bare mention in prose', () => {
    expect(resolved('Commonia sandwiches')).toEqual([]);
    expect(resolved('Contact Commonia at hr')).toEqual([]);
  });

  it('still trusts other bare foreign countries', () => {
    expect(resolved('Alphaland sandwiches')).toEqual(['a:country']);
  });

  it('accepts location shape, a country cue and a structured field', () => {
    expect(resolved('Hometown, Commonia')).toEqual(['c:country']);
    expect(resolved('country Commonia')).toEqual(['c:country']);
    expect(guarded.resolve([], 'Commonia', HOME, trusted).some((t) => t.canonicalKey === 'c:country')).toBe(true);
  });
});
