import { describe, expect, it } from 'vitest';
import { GazetteerBin, pack } from '../src/gazetteer-bin.ts';
import type { LocationRecord, Surface } from '../src/location-store.ts';
import { GAZETTEER_CONFIG, type GazetteerConfig, GazetteerResolver } from '../src/resolver.ts';
import { COUNTRY_PREPOSITIONS, TIER_CUES } from '../src/patterns.ts';
import type { Clause, SupportedLanguage } from '../src/types.ts';

const surf = (...t: string[]): Surface[] => t.map((text) => ({ text, kind: 'native' as const }));
const rec = (p: Partial<LocationRecord> & { key: string; name: string }): LocationRecord => ({
  sourceId: p.key,
  parentKey: null,
  kind: 'settlement',
  depth: 2,
  countryCode: 'ro',
  population: null,
  isCapital: false,
  isAdminSeat: false,
  prominence: 0,
  dominant: false,
  surfaces: [],
  stopword: false,
  lat: null,
  lng: null,
  geonamesId: null,
  ...p,
});

// A small RO world: country → admin1 → settlements, incl. a dominant seat, an
// ambiguous same-name pair, and a stop-word container.
const RECORDS: LocationRecord[] = [
  rec({ key: 'location:depth0:romania', name: 'Romania', kind: 'country', depth: 0, surfaces: surf('romania') }),
  rec({
    key: 'location:depth1:cluj',
    name: 'Cluj',
    kind: 'admin1',
    depth: 1,
    parentKey: 'location:depth0:romania',
    surfaces: surf('cluj'),
  }),
  rec({
    key: 'location:depth1:alba',
    name: 'Alba',
    kind: 'admin1',
    depth: 1,
    parentKey: 'location:depth0:romania',
    surfaces: surf('alba'),
  }),
  rec({
    key: 'location:depth2:cluj_napoca',
    name: 'Cluj-Napoca',
    parentKey: 'location:depth1:cluj',
    population: 320000,
    isAdminSeat: true,
    dominant: true,
    prominence: 820000,
    surfaces: surf('cluj napoca', 'kolozsvar'),
  }),
  rec({
    key: 'location:depth2:dup_cluj',
    name: 'Dup',
    parentKey: 'location:depth1:cluj',
    population: 4000,
    surfaces: surf('dup'),
  }),
  rec({
    key: 'location:depth2:dup_alba',
    name: 'Dup',
    parentKey: 'location:depth1:alba',
    population: 3500,
    surfaces: surf('dup'),
  }),
  rec({
    key: 'location:depth1:delta',
    name: 'Delta',
    kind: 'admin1',
    depth: 1,
    parentKey: 'location:depth0:romania',
    stopword: true,
    surfaces: surf('delta'),
  }),
  // A second, unrelated country — bare (childless), same shape `location-store.ts`
  // synthesizes for a real country row. Used to prove structured cross-country
  // resolution (the `workplace:abroad` signal in src/ingest/index.ts relies on this).
  rec({
    key: 'location:depth0:zedland',
    name: 'Zedland',
    kind: 'country',
    depth: 0,
    countryCode: 'zz',
    dominant: true,
    surfaces: surf('zedland'),
  }),
];

const bin = GazetteerBin.fromBuffer(pack(RECORDS));
const idx = (k: string) => bin.indexOfKey(k)!;
const clause = (text: string): Clause => ({ text, source: 'text' });
function resolver(stopNames: string[] = []): GazetteerResolver {
  const cfg: GazetteerConfig = { ...GAZETTEER_CONFIG, stopNames: new Set(stopNames), subdivisions: [] };
  return new GazetteerResolver(bin, cfg);
}
const keys = (text: string, r: GazetteerResolver, locale = 'ro' as const) =>
  r.resolve([clause(text)], undefined, locale).map((t) => t.canonicalKey);

