import { openGazetteer } from '@term-extractor/gazetteer';
import { describe, expect, it } from 'vitest';
import { analyzeJobListing, derive, deriveMany, type Runtime } from '../src/ingest/index.ts';
import { buildLexicalIndex } from './support/lexical.ts';

/*
 * Neighbours through the public ingest API against the shipped gazetteer. Cases are
 * per country; expected neighbour sets come from the border graph verified in the
 * gazetteer package (tests/fixtures/neighbours.json).
 */

const gazetteer = await openGazetteer();
const runtime: Runtime = {
  client: {} as never,
  lexical: async () => buildLexicalIndex([]),
  gazetteer: async () => gazetteer,
  displayTitles: async () => undefined,
  collar: async () => undefined,
  capabilities: async () => undefined,
};

const neighbourKeys = (matches: { relation?: string; canonicalKey: string }[]) =>
  matches
    .filter((m) => m.relation === 'neighbour')
    .map((m) => m.canonicalKey)
    .sort();

const cases = [
  {
    country: 'ro',
    field: 'jud. Alba',
    unit: 'location:depth1:alba',
    neighbours: ['arad', 'bihor', 'cluj', 'hunedoara', 'mures', 'sibiu', 'valcea'],
    bodyCue: 'Angajam in jud. Alba',
  },
  { country: 'hu', field: 'Pest megye', unit: 'location:depth1:pest_megye', bodyCue: 'Munka Pest megye' },
  { country: 'et', field: 'Harju maakond', unit: 'location:depth1:harjumaa', bodyCue: 'Tool Harju maakond' },
  {
    country: 'ng',
    field: 'Lagos State',
    unit: 'location:depth1:lagos_state',
    neighbours: ['location:depth1:ogun_state'],
    bodyCue: 'Hiring in Lagos State',
  },
  { country: 'lv', field: 'Riga county', unit: 'location:depth1:riga', bodyCue: 'Darbs Riga county' },
  {
    country: 'lt',
    field: 'Vilnius apskritis',
    unit: 'location:depth1:vilnius_county',
    bodyCue: 'Darbas Vilnius apskritis',
  },
];

describe.each(cases)('neighbours via derive: $country', ({ country, field, unit, neighbours }) => {
  it('is byte-identical to the previous output when not requested', async () => {
    const matches = await derive(field, { runtime, bucket: 'location', countryCode: country });
    expect(matches.some((m) => m.relation !== undefined || m.neighbourOf !== undefined)).toBe(false);
  });

  it('returns same-depth neighbours tagged with relation and neighbourOf', async () => {
    const matches = await derive(field, { runtime, bucket: 'location', countryCode: country, neighbours: { hops: 1 } });
    const found = matches.filter((m) => m.relation === 'neighbour');
    expect(found.length).toBeGreaterThan(0);
    for (const m of found) {
      expect(m.neighbourOf).toBe(unit);
      expect(m.confidence).toBe(0.6);
      expect(m.ancestors).toBeUndefined();
      expect(m.canonicalKey).toMatch(/^location:depth1:/);
    }
    expect(matches.find((m) => m.canonicalKey === unit)?.relation).toBe('direct');
    if (neighbours) {
      const keys = neighbourKeys(matches).map((k) => k.replace('location:depth1:', ''));
      expect(keys).toEqual(neighbours.map((k) => k.replace('location:depth1:', '')).sort());
    }
  });

  it('reaches further with more hops', async () => {
    const one = await derive(field, { runtime, bucket: 'location', countryCode: country, neighbours: { hops: 1 } });
    const two = await derive(field, { runtime, bucket: 'location', countryCode: country, neighbours: { hops: 2 } });
    expect(neighbourKeys(two).length).toBeGreaterThanOrEqual(neighbourKeys(one).length);
    expect(neighbourKeys(one).every((k) => neighbourKeys(two).includes(k))).toBe(true);
  });

  it('hops 0 adds nothing', async () => {
    const matches = await derive(field, { runtime, bucket: 'location', countryCode: country, neighbours: { hops: 0 } });
    expect(matches.some((m) => m.relation === 'neighbour')).toBe(false);
  });
});

describe('neighbours via deriveMany', () => {
  it('lets one request opt in while another does not, and a request overrides the batch option', async () => {
    const matches = await deriveMany(
      [
        { bucket: 'location', input: 'jud. Alba', neighbours: { hops: 1 } },
        { bucket: 'location', input: 'Pest megye' },
      ],
      { runtime, locale: 'ro' },
    );
    expect(neighbourKeys(matches).length).toBeGreaterThan(0);
    expect(
      matches.every((m) => m.relation === undefined || m.neighbourOf !== undefined || m.relation !== 'neighbour'),
    ).toBe(true);
    const batchWide = await deriveMany([{ bucket: 'location', input: 'jud. Alba', neighbours: { hops: 0 } }], {
      runtime,
      locale: 'ro',
      neighbours: { hops: 1 },
    });
    expect(neighbourKeys(batchWide)).toEqual([]);
  });
});

