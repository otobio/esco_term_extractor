import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DATA_DIR, GazetteerBin } from '../src/gazetteer-bin.ts';
import { TIER_CUES } from '../src/patterns.ts';
import { GAZETTEER_CONFIG, GazetteerResolver } from '../src/resolver.ts';
import { splitLocationClauses } from '../src/tokenizer.ts';
import type { SupportedLanguage } from '../src/types.ts';

/*
 * Data-level checks of the shipped gazetteer.gzb border graph. Expected neighbour
 * sets live in tests/fixtures/neighbours.json (verified against real geography);
 * adding a country is adding a fixture block, not a code path. Engine behavior is
 * covered with synthetic data in gazetteer-bin.spec.ts.
 */

interface NeighbourCase {
  place: string;
  neighbours: string[];
}
interface CountryFixture {
  cases: NeighbourCase[];
  twoHop: NeighbourCase[];
}

const fixture: Record<string, CountryFixture> = JSON.parse(
  readFileSync(new URL('./fixtures/neighbours.json', import.meta.url), 'utf8'),
);
const bin = await GazetteerBin.load(`${DATA_DIR}/gazetteer.gzb`);
const DEPTH = 1;
const keyOf = (slug: string) => `location:depth${DEPTH}:${slug}`;
const neighbourSlugs = (slug: string, hops: number) =>
  bin
    .neighbours(bin.indexOfKey(keyOf(slug))!, hops)
    .map((i) => bin.place(i).canonicalKey.split(':').pop()!)
    .sort();

describe.each(Object.entries(fixture))('neighbours: %s', (country, { cases, twoHop }) => {
  it('has at least 10 expected cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(10);
  });

  it.each(cases)('$place has exactly its real border neighbours', ({ place, neighbours }) => {
    expect(neighbourSlugs(place, 1)).toEqual(neighbours);
  });

  it.each(twoHop)('$place reaches its 2-hop ring', ({ place, neighbours }) => {
    expect(neighbourSlugs(place, 2)).toEqual(neighbours);
    expect(neighbourSlugs(place, 2)).toEqual(expect.arrayContaining(neighbourSlugs(place, 1)));
  });

  it('is symmetric, same-depth, same-country and never self-referencing', () => {
    const members: number[] = [];
    for (let i = 0; i < bin.size; i++) {
      if (bin.place(i).languageCode === country && bin.neighbours(i).length) members.push(i);
    }
    expect(members.length).toBeGreaterThanOrEqual(cases.length);
    for (const i of members) {
      const here = bin.place(i);
      for (const j of bin.neighbours(i)) {
        const there = bin.place(j);
        expect(j).not.toBe(i);
        expect(there.depth).toBe(here.depth);
        expect(there.languageCode).toBe(here.languageCode);
        expect(bin.neighbours(j)).toContain(i);
      }
    }
  });

  describe('resolver', () => {
    const base = { ...GAZETTEER_CONFIG, stopNames: new Set<string>(), subdivisions: [] };
    const off = new GazetteerResolver(bin, base);
    const on = new GazetteerResolver(bin, { ...base, neighbourHops: 1 });
    const mentionOf = (slug: string) => ({ text: bin.place(bin.indexOfKey(keyOf(slug))!).displayName, source: 'text' });
    const directly = (slug: string) =>
      off
        .resolve([mentionOf(slug)], undefined, country)
        .some((t) => t.canonicalKey === keyOf(slug) && t.ancestors !== undefined);

    it('returns neighbours of a directly matched unit only when opted in', () => {
      const direct = cases.filter(({ place }) => directly(place));
      expect(direct.length).toBeGreaterThanOrEqual(3);
      for (const { place, neighbours } of direct) {
        const expected = neighbours.map(keyOf);
        const got = (r: GazetteerResolver) => r.resolve([mentionOf(place)], undefined, country).map((t) => t.canonicalKey);
        expect(got(on)).toEqual(expect.arrayContaining(expected));
        expect(got(off).filter((k) => expected.includes(k))).toEqual([]);
      }
    });

    it('never adds neighbours for a unit that was only inferred from a settlement mention', () => {
      const inferredOnly = cases.filter(({ place }) => !directly(place));
      for (const { place, neighbours } of inferredOnly) {
        const keys = on.resolve([mentionOf(place)], undefined, country).map((t) => t.canonicalKey);
        expect(keys.filter((k) => neighbours.map(keyOf).includes(k))).toEqual([]);
      }
    });
  });
});