describe('GZB round-trips the dataset losslessly', () => {
  it('preserves every place attribute', () => {
    const i = idx('location:depth2:cluj_napoca');
    const p = bin.place(i);
    expect(p.canonicalKey).toBe('location:depth2:cluj_napoca');
    expect(p.displayName).toBe('Cluj-Napoca');
    expect(p.depth).toBe(2);
    expect(p.languageCode).toBe('ro');
    expect(bin.populationOf(i)).toBe(320000);
    expect(bin.dominant(i)).toBe(true);
    expect(bin.stopword(i)).toBe(false);
    expect(bin.isLeaf(i)).toBe(true); // depth 2 = deepest for ro
  });

  it('precomputes isMajor = container | capital | seat | dominant', () => {
    expect(bin.isMajor(idx('location:depth1:cluj'))).toBe(true); // container
    expect(bin.isMajor(idx('location:depth2:cluj_napoca'))).toBe(true); // dominant seat leaf
    expect(bin.isMajor(idx('location:depth2:dup_cluj'))).toBe(false); // non-dominant leaf
  });

  it('reconstructs the ancestor chain', () => {
    expect(bin.parentsOf(idx('location:depth2:cluj_napoca'))).toEqual([
      idx('location:depth1:cluj'),
      idx('location:depth0:romania'),
    ]);
    expect(bin.parentsOf(idx('location:depth0:romania'))).toEqual([]);
  });

  it('resolves surfaces via binary search, incl. 1:many and misses', () => {
    expect(bin.exact('cluj napoca')).toEqual([idx('location:depth2:cluj_napoca')]);
    expect(bin.exact('kolozsvar')).toEqual([idx('location:depth2:cluj_napoca')]); // exonym
    expect(new Set(bin.exact('dup'))).toEqual(
      new Set([idx('location:depth2:dup_cluj'), idx('location:depth2:dup_alba')]),
    );
    expect(bin.exact('nowhere')).toEqual([]);
    expect(bin.exact('')).toEqual([]);
  });

  it('supports lazy fuzzy for the structured path', () => {
    expect(bin.fuzzy('cluj napoca', 5)?.index).toBe(idx('location:depth2:cluj_napoca')); // exact, dist 0
    expect(bin.fuzzy('kolozsvat', 5)?.index).toBe(idx('location:depth2:cluj_napoca')); // 1-edit typo
    expect(bin.fuzzy('xy', 5)).toBeNull(); // below min length
  });
});

describe('GZB is a drop-in under the resolver', () => {
  it('resolves a dominant seat bare (the population tiebreak, realized in data)', () => {
    const k = keys('we are hiring in Cluj-Napoca', resolver());
    expect(k).toContain('location:depth2:cluj_napoca');
    expect(k).toContain('location:depth1:cluj'); // inferred parent
    expect(k).toContain('location:depth0:romania');
  });

  it('abstains on an ambiguous non-dominant name with no corroboration', () => {
    expect(keys('a job in Dup', resolver())).toEqual([]);
  });

  it('disambiguates the ambiguous name via its admin container in text', () => {
    const k = keys('a job in Dup, part of Alba', resolver());
    expect(k).toContain('location:depth2:dup_alba');
    expect(k).not.toContain('location:depth2:dup_cluj');
  });

  it('suppresses a stop-word place when its surfaces feed cfg.stopNames', () => {
    // Without wiring, the container resolves bare…
    expect(keys('the delta region', resolver())).toContain('location:depth1:delta');
    // …with the binary's stop surfaces wired into the resolver, it is suppressed.
    expect(bin.stopSurfaces()).toContain('delta');
    expect(keys('the delta region', resolver(bin.stopSurfaces()))).toEqual([]);
  });
});

