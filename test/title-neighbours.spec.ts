import { openGazetteer } from '@term-extractor/gazetteer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setOccupationResolver } from '../src/inference/occupation.ts';
import type { OpenSearchClient } from '../src/matchers/types.ts';
import { resolveTitle } from '../src/profiles/title.ts';

/*
 * Neighbours through the title profile against the shipped gazetteer. Title location
 * expands only from a strong anchor (a tier cue), exactly like description text; a bare
 * place name in a title never expands unless liftFromSettlement is set.
 */

const gazetteer = await openGazetteer();
const emptyClient: OpenSearchClient = {
  queryModelId: async () => 'model-1',
  msearch: async (queries) => queries.map(() => ({ hits: { hits: [] } })),
};
const emptyLexical = { lookupAll: () => [] } as never;

const run = (title: string, country: string, neighbours?: { hops: number; liftFromSettlement?: boolean }) =>
  resolveTitle(title, {
    client: emptyClient,
    lexical: emptyLexical,
    gazetteer,
    locale: country,
    countryCode: country,
    ...(neighbours && { neighbours }),
  });

const neighbourKeys = (terms: { relation?: string; key: string }[] = []) =>
  terms
    .filter((t) => t.relation === 'neighbour')
    .map((t) => t.key)
    .sort();

const cases = [
  {
    country: 'ro',
    title: 'Sofer, jud. Alba',
    unit: 'location:depth1:alba',
    neighbours: ['arad', 'bihor', 'cluj', 'hunedoara', 'mures', 'sibiu', 'valcea'],
  },
  { country: 'hu', title: 'Eladó, Pest megye', unit: 'location:depth1:pest_megye' },
  { country: 'et', title: 'Müüja, Harju maakond', unit: 'location:depth1:harjumaa' },
  {
    country: 'ng',
    title: 'Driver, Lagos State',
    unit: 'location:depth1:lagos_state',
    neighbours: ['location:depth1:ogun_state'],
  },
  { country: 'lv', title: 'Pārdevējs, Riga county', unit: 'location:depth1:riga' },
  { country: 'lt', title: 'Pardavėjas, Vilnius apskritis', unit: 'location:depth1:vilnius_county' },
];

describe('title profile neighbours', () => {
  beforeEach(() =>
    setOccupationResolver(
      async () =>
        ({
          occupationContexts: [
            {
              selectedLeafTerm: null,
              selectedFamilyTerm: null,
              altLeafCanonicalTerms: [],
              altFamilyCanonicalTerms: [],
              capabilityTerms: [],
            },
          ],
        }) as never,
    ),
  );
  afterEach(() => setOccupationResolver(undefined));

  describe.each(cases)('$country', ({ country, title, unit, neighbours }) => {
    it('leaves the output untouched when neighbours are not requested', async () => {
      const result = await run(title, country);
      const location = result.byBucket.location ?? [];
      expect(location.some((t) => t.key === unit)).toBe(true);
      expect(location.some((t) => t.relation !== undefined || t.neighbourOf !== undefined)).toBe(false);
    });

    it('expands a cued title location into tagged same-depth neighbours', async () => {
      const result = await run(title, country, { hops: 1 });
      const location = result.byBucket.location ?? [];
      const keys = neighbourKeys(location);
      expect(location.find((t) => t.key === unit)?.relation).toBe('direct');
      expect(keys).not.toContain(unit);
      expect(keys.length).toBeGreaterThan(0);
      for (const term of location.filter((t) => t.relation === 'neighbour')) expect(term.neighbourOf).toBe(unit);
      if (neighbours)
        expect(keys).toEqual(neighbours.map((n) => (n.startsWith('location:') ? n : `location:depth1:${n}`)).sort());
    });

    it('returns nothing for hops 0', async () => {
      const result = await run(title, country, { hops: 0 });
      expect(neighbourKeys(result.byBucket.location)).toEqual([]);
    });
  });

  it('does not expand a bare place name in a title', async () => {
    const result = await run('Sofer Alba', 'ro', { hops: 1 });
    expect(neighbourKeys(result.byBucket.location)).toEqual([]);
  });

  it('keeps the cue word out of the occupation residual and still resolves the unit', async () => {
    const result = await run('jud. Alba', 'ro', { hops: 1 });
    expect(result.byBucket.location?.some((t) => t.key === 'location:depth1:alba' && t.relation === 'direct')).toBe(
      true,
    );
  });

  it.each([
    {
      country: 'ro',
      title: 'Sofer, municipiul Cluj-Napoca',
      anchor: 'location:depth2:cluj_napoca_cluj',
      near: 'location:depth2:floresti_cluj',
    },
    {
      country: 'hu',
      title: 'Eladó, Szeged város',
      anchor: 'location:depth2:szeged_csongrad_megye',
      near: 'location:depth2:algyo_csongrad_megye',
    },
    {
      country: 'et',
      title: 'Müüja, Saue linn',
      anchor: 'location:depth2:saue_harjumaa',
      near: 'location:depth2:tallinn_harjumaa',
    },
    {
      country: 'lv',
      title: 'Pārdevējs, Cēsis pilsēta',
      anchor: 'location:depth2:cesis_cesu_novads',
      near: 'location:depth2:valmiera_valmiera',
    },
    {
      country: 'lt',
      title: 'Pardavėjas, Utena miestas',
      anchor: 'location:depth2:utena_utena_county',
      near: 'location:depth2:anyksciai_utena_county',
    },
  ])(
    'expands a depth-2 cued title location into commune neighbours: $title',
    async ({ country, title, anchor, near }) => {
      const location = (await run(title, country, { hops: 1 })).byBucket.location ?? [];
      expect(location.find((t) => t.key === anchor)?.relation).toBe('direct');
      const found = location.find((t) => t.key === near);
      expect(found?.relation).toBe('neighbour');
      expect(found?.neighbourOf).toBe(anchor);
    },
  );

  it('rejects an invalid hops value', async () => {
    await expect(run('Sofer, jud. Alba', 'ro', { hops: -1 })).rejects.toThrow(/non-negative integer/);
  });
});
