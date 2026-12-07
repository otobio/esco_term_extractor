import { describe, expect, it } from 'vitest';
import { GazetteerIndex, type LocationEdge } from '../src/gazetteer-index.ts';
import { GAZETTEER_CONFIG, GazetteerResolver } from '../src/resolver.ts';
import type { DictionaryTerm, SupportedLanguage } from '../src/types.ts';

const HOME: SupportedLanguage = 'ro';
const FOREIGN: SupportedLanguage = 'hu';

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
  { key: 'home:town', depth: 2, name: 'Hometown', code: HOME, parent: 'home:state' },
  { key: 'f:country', depth: 0, name: 'Zorn', code: FOREIGN },
  { key: 'f:town', depth: 1, name: 'Frontown', code: FOREIGN, parent: 'f:country' },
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
const resolver = new GazetteerResolver(index, {
  ...GAZETTEER_CONFIG,
  stopNames: new Set(),
  subdivisions: [],
  tierCues: new Map([
    [HOME, new Map([['state', 1], ['country', 0], ['tara', 0]])],
    [FOREIGN, new Map([['orszag', 0], ['country', 0]])],
  ]),
});

const direct = (text: string, { country = HOME as SupportedLanguage | undefined, home = true } = {}) =>
  resolver
    .resolve([{ text, source: 'text' }], undefined, home ? country : undefined)
    .filter((t) => t.ancestors !== undefined)
    .map((t) => t.canonicalKey);

describe('country cue', () => {
  it.each(['Zorn country', 'country Zorn', 'Zorn tara'])('"%s" selects the country', (text) => {
    expect(direct(text)).toEqual(['f:country']);
  });

  it('ignores country cue words of other locales when the home country is known', () => {
    expect(direct('Zorn orszag')).toEqual(['home:state']);
  });

  it('accepts every locale country cue when no home country is given', () => {
    expect(direct('Zorn orszag', { home: false })).toEqual(['f:country']);
  });

  it('keeps a tier cue selecting the home unit', () => {
    expect(direct('Zorn state')).toEqual(['home:state']);
  });

  it('applies neither cue when a tier cue and a country cue both apply', () => {
    expect(direct('country Zorn state')).toEqual(['home:state']);
  });

  it('falls back to home-first priority without a cue', () => {
    expect(direct('Zorn')).toEqual(['home:state']);
  });
});