describe('structured cross-country resolution (the abroad-signal mechanism)', () => {
  it('keeps a foreign country, tagged with its own languageCode, when a countryCode gate is passed', () => {
    const terms = resolver().resolve([], 'Zedland', 'ro');
    expect(terms.map((t) => t.canonicalKey)).toContain('location:depth0:zedland');
    expect(terms.every((t) => (t.languageCode as string) === 'zz')).toBe(true);
  });

  it('resolves the foreign country, tagged with its own languageCode, when unfiltered', () => {
    const terms = resolver().resolve([], 'Zedland', undefined);
    expect(terms.map((t) => t.canonicalKey)).toContain('location:depth0:zedland');
    expect(terms.every((t) => (t.languageCode as string) === 'zz')).toBe(true);
  });

  it('does not filter out a same-country structured match', () => {
    const filtered = resolver().resolve([], 'Cluj-Napoca', 'ro');
    expect(filtered.map((t) => t.canonicalKey)).toContain('location:depth2:cluj_napoca');
    const unfiltered = resolver().resolve([], 'Cluj-Napoca', undefined);
    expect(unfiltered.every((t) => t.languageCode === 'ro')).toBe(true);
  });

  it('resolves nothing (either way) for a value the gazetteer has never heard of', () => {
    expect(resolver().resolve([], 'Nowhereville', 'ro')).toEqual([]);
    expect(resolver().resolve([], 'Nowhereville', undefined)).toEqual([]);
  });
});

describe('GazetteerBin neighbours', () => {
  const unit = (name: string) =>
    rec({ key: `u:${name}`, name, kind: 'admin1', depth: 1, surfaces: surf(name.toLowerCase()) });
  const records = ['A', 'B', 'C', 'D', 'E'].map(unit);
  const bin = GazetteerBin.fromBuffer(
    pack(records, [
      ['u:A', 'u:B'],
      ['u:B', 'u:C'],
      ['u:C', 'u:D'],
      ['u:A', 'u:missing'],
    ]),
  );
  const keysOf = (indices: number[]) => indices.map((i) => bin.place(i).canonicalKey);
  const idx = (name: string) => bin.indexOfKey(`u:${name}`)!;

  it('returns direct border neighbours, symmetric', () => {
    expect(keysOf(bin.neighbours(idx('B')))).toEqual(['u:A', 'u:C']);
    expect(keysOf(bin.neighbours(idx('A')))).toEqual(['u:B']);
  });

  it('expands by BFS hops without revisiting or returning the origin', () => {
    expect(keysOf(bin.neighbours(idx('A'), 2))).toEqual(['u:B', 'u:C']);
    expect(keysOf(bin.neighbours(idx('A'), 9))).toEqual(['u:B', 'u:C', 'u:D']);
  });

  it('has no neighbours for a place without edges', () => {
    expect(bin.neighbours(idx('E'), 3)).toEqual([]);
  });
});

describe('resolver neighbour expansion', () => {
  const unit = (name: string, parentKey: string) =>
    rec({ key: `u:${name}`, name, kind: 'admin1', depth: 1, parentKey, surfaces: surf(name.toLowerCase()) });
  const town = rec({ key: 't:x', name: 'Xtown', parentKey: 'u:A', surfaces: surf('xtown') });
  const root = rec({ key: 'c:root', name: 'Rootland', kind: 'country', depth: 0, surfaces: surf('rootland') });
  const world = [root, unit('A', 'c:root'), unit('B', 'c:root'), unit('C', 'c:root'), town];
  const edges: [string, string][] = [
    ['u:A', 'u:B'],
    ['u:B', 'u:C'],
    ['u:A', 't:x'],
  ];
  const gz = GazetteerBin.fromBuffer(pack(world, edges));
  const run = (hops: number, text: string) =>
    new GazetteerResolver(gz, { ...GAZETTEER_CONFIG, stopNames: new Set(), subdivisions: [], neighbourHops: hops }).resolve(
      [clause(text)],
      undefined,
      'ro',
    );

  it('is off by default', () => {
    expect(run(0, 'a').map((t) => t.canonicalKey)).not.toContain('u:B');
  });

  it('adds same-depth neighbours as lower-scored inferred evidence', () => {
    const terms = run(1, 'a');
    const b = terms.find((t) => t.canonicalKey === 'u:B')!;
    expect(b.score).toBe(GAZETTEER_CONFIG.scores.neighbour);
    expect(b.ancestors).toBeUndefined();
    expect(terms.map((t) => t.canonicalKey)).not.toContain('u:C');
    expect(terms.map((t) => t.canonicalKey)).not.toContain('t:x');
  });

  it('reaches further with more hops', () => {
    expect(run(2, 'a').map((t) => t.canonicalKey)).toContain('u:C');
  });
});