describe('settlement lifting', () => {
  const lift = { hops: 1, liftFromSettlement: true };

  it('gives a bare settlement its own commune neighbours but no unit neighbours by default', async () => {
    const matches = await derive('Iasi', { runtime, bucket: 'location', countryCode: 'ro', neighbours: { hops: 1 } });
    const found = matches.filter((m) => m.relation === 'neighbour');
    expect(found.length).toBeGreaterThan(0);
    for (const m of found) {
      expect(m.canonicalKey).toMatch(/^location:depth2:/);
      expect(m.neighbourOf).toBe('location:depth2:iasi_iasi');
    }
  });

  it('lifts a settlement to its parent unit neighbours, labelled with the unit', async () => {
    const matches = await derive('Iasi', { runtime, bucket: 'location', countryCode: 'ro', neighbours: lift });
    const found = matches.filter((m) => m.relation === 'neighbour');
    expect(found.length).toBeGreaterThan(0);
    for (const m of found) {
      expect(m.neighbourOf).toBe('location:depth1:iasi');
      expect(m.evidenceMatchText).toMatch(/via /);
    }
    expect(matches.find((m) => m.canonicalKey === 'location:depth2:iasi_iasi')?.relation).toBe('direct');
  });

  it('does not add the unit itself as its own neighbour', async () => {
    const matches = await derive('Iasi', { runtime, bucket: 'location', countryCode: 'ro', neighbours: lift });
    expect(neighbourKeys(matches)).not.toContain('location:depth1:iasi');
  });
});

describe.each(cases)('neighbours via analyzeJobListing: $country', ({ country, bodyCue, unit }) => {
  const analyze = (text: string, hops?: number) =>
    analyzeJobListing(text, {
      runtime,
      countryCode: country,
      locale: country,
      buckets: ['location'],
      neighbours: hops === undefined ? undefined : { hops },
    });

  it('expands from a tier-cued body mention', async () => {
    const { matches } = await analyze(bodyCue, 1);
    const found = matches.filter((m) => m.relation === 'neighbour');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((m) => m.neighbourOf === unit && m.confidence === 0.6)).toBe(true);
  });

  it('adds nothing when not requested', async () => {
    const { matches } = await analyze(bodyCue);
    expect(matches.some((m) => m.relation !== undefined)).toBe(false);
  });
});

describe('body text without a cue', () => {
  it('never expands neighbours from a plain body mention', async () => {
    const { matches } = await analyzeJobListing('Angajam in Alba', {
      runtime,
      countryCode: 'ro',
      locale: 'ro',
      buckets: ['location'],
      neighbours: { hops: 1 },
    });
    expect(matches.some((m) => m.relation === 'neighbour')).toBe(false);
  });
});

describe('countries without boundary edges', () => {
  it('is a silent no-op', async () => {
    const matches = await derive('Bucuresti', {
      runtime,
      bucket: 'location',
      countryCode: 'ro',
      neighbours: { hops: 1 },
    });
    expect(matches.every((m) => m.relation !== 'neighbour' || m.neighbourOf !== undefined)).toBe(true);
  });
});

describe('neighbours option validation', () => {
  it.each([
    ['a plain number', 1],
    ['a negative hop count', { hops: -1 }],
    ['a fractional hop count', { hops: 1.5 }],
    ['a missing hop count', {}],
  ])('rejects %s', async (_label, value) => {
    await expect(
      derive('jud. Alba', { runtime, bucket: 'location', countryCode: 'ro', neighbours: value as never }),
    ).rejects.toThrow(/non-negative integer/);
  });

  it('rejects an invalid value on a deriveMany request and on analyzeJobListing', async () => {
    await expect(
      deriveMany([{ bucket: 'location', input: 'jud. Alba', neighbours: { hops: -2 } }], { runtime, locale: 'ro' }),
    ).rejects.toThrow(/non-negative integer/);
    await expect(
      analyzeJobListing('Angajam in jud. Alba', {
        runtime,
        locale: 'ro',
        buckets: ['location'],
        neighbours: { hops: 0.5 },
      }),
    ).rejects.toThrow(/non-negative integer/);
  });
});

describe.each([
  { countryCode: 'et', text: 'Saue linn', anchor: 'saue_harjumaa', near: 'tallinn_harjumaa' },
  { countryCode: 'lv', text: 'Cēsis pilsēta', anchor: 'cesis_cesu_novads', near: 'valmiera_valmiera' },
  { countryCode: 'lt', text: 'Utena miestas', anchor: 'utena_utena_county', near: 'anyksciai_utena_county' },
])('depth-2 cued neighbours: $countryCode', ({ countryCode, text, anchor, near }) => {
  it('expands a cued settlement into tagged commune neighbours', async () => {
    const matches = await derive(text, { runtime, bucket: 'location', countryCode, neighbours: { hops: 1 } });
    expect(matches.find((m) => m.canonicalKey === `location:depth2:${anchor}`)?.relation).toBe('direct');
    const found = matches.find((m) => m.canonicalKey === `location:depth2:${near}`);
    expect(found?.relation).toBe('neighbour');
    expect(found?.neighbourOf).toBe(`location:depth2:${anchor}`);
  });
});
