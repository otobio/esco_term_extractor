import { describe, expect, it } from 'vitest';
import { GazetteerIndex, type GazetteerReader, type LocationEdge } from '../src/gazetteer-index.ts';
import { GAZETTEER_CONFIG, GazetteerResolver } from '../src/resolver.ts';
import { splitLocationClauses } from '../src/tokenizer.ts';
import type { DictionaryTerm, ResolveOptions, SupportedLanguage } from '../src/types.ts';

const HOME: SupportedLanguage = 'ro';
const FOREIGN: SupportedLanguage = 'et';

interface Spec {
  key: string;
  depth: number;
  name: string;
  code: SupportedLanguage;
  parent?: string;
}

const specs: Spec[] = [
  { key: 'home:country', depth: 0, name: 'Homeland', code: HOME },
  { key: 'home:region', depth: 1, name: 'Homeregion', code: HOME, parent: 'home:country' },
  { key: 'home:near', depth: 2, name: 'Tarnavuxe', code: HOME, parent: 'home:region' },
  { key: 'far:country', depth: 0, name: 'Farland', code: FOREIGN },
  { key: 'far:region', depth: 1, name: 'Farregion', code: FOREIGN, parent: 'far:country' },
  { key: 'far:fuzzy', depth: 2, name: 'Aarnavia', code: FOREIGN, parent: 'far:region' },
  { key: 'far:close', depth: 2, name: 'Tarnavxa', code: FOREIGN, parent: 'far:region' },
  { key: 'far:twin', depth: 2, name: 'Twinville', code: FOREIGN, parent: 'far:region' },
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

const resolverOver = (reader: GazetteerReader) =>
  new GazetteerResolver(reader, { ...GAZETTEER_CONFIG, stopNames: new Set(), subdivisions: [] });

const KEEP: ResolveOptions = { foreign: 'keep', trustBareForeignCountry: true };

const structuredKeys = (reader: GazetteerReader, input: string, home?: SupportedLanguage): string[] =>
  resolverOver(reader)
    .resolve([], input, home, KEEP)
    .filter((t) => t.ancestors !== undefined)
    .map((t) => t.canonicalKey);

describe('structured fuzzy with a home country', () => {
  it('does not resolve a typo to a foreign place', () => {
    expect(structuredKeys(index, 'Tarnavia', HOME)).toEqual([]);
  });

  it('prefers a farther home candidate over a closer foreign one', () => {
    expect(structuredKeys(index, 'Tarnavixa', HOME)).toEqual(['home:near']);
  });

  it('still fuzzy-matches across countries when no home country is given', () => {
    expect(structuredKeys(index, 'Tarnavia')[0]).toMatch(/^far:/);
  });
});

const withHomeOwned = (reader: GazetteerReader, owned: Record<string, string[]>): GazetteerReader =>
  Object.assign(Object.create(reader), {
    prunedIn: (country: string, surface: string) => owned[country]?.includes(surface) ?? false,
  });

describe('exact homonym of a pruned home village', () => {
  const guarded = withHomeOwned(index, { [HOME]: ['twinville'] });
  const textKeys = (reader: GazetteerReader, input: string, home?: SupportedLanguage): string[] =>
    resolverOver(reader)
      .resolve(splitLocationClauses(input, 'text'), undefined, home, KEEP)
      .filter((t) => t.ancestors !== undefined)
      .map((t) => t.canonicalKey);

  it('vetoes the foreign place from a structured field', () => {
    expect(structuredKeys(guarded, 'Twinville', HOME)).toEqual([]);
  });

  it('vetoes a trusted foreign container from free text', () => {
    const regionGuard = withHomeOwned(index, { [HOME]: ['farregion'] });
    expect(textKeys(index, 'Job in Farregion', HOME)).toContain('far:region');
    expect(textKeys(regionGuard, 'Job in Farregion', HOME)).toEqual([]);
  });

  it('keeps the foreign place when its own region is named in the text', () => {
    expect(textKeys(guarded, 'Twinville, Farregion', HOME)).toContain('far:twin');
  });

  it('keeps the foreign place when its country is named in the text', () => {
    expect(structuredKeys(guarded, 'Twinville, Farland', HOME)).toContain('far:twin');
  });

  it('keeps the foreign place when the surface is not owned by the home country', () => {
    expect(structuredKeys(withHomeOwned(index, { [HOME]: ['other'] }), 'Twinville', HOME)).toContain('far:twin');
  });

  it('keeps the foreign place when it belongs to a different home country', () => {
    expect(structuredKeys(withHomeOwned(index, { zz: ['twinville'] }), 'Twinville', HOME)).toContain('far:twin');
  });

  it('does nothing without a home country', () => {
    expect(structuredKeys(guarded, 'Twinville')).toContain('far:twin');
  });

  it('never vetoes a foreign country', () => {
    expect(structuredKeys(withHomeOwned(index, { [HOME]: ['farland'] }), 'Farland', HOME)).toContain('far:country');
  });
});