describe('resolver tier cues', () => {
  const root = rec({ key: 'c:root', name: 'Rootland', kind: 'country', depth: 0, surfaces: surf('rootland') });
  const unit = rec({ key: 'u:foo', name: 'Foo', kind: 'admin1', depth: 1, parentKey: 'c:root', surfaces: surf('foo') });
  const town = rec({ key: 't:foo', name: 'Foo', population: 300000, dominant: true, prominence: 300000, parentKey: 'u:foo', surfaces: surf('foo') });
  const village = rec({ key: 't:bar', name: 'Bar', population: 300000, dominant: true, prominence: 300000, parentKey: 'u:foo', surfaces: surf('bar') });
  const gz = GazetteerBin.fromBuffer(pack([root, unit, town, village]));
  const cueMap = (lang: SupportedLanguage) => new Map<SupportedLanguage, ReadonlyMap<string, number>>([[lang, new Map([['zone', 1]])]]);
  const cues = cueMap('ro');
  const run = (text: string, tierCues = cues) =>
    new GazetteerResolver(gz, { ...GAZETTEER_CONFIG, stopNames: new Set(), subdivisions: [], tierCues }).resolve(
      [clause(text)],
      undefined,
      'ro',
    );
  const directKeys = (text: string, tierCues = cues) =>
    run(text, tierCues)
      .filter((t) => t.ancestors !== undefined)
      .map((t) => t.canonicalKey);

  it('prefers the cued tier when the cue precedes or follows the name', () => {
    expect(directKeys('zone foo')).toEqual(['u:foo']);
    expect(directKeys('foo zone')).toEqual(['u:foo']);
  });

  it('is inert without a cue map entry', () => {
    expect(directKeys('zone foo', new Map())).toEqual(['t:foo']);
  });

  it('does not apply when no candidate exists at the cued depth', () => {
    expect(directKeys('zone bar')).toEqual(['t:bar']);
  });

  it('does not apply when the cue is not adjacent', () => {
    expect(directKeys('zone and foo')).toEqual(['t:foo']);
  });

  it('is bound to its own country', () => {
    expect(directKeys('zone foo', cueMap('hu'))).toEqual(['t:foo']);
  });
});

