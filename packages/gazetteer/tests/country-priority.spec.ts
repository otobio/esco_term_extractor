import { describe, expect, it } from 'vitest';
import { GazetteerIndex, type LocationEdge } from '../src/gazetteer-index.ts';
import { GAZETTEER_CONFIG, GazetteerResolver } from '../src/resolver.ts';
import type { DictionaryTerm, ResolveOptions, SupportedLanguage } from '../src/types.ts';

/*
 * Opaque tags only: HOME owns a major state and a minor village; FOREIGN_A and
 * FOREIGN_B own countries (non-leaf, so major) whose names collide with them.
 */
const HOME: SupportedLanguage = 'ro';
const FOREIGN_A: SupportedLanguage = 'hu';
const FOREIGN_B: SupportedLanguage = 'lv';
const OTHER: SupportedLanguage = 'et';

interface Spec {
  key: string;
  depth: number;
  name: string;
  code: SupportedLanguage;
  parent?: string;
  aliases?: string[];
}

const specs: Spec[] = [
  { key: 'home:country', depth: 0, name: 'Homeland', code: HOME },
  { key: 'home:state', depth: 1, name: 'Zorn State', code: HOME, parent: 'home:country', aliases: ['Zorn'] },
  { key: 'home:village', depth: 2, name: 'Mold', code: HOME, parent: 'home:state' },
  { key: 'a:country', depth: 0, name: 'Zorn', code: FOREIGN_A },
  { key: 'a:town', depth: 1, name: 'Frontown', code: FOREIGN_A, parent: 'a:country' },
  { key: 'b:country', depth: 0, name: 'Mold', code: FOREIGN_B },
  { key: 'b:town', depth: 1, name: 'Backtown', code: FOREIGN_B, parent: 'b:country' },
];

const toTerm = (s: Spec): DictionaryTerm => ({
  canonicalKey: s.key,
  bucket: 'location',
  termType: `depth${s.depth}`,
  displayName: s.name,
  value: s.name,
  languageCode: s.code,
  aliases: s.aliases ?? [],
});
const edges: LocationEdge[] = specs.filter((s) => s.parent).map((s) => ({ parentKey: s.parent!, childKey: s.key }));
const index = GazetteerIndex.fromTerms(specs.map(toTerm), edges, { majorCities: new Map(), exonyms: new Map() });
const resolver = new GazetteerResolver(index, { ...GAZETTEER_CONFIG, stopNames: new Set(), subdivisions: [] });

const direct = (structured: string, country?: SupportedLanguage, options?: ResolveOptions) =>
  resolver
    .resolve([], structured, country, options)
    .filter((t) => t.ancestors !== undefined)
    .map((t) => t.canonicalKey);

describe('home-first priority among same-name candidates', () => {
  it('prefers a major home place over the same-named foreign country', () => {
    expect(direct('Zorn', HOME)).toEqual(['home:state']);
    expect(direct('Zorn', HOME, { foreign: 'keep' })).toEqual(['home:state']);
  });

  it('picks the country when no home place carries the name', () => {
    expect(direct('Zorn', OTHER, { foreign: 'keep' })).toEqual(['a:country']);
  });

  it('picks the country when no home country is given', () => {
    expect(direct('Zorn')).toEqual(['a:country']);
  });

  it('prefers the country over a minor home place', () => {
    expect(direct('Mold', HOME)).toEqual(['b:country']);
  });
});

describe('foreign policy', () => {
  it('drops a foreign settlement by default but keeps a foreign country', () => {
    expect(direct('Frontown', HOME)).toEqual([]);
    expect(direct('Zorn', OTHER)).toEqual(['a:country']);
  });

  it('keeps a foreign settlement with foreign: keep', () => {
    expect(direct('Frontown', HOME, { foreign: 'keep' })).toEqual(['a:town']);
  });
});