interface Depth2Fixture {
  cued: { text: string; anchor: string; neighbour: string }[];
  borders: [string, string][];
  apart: [string, string][];
  isolated: string[];
}

const depth2: Record<string, Depth2Fixture> = JSON.parse(
  readFileSync(new URL('./fixtures/neighbours-depth2.json', import.meta.url), 'utf8'),
);
const depth2Key = (slug: string) => `location:depth2:${slug}`;
const depth2Neighbours = (slug: string) => {
  const index = bin.indexOfKey(depth2Key(slug));
  if (index === undefined) throw new Error(`fixture key not in gazetteer: ${depth2Key(slug)}`);
  return bin.neighbours(index, 1).map((i) => bin.place(i).canonicalKey);
};

describe.each(Object.entries(depth2))('depth-2 neighbours: %s', (country, { cued, borders, apart, isolated }) => {
  it('has at least 10 border cases and 3 cued resolver cases', () => {
    expect(borders.length).toBeGreaterThanOrEqual(10);
    expect(cued.length).toBeGreaterThanOrEqual(3);
  });

  it.each(borders)('%s borders %s, symmetrically', (a, b) => {
    expect(depth2Neighbours(a)).toContain(depth2Key(b));
    expect(depth2Neighbours(b)).toContain(depth2Key(a));
  });

  it.each(apart)('%s does not border %s', (a, b) => {
    expect(depth2Neighbours(a)).not.toContain(depth2Key(b));
  });

  it.each(isolated)('%s has no depth-2 neighbours because every bordering commune is placeless', (slug) => {
    expect(depth2Neighbours(slug)).toEqual([]);
  });

  it('only links same-country depth-2 places and never to itself', () => {
    let linked = 0;
    for (let i = 0; i < bin.size; i++) {
      const here = bin.place(i);
      if (here.languageCode !== country || here.depth !== 2) continue;
      for (const j of bin.neighbours(i)) {
        linked++;
        expect(j).not.toBe(i);
        expect(bin.place(j).depth).toBe(2);
        expect(bin.place(j).languageCode).toBe(country);
      }
    }
    expect(linked).toBeGreaterThanOrEqual(borders.length * 2);
  });

  describe('resolver with a depth-2 tier cue', () => {
    const resolver = new GazetteerResolver(bin, { ...GAZETTEER_CONFIG, stopNames: new Set<string>(), subdivisions: [] });
    const resolve = (text: string, anchors: 'any' | 'strong') =>
      resolver.resolve(splitLocationClauses(text, 'text'), undefined, country, { neighbours: { hops: 1, anchors } });

    it.each(cued)('"$text" expands the cued commune into tagged neighbours', ({ text, anchor, neighbour }) => {
      const terms = resolve(text, 'strong');
      expect(terms.find((t) => t.canonicalKey === depth2Key(anchor))?.relation).toBe('direct');
      const found = terms.find((t) => t.canonicalKey === depth2Key(neighbour));
      expect(found?.relation).toBe('neighbour');
      expect(found?.neighbourOf).toBe(depth2Key(anchor));
    });

    it.each(cued)('the bare name of "$text" does not expand under strong anchors', ({ anchor }) => {
      const bare = bin.place(bin.indexOfKey(depth2Key(anchor))!).displayName;
      expect(resolve(bare, 'strong').filter((t) => t.relation === 'neighbour')).toEqual([]);
    });

    it.each(isolated)('a cued %s yields no neighbours', (slug) => {
      const name = bin.place(bin.indexOfKey(depth2Key(slug))!).displayName;
      const cue = [...TIER_CUES.get(country as SupportedLanguage)!].find(([, depth]) => depth === 2)![0];
      expect(resolve(`${cue} ${name}`, 'strong').filter((t) => t.relation === 'neighbour')).toEqual([]);
    });
  });
});