describe('resolver per-call neighbour options', () => {
  const unit = (name: string, parentKey: string) =>
    rec({ key: `u:${name}`, name, kind: 'admin1', depth: 1, parentKey, surfaces: surf(name.toLowerCase()) });
  const root = rec({ key: 'c:root', name: 'Rootland', kind: 'country', depth: 0, surfaces: surf('rootland') });
  const town = rec({
    key: 't:x',
    name: 'Xtown',
    parentKey: 'u:A',
    population: 300000,
    dominant: true,
    prominence: 300000,
    surfaces: surf('xtown'),
  });
  const world = [root, unit('A', 'c:root'), unit('B', 'c:root'), unit('C', 'c:root'), town];
  const edges: [string, string][] = [
    ['u:A', 'u:B'],
    ['u:B', 'u:C'],
  ];
  const gz = GazetteerBin.fromBuffer(pack(world, edges));
  const resolver = new GazetteerResolver(gz, { ...GAZETTEER_CONFIG, stopNames: new Set(), subdivisions: [] });
  const run = (text: string, neighbours?: Parameters<GazetteerResolver['resolve']>[3]) =>
    resolver.resolve([clause(text)], undefined, 'ro', neighbours);

  it('per-call hops need no resolver config and tag relations', () => {
    const terms = run('a', { neighbours: { hops: 1 } });
    const b = terms.find((t) => t.canonicalKey === 'u:B')!;
    expect(b.relation).toBe('neighbour');
    expect(b.neighbourOf).toBe('u:A');
    expect(terms.find((t) => t.canonicalKey === 'u:A')!.relation).toBe('direct');
    expect(terms.find((t) => t.canonicalKey === 'c:root')!.relation).toBe('ancestor');
  });

  it('leaves output untagged when not requested', () => {
    expect(run('a').some((t) => t.relation !== undefined)).toBe(false);
  });

  it('gives a settlement nothing unless lifting is requested', () => {
    expect(run('xtown', { neighbours: { hops: 1 } }).some((t) => t.relation === 'neighbour')).toBe(false);
  });

  it('lifts a settlement to its parent unit neighbours', () => {
    const terms = run('xtown', { neighbours: { hops: 1, liftFromSettlement: true } });
    const b = terms.find((t) => t.canonicalKey === 'u:B')!;
    expect(b.neighbourOf).toBe('u:A');
    expect(b.evidence[0].clause).toContain('via Xtown');
    expect(terms.some((t) => t.canonicalKey === 'u:A' && t.relation === 'neighbour')).toBe(false);
  });

  it('strong anchors skip a plain text mention but keep a structured one', () => {
    const strong = { neighbours: { hops: 1, anchors: 'strong' as const } };
    expect(run('a', strong).some((t) => t.relation === 'neighbour')).toBe(false);
    const structured = resolver.resolve([], 'a', 'ro', strong);
    expect(structured.some((t) => t.relation === 'neighbour')).toBe(true);
  });

  it('orders neighbours deterministically by key', () => {
    const keys = run('b', { neighbours: { hops: 1 } }).filter((t) => t.relation === 'neighbour').map((t) => t.canonicalKey);
    expect(keys).toEqual([...keys].sort());
  });
});

describe('resolver neighbour option validation', () => {
  const gz = GazetteerBin.fromBuffer(pack([rec({ key: 'c:root', name: 'Rootland', kind: 'country', depth: 0, surfaces: surf('rootland') })]));
  const resolver = new GazetteerResolver(gz, { ...GAZETTEER_CONFIG, stopNames: new Set(), subdivisions: [] });

  it.each([-1, 1.5, Number.NaN, undefined])('rejects hops %s', (hops) => {
    expect(() => resolver.resolve([clause('rootland')], undefined, 'ro', { neighbours: { hops: hops as number } })).toThrow(
      RangeError,
    );
  });

  it('accepts 0 as off', () => {
    expect(() => resolver.resolve([clause('rootland')], undefined, 'ro', { neighbours: { hops: 0 } })).not.toThrow();
  });
});

describe('resolver: a tier-cue word beside a matched place is the cue, not a place', () => {
  const cueWords = [...new Set([...TIER_CUES.values()].flatMap((cues) => [...cues.keys()]))];
  const root = rec({ key: 'c:root', name: 'Rootland', kind: 'country', depth: 0, surfaces: surf('rootland') });
  const unit = rec({ key: 'u:x', name: 'Unit', kind: 'admin1', depth: 1, parentKey: 'c:root', surfaces: surf('unit') });
  const town = rec({ key: 't:foo', name: 'Foo', population: 300000, dominant: true, prominence: 300000, parentKey: 'u:x', surfaces: surf('foo') });
  const namesakes = cueWords.map((w) => rec({ key: `t:${w}`, name: w, population: 300000, dominant: true, prominence: 300000, parentKey: 'u:x', surfaces: surf(w) }));
  const gz = GazetteerBin.fromBuffer(pack([root, unit, town, ...namesakes]));
  const direct = (text: string) =>
    new GazetteerResolver(gz, { ...GAZETTEER_CONFIG, stopNames: new Set(), subdivisions: [] })
      .resolve([clause(text)], undefined, 'ro')
      .filter((t) => t.ancestors !== undefined)
      .map((t) => t.canonicalKey);

  it.each(cueWords)('"%s" beside a matched place is not resolved as a place', (w) => {
    expect(direct(`${w} foo`)).not.toContain(`t:${w}`);
    expect(direct(`foo ${w}`)).not.toContain(`t:${w}`);
  });

  it.each(cueWords)('"%s" alone resolves as the place it names', (w) => {
    expect(direct(w)).toContain(`t:${w}`);
  });

  it.each(cueWords)('"%s" beside an unknown word still resolves as a place', (w) => {
    expect(direct(`${w} zzzunknown`)).toContain(`t:${w}`);
  });
});

describe('resolver: country versus same-named place', () => {
  const zed = rec({ key: 'c:zed', name: 'Zedland', kind: 'country', depth: 0, countryCode: 'zz', dominant: true, surfaces: surf('zedland') });
  const home = rec({ key: 'c:home', name: 'Homeland', kind: 'country', depth: 0, countryCode: 'hh', surfaces: surf('homeland') });
  const unit = rec({ key: 'u:h', name: 'Unit', kind: 'admin1', depth: 1, countryCode: 'hh', parentKey: 'c:home', surfaces: surf('unit') });
  const village = rec({ key: 't:zedland', name: 'Zedland', countryCode: 'hh', population: 5000, dominant: true, prominence: 5000, parentKey: 'u:h', surfaces: surf('zedland') });
  const lone = rec({ key: 't:lone', name: 'Lone', countryCode: 'hh', population: 5000, dominant: true, prominence: 5000, parentKey: 'u:h', surfaces: surf('lone') });
  const gz = GazetteerBin.fromBuffer(pack([zed, home, unit, village, lone]));
  const direct = (text: string, country?: string) =>
    new GazetteerResolver(gz, { ...GAZETTEER_CONFIG, stopNames: new Set(), subdivisions: [] })
      .resolve([clause(text)], undefined, country as never)
      .filter((t) => t.ancestors !== undefined || t.canonicalKey.startsWith('c:'))
      .map((t) => t.canonicalKey);

  it('resolves to the country when no country is given (country outranks a same-named place)', () => {
    expect(direct('zedland')).toEqual(['c:zed']);
  });

  it('resolves to the home-country place when a country is given', () => {
    expect(direct('zedland', 'hh')).toContain('t:zedland');
    expect(direct('zedland', 'hh')).not.toContain('c:zed');
  });

  it('leaves a place that matches no country untouched', () => {
    expect(direct('lone')).toContain('t:lone');
    expect(direct('lone')).not.toContain('c:zed');
  });
});

describe('resolver: a foreign country after a locale preposition is trusted', () => {
  const home = rec({ key: 'c:home', name: 'Homeland', kind: 'country', depth: 0, countryCode: 'ro', dominant: true, surfaces: surf('homeland') });
  const far = rec({ key: 'c:far', name: 'Farland', kind: 'country', depth: 0, countryCode: 'hu', dominant: true, surfaces: surf('farland') });
  const gz = GazetteerBin.fromBuffer(pack([home, far]));
  const rule = { phrases: new Map([[2, new Set(['based in'])]]), negators: new Set(['not']) };
  const run = (text: string, over: Partial<GazetteerConfig> = {}, country: string = 'ro') =>
    new GazetteerResolver(gz, {
      ...GAZETTEER_CONFIG,
      stopNames: new Set(),
      subdivisions: [],
      countryPrepositions: new Map([['ro', rule]]),
      ...over,
    })
      .resolve([clause(text)], undefined, country as never)
      .map((t) => t.canonicalKey);

  it('resolves the country after the preposition', () => {
    expect(run('position based in farland')).toContain('c:far');
  });

  it('abstains on the same bare mention without the preposition', () => {
    expect(run('farland')).not.toContain('c:far');
    expect(run('farland is far')).not.toContain('c:far');
    expect(run('we have clients in farland')).not.toContain('c:far');
  });

  it('abstains when the preposition is negated', () => {
    expect(run('not based in farland')).not.toContain('c:far');
  });

  it('abstains when the country name is also a common word', () => {
    expect(run('based in farland', { commonWordCountries: new Set(['c:far']) })).not.toContain('c:far');
  });

  it('a negated short phrase does not block a longer matching phrase', () => {
    const phrases = new Map([[1, new Set(['in'])], [2, new Set(['based in'])]]);
    const withRule = (negators: string[]) => ({ countryPrepositions: new Map([['ro', { phrases, negators: new Set(negators) }]]) as never });
    expect(run('based in farland', withRule(['based']))).toContain('c:far');
    expect(run('not based in farland', withRule(['not', 'based']))).not.toContain('c:far');
  });

  it('abstains when the locale has no preposition rule', () => {
    expect(run('based in farland', { countryPrepositions: new Map() })).not.toContain('c:far');
  });

  it('does not apply to another locale\'s rule', () => {
    expect(run('based in farland', {}, 'lv')).not.toContain('c:far');
  });
});

describe('shipped COUNTRY_PREPOSITIONS', () => {
  it('is loaded from the locale patterns', () => {
    expect(COUNTRY_PREPOSITIONS.size).toBeGreaterThan(0);
  });

  it('never trusts a bare single-word preposition (clients in X is not a job location)', () => {
    for (const [, rule] of COUNTRY_PREPOSITIONS) {
      expect(rule.phrases.size).toBeGreaterThan(0);
      expect(rule.phrases.has(1)).toBe(false);
    }
  });
});

describe('GazetteerBin home-owned names', () => {
  const packed = GazetteerBin.fromBuffer(pack(RECORDS, [], { ro: ['madaras'], zz: ['other'] }));

  it('reports a name only for the country that owns it', () => {
    expect(packed.prunedIn('ro', 'madaras')).toBe(true);
    expect(packed.prunedIn('zz', 'madaras')).toBe(false);
    expect(packed.prunedIn('ro', 'other')).toBe(false);
  });

  it('reports nothing for an unknown country or an unlisted name', () => {
    expect(packed.prunedIn('xx', 'madaras')).toBe(false);
    expect(packed.prunedIn('ro', 'kaunas')).toBe(false);
  });

  it('is empty when the dataset ships no home-owned names', () => {
    expect(bin.prunedIn('ro', 'madaras')).toBe(false);
  });
});

describe('GazetteerBin fuzzy with a country', () => {
  const world = GazetteerBin.fromBuffer(
    pack([
      rec({ key: 'location:depth0:homeland', name: 'Homeland', kind: 'country', depth: 0, surfaces: surf('homeland') }),
      rec({ key: 'location:depth1:tarnavuxe', name: 'Tarnavuxe', depth: 1, parentKey: 'location:depth0:homeland', surfaces: surf('tarnavuxe') }),
      rec({ key: 'location:depth0:farland', name: 'Farland', kind: 'country', depth: 0, countryCode: 'zz', surfaces: surf('farland') }),
      rec({ key: 'location:depth1:tarnavxa', name: 'Tarnavxa', depth: 1, countryCode: 'zz', parentKey: 'location:depth0:farland', surfaces: surf('tarnavxa') }),
    ]),
  );

  it('ranks only the given country, so a farther home name beats a closer foreign one', () => {
    expect(world.place(world.fuzzy('tarnavixa', 5)!.index).canonicalKey).toBe('location:depth1:tarnavxa');
    expect(world.place(world.fuzzy('tarnavixa', 5, 'ro')!.index).canonicalKey).toBe('location:depth1:tarnavuxe');
  });

  it('finds nothing when the given country has no close name', () => {
    expect(world.fuzzy('tarnavixa', 5, 'xx')).toBeNull();
  });
});
