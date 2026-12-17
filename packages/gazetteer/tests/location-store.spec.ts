import { describe, expect, it } from 'vitest';
import { enrich, inputFilePaths, keyStabilityIssues, lostDominance, previousKeyMap, type RawRow } from '../src/location-store.ts';

/*
 * STANDARDIZED gazetteer tests (see gazetteer.spec.ts).
 *
 * enrich() is pure (RawRow[] -> LocationRecord[] + report), so these tests build
 * synthetic rows directly — no real GeoNames dump, no MySQL, no real place names.
 * Country tag is an OPAQUE string; enrich() never inspects it beyond grouping.
 */

const CC = 'zz';

const country = (id: string): RawRow => ({
  id,
  name: 'Country',
  type: 'country',
  country_code: CC,
  parent_id: '',
  population: '',
  is_capital: '0',
  is_seat: '0',
  is_lower_seat: '0',
  alternate_names: '',
});

const settlement = (over: Partial<RawRow> & { id: string; name: string; parent_id: string }): RawRow => ({
  type: 'settlement',
  country_code: CC,
  population: '',
  is_capital: '0',
  is_seat: '0',
  is_lower_seat: '0',
  alternate_names: '',
  ...over,
});

function keysOf(records: ReturnType<typeof enrich>['records']): Set<string> {
  return new Set(records.map((r) => r.name));
}

describe('enrich() population-floor pruning: lower-tier seats with unknown population', () => {
  it('rescues a lower-tier admin seat whose population is 0 (a data gap, not a verified-empty place)', () => {
    const raw = [
      country('C'),
      settlement({ id: 'S1', name: 'Lowtown', parent_id: 'C', population: '0', is_lower_seat: '1' }),
    ];
    const { records, report } = enrich(raw);
    expect(keysOf(records)).toContain('Lowtown');
    expect(report.rescuedUnknownPopulationSeats).toBe(1);
    expect(report.prunedSettlements).toBe(0);
  });

  it('rescues a lower-tier admin seat whose population is missing entirely (not just literal 0)', () => {
    const raw = [
      country('C'),
      settlement({ id: 'S1', name: 'Nodata', parent_id: 'C', population: '', is_lower_seat: '1' }),
    ];
    const { records, report } = enrich(raw);
    expect(keysOf(records)).toContain('Nodata');
    expect(report.rescuedUnknownPopulationSeats).toBe(1);
  });

  it('still prunes a lower-tier admin seat with a real, known-low population (no regression)', () => {
    const raw = [
      country('C'),
      settlement({ id: 'S1', name: 'Smallseat', parent_id: 'C', population: '500', is_lower_seat: '1' }),
    ];
    const { records, report } = enrich(raw);
    expect(keysOf(records)).not.toContain('Smallseat');
    expect(report.prunedSettlements).toBe(1);
    expect(report.rescuedUnknownPopulationSeats).toBe(0);
  });

  it('still prunes an ordinary non-seat settlement with population 0 (rescue is seat-scoped, not a blanket exemption)', () => {
    const raw = [country('C'), settlement({ id: 'S1', name: 'Emptydata', parent_id: 'C', population: '0' })];
    const { records, report } = enrich(raw);
    expect(keysOf(records)).not.toContain('Emptydata');
    expect(report.prunedSettlements).toBe(1);
    expect(report.rescuedUnknownPopulationSeats).toBe(0);
  });

  it('still keeps a first-order (ADM1) seat with population 0 — pre-existing unconditional exemption, unchanged', () => {
    const raw = [
      country('C'),
      settlement({ id: 'S1', name: 'Countyseat', parent_id: 'C', population: '0', is_seat: '1' }),
    ];
    const { records, report } = enrich(raw);
    expect(keysOf(records)).toContain('Countyseat');
    // Counted as an ordinary first-order-seat keep, not the new lower-tier rescue path.
    expect(report.rescuedUnknownPopulationSeats).toBe(0);
  });

  it('never marks a rescued lower-tier seat as isAdminSeat (resolver bare-mention trust stays scoped to first-order seats)', () => {
    const raw = [
      country('C'),
      settlement({ id: 'S1', name: 'Lowtown', parent_id: 'C', population: '0', is_lower_seat: '1' }),
      settlement({ id: 'S2', name: 'Countyseat', parent_id: 'C', population: '0', is_seat: '1' }),
    ];
    const { records } = enrich(raw);
    const lowtown = records.find((r) => r.name === 'Lowtown');
    const countyseat = records.find((r) => r.name === 'Countyseat');
    expect(lowtown?.isAdminSeat).toBe(false);
    expect(countyseat?.isAdminSeat).toBe(true);
  });

  it('keeps a plain settlement whose known population meets the floor, regardless of seat tier', () => {
    const raw = [country('C'), settlement({ id: 'S1', name: 'Bigtown', parent_id: 'C', population: '5000' })];
    const { records, report } = enrich(raw);
    expect(keysOf(records)).toContain('Bigtown');
    expect(report.rescuedUnknownPopulationSeats).toBe(0);
  });
});

describe('HU alias surfaces keep the current tree while adding the new public labels', () => {
  it('adds Magyarország to the synthetic Hungary country row without changing the tree shape', () => {
    const raw = [
      {
        id: 'C_hu',
        name: 'Hungary',
        type: 'country',
        country_code: 'hu',
        parent_id: '',
        population: '',
        is_capital: '0',
        is_seat: '0',
        is_lower_seat: '0',
        alternate_names: JSON.stringify(['Magyarország']),
      },
    ];
    const { records } = enrich(raw);
    const country = records.find((r) => r.name === 'Hungary');
    expect(country?.parentKey).toBeNull();
    expect(country?.surfaces.map((s) => s.text)).toContain('magyarorszag');
  });

  it('keeps the Csongrád tree but adds the newer Csongrád-Csanád surface', () => {
    const raw = [
      country('C'),
      settlement({
        id: 'S1',
        name: 'Csongrád megye',
        parent_id: 'C',
        population: '423751',
        type: 'admin1',
        alternate_names: 'Csongrád-Csanád megye',
      }),
    ];
    const { records } = enrich(raw, { minPopulationByCountry: { [CC]: 0 } });
    const county = records.find((r) => r.name === 'Csongrád megye');
    expect(county?.key).toBeDefined();
    expect(county?.surfaces.map((s) => s.text)).toEqual(
      expect.arrayContaining(['csongrad megye', 'csongrad csanad megye', 'csongrad megye county']),
    );
  });
});

describe('inputFilePaths', () => {
  it('includes countryInfo.txt among the hashed build inputs', () => {
    const names = inputFilePaths('/data', undefined).map((path) => path.split('/').pop());
    expect(names).toContain('countryInfo.txt');
  });
});

describe('enrich() per-country population floors', () => {
  it('applies the country floor over the global floor and still prunes unknown-population villages', () => {
    const rows = (cc: string) => [
      { ...country(`C_${cc}`), country_code: cc },
      settlement({ id: `${cc}1`, name: 'Smallville', parent_id: `C_${cc}`, country_code: cc, population: '300' }),
      settlement({ id: `${cc}2`, name: 'Hamlet', parent_id: `C_${cc}`, country_code: cc, population: '0' }),
    ];
    const { records } = enrich([...rows('aa'), ...rows('bb')], {
      minPopulationByCountry: { aa: 1 },
    });
    const kept = (cc: string) => records.filter((r) => r.countryCode === cc).map((r) => r.name);
    expect(kept('aa')).toContain('Smallville');
    expect(kept('aa')).not.toContain('Hamlet');
    expect(kept('bb')).not.toContain('Smallville');
  });
});

describe('enrich() same-name duplicates are merged only within one ADM2', () => {
  const admin1 = (): RawRow => ({
    id: 'A1',
    name: 'Region',
    type: 'admin1',
    country_code: CC,
    parent_id: 'C',
    population: '',
    is_capital: '0',
    is_seat: '0',
    is_lower_seat: '0',
    alternate_names: '',
  });
  const twin = (id: string, population: string, admin2: string): RawRow =>
    settlement({ id, name: 'Twinton', parent_id: 'A1', population, admin2_code: admin2 });
  const dominantIds = (raw: RawRow[]) => {
    const { records, report } = enrich(raw, { minPopulationByCountry: { [CC]: 1 } });
    return { dominant: records.filter((r) => r.name === 'Twinton' && r.dominant).map((r) => r.sourceId), report };
  };

  it('treats two rows in the same ADM2 as one place, so the larger is dominant', () => {
    const { dominant, report } = dominantIds([country('C'), admin1(), twin('T1', '2865', 'M1'), twin('T2', '3996', 'M1')]);
    expect(dominant).toEqual(['T2']);
    expect(report.mergedDuplicates).toBe(1);
    expect(report.sameParentDistinct).toEqual([]);
  });

  it('keeps same-name rows in different ADM2s distinct and abstains when neither is 3x larger', () => {
    const { dominant, report } = dominantIds([country('C'), admin1(), twin('T1', '2865', 'M1'), twin('T2', '3996', 'M2')]);
    expect(dominant).toEqual([]);
    expect(report.mergedDuplicates).toBe(0);
    expect(report.sameParentDistinct).toHaveLength(1);
  });

  it('never merges rows whose ADM2 is unknown', () => {
    const { dominant, report } = dominantIds([country('C'), admin1(), twin('T1', '2865', ''), twin('T2', '3996', '')]);
    expect(dominant).toEqual([]);
    expect(report.mergedDuplicates).toBe(0);
  });

  it('still lets a clearly larger place win across different ADM2s', () => {
    const { dominant } = dominantIds([country('C'), admin1(), twin('T1', '300', 'M1'), twin('T2', '9000', 'M2')]);
    expect(dominant).toEqual(['T2']);
  });
});

describe('enrich() alias ownership: the exact-name owner wins', () => {
  const floor = { minPopulationByCountry: { [CC]: 1, yy: 1 } };
  const sur = (records: ReturnType<typeof enrich>['records'], name: string) =>
    records.find((r) => r.name === name)?.surfaces.map((s) => s.text) ?? [];
  const place = (id: string, name: string, population: string, alts: string[], cc = CC): RawRow =>
    settlement({ id, name, parent_id: 'C', population, country_code: cc, alternate_names: JSON.stringify(alts) });

  it('drops an alternate name equal to another place primary name in the same country', () => {
    const { records, report } = enrich([country('C'), place('S1', 'Bigtown', '12000', []), place('S2', 'Smallville', '450', ['Bigtown', 'Smallie'])], floor);
    expect(sur(records, 'Smallville')).not.toContain('bigtown');
    expect(sur(records, 'Smallville')).toContain('smallie');
    expect(sur(records, 'Bigtown')).toContain('bigtown');
    expect(report.aliasSurfacesDropped).toBe(1);
  });

  it('keeps an alternate name that no other place owns as a primary name', () => {
    const { records, report } = enrich([country('C'), place('S1', 'Bigtown', '12000', []), place('S2', 'Smallville', '450', ['Otherplace'])], floor);
    expect(sur(records, 'Smallville')).toContain('otherplace');
    expect(report.aliasSurfacesDropped).toBe(0);
  });

  it('keeps an alias that matches a primary name only in a different country', () => {
    const foreign: RawRow = { ...country('C2'), country_code: 'yy' };
    const { records } = enrich([country('C'), foreign, place('S1', 'Bigtown', '12000', [], 'yy'), place('S2', 'Smallville', '450', ['Bigtown'])].map((r) => (r.id === 'S1' ? { ...r, parent_id: 'C2' } : r)), floor);
    expect(sur(records, 'Smallville')).toContain('bigtown');
  });

  it('keeps a settlement alias when the name belongs to an admin container (city vs county of one name)', () => {
    const county: RawRow = { ...country('C'), id: 'A1', type: 'admin1', name: 'Bigtown', parent_id: 'C' };
    const city = place('S1', 'Bigtown City', '90000', ['Bigtown']);
    const { records } = enrich([country('C'), county, city], floor);
    expect(sur(records, 'Bigtown City')).toContain('bigtown');
  });

  it('keeps an admin container alias even when a settlement owns that name (the tier cue separates them)', () => {
    const county: RawRow = { ...country('C'), id: 'A1', type: 'admin1', name: 'Bigcounty', parent_id: 'C', alternate_names: JSON.stringify(['Bigtown']) };
    const { records } = enrich([country('C'), county, place('S1', 'Bigtown', '12000', [])], floor);
    expect(sur(records, 'Bigcounty')).toContain('bigtown');
  });

  it('keeps a same-name twin of the same place (the twin is not "another" name owner of a different string)', () => {
    const { records } = enrich([country('C'), place('S1', 'Bigtown', '12000', ['Bigtown'])], floor);
    expect(sur(records, 'Bigtown')).toContain('bigtown');
  });
});

describe('enrich() canonical keys stay tied to their place', () => {
  const admin1 = (): RawRow => ({
    id: 'A1',
    name: 'Region',
    type: 'admin1',
    country_code: CC,
    parent_id: 'C',
    population: '',
    is_capital: '0',
    is_seat: '0',
    is_lower_seat: '0',
    alternate_names: '',
  });
  const twin = (id: string, population: string, admin2: string, admin2Name: string): RawRow =>
    settlement({ id, name: 'Twinton', parent_id: 'A1', population, admin2_code: admin2, admin2_name: admin2Name, geonames_id: id });
  const floor = { minPopulationByCountry: { [CC]: 1 } };
  const keyOf = (records: ReturnType<typeof enrich>['records'], id: string) => records.find((r) => r.sourceId === id)!.key;

  it('pins the old key when a larger same-name place arrives, and suffixes the newcomer with its ADM2 name', () => {
    const before = enrich([country('C'), admin1(), twin('T1', '500', 'M1', 'North District')], floor).records;
    const after = enrich(
      [country('C'), admin1(), twin('T0', '9000', 'M0', 'South District'), twin('T1', '500', 'M1', 'North District')],
      { ...floor, previousKeys: previousKeyMap(before) },
    ).records;
    expect(keyOf(after, 'T1')).toBe(keyOf(before, 'T1'));
    expect(keyOf(after, 'T0')).toMatch(/_south_district$/);
    expect(keyStabilityIssues(before, after)).toEqual([]);
  });

  it('falls back to the GeoNames id when the ADM2 name is unknown or collides', () => {
    const before = enrich([country('C'), admin1(), twin('T1', '500', 'M1', '')], floor).records;
    const after = enrich([country('C'), admin1(), twin('T1', '500', 'M1', ''), twin('T2', '600', 'M2', '')], {
      ...floor,
      previousKeys: previousKeyMap(before),
    }).records;
    expect(keyOf(after, 'T2')).toMatch(/_T2$/);
  });

  it('never reuses the key of a place that was pruned', () => {
    const before = enrich([country('C'), admin1(), twin('T1', '500', 'M1', 'A')], floor).records;
    const after = enrich([country('C'), admin1(), twin('T9', '700', 'M9', 'B')], { ...floor, previousKeys: previousKeyMap(before) }).records;
    expect(keyOf(after, 'T9')).not.toBe(keyOf(before, 'T1'));
  });

  it('is deterministic and a fixed point when seeded with its own output', () => {
    const raw = [country('C'), admin1(), twin('T0', '9000', 'M0', 'S'), twin('T1', '500', 'M1', 'N')];
    const first = enrich(raw, floor).records;
    const second = enrich(raw, { ...floor, previousKeys: previousKeyMap(first) }).records;
    expect(second.map((r) => r.key)).toEqual(first.map((r) => r.key));
  });

  it('keyStabilityIssues flags a key that now points at a different source', () => {
    const before = enrich([country('C'), admin1(), twin('T1', '500', 'M1', 'N')], floor).records;
    const moved = before.map((r) => (r.sourceId === 'T1' ? { ...r, sourceId: 'OTHER' } : r));
    expect(keyStabilityIssues(before, moved).map((i) => i.key)).toEqual([keyOf(before, 'T1')]);
  });

  it('lostDominance lists previously dominant places that no longer dominate', () => {
    const before = enrich([country('C'), admin1(), twin('T1', '500', 'M1', 'N')], floor).records;
    const after = enrich([country('C'), admin1(), twin('T1', '500', 'M1', 'N'), twin('T2', '450', 'M2', 'S')], floor).records;
    expect(lostDominance(before, after)).toEqual([keyOf(before, 'T1')]);
    expect(lostDominance(before, before)).toEqual([]);
  });
});

describe('enrich() home-owned names', () => {
  const world = (): RawRow[] => {
    const row = (cc: string, id: string, name: string, population: string) =>
      settlement({ id: `${cc}${id}`, name, parent_id: `C_${cc}`, country_code: cc, population });
    return [
      { ...country('C_aa'), country_code: 'aa' },
      { ...country('C_bb'), country_code: 'bb' },
      row('aa', '1', 'Foo', '500'),
      row('aa', '2', 'Barr', '500'),
      row('aa', '3', 'Dupe', '10'),
      row('aa', '4', 'Dupe', '9000'),
      row('bb', '1', 'Foo', '9000'),
      row('bb', '2', 'Dupe', '9000'),
    ];
  };

  it('keeps only pruned names that a kept place of another country also carries', () => {
    const { report } = enrich(world());
    expect(report.homeOwnedNames.aa).toEqual(['foo']);
  });

  it('drops a pruned name the same country keeps as a primary name', () => {
    const { report } = enrich(world());
    expect(report.homeOwnedNames.aa).not.toContain('dupe');
  });

  it('does not list a country that has no pruned homonym', () => {
    const { report } = enrich(world());
    expect(report.homeOwnedNames.bb).toBeUndefined();
  });

  it('ignores a country-level surface of another country', () => {
    const raw = world().filter((r) => r.country_code !== 'bb' || r.type === 'country');
    const { report } = enrich(raw.map((r) => (r.id === 'C_bb' ? { ...r, name: 'Foo' } : r)));
    expect(report.homeOwnedNames.aa ?? []).toEqual([]);
  });
});

describe('enrich() included places', () => {
  const rows = (): RawRow[] => [
    country('C_zz'),
    { ...settlement({ id: 'ADM', name: 'Region', parent_id: 'C_zz' }), type: 'admin1' },
    settlement({ id: 's1', name: 'Smallseat', parent_id: 'ADM', population: '1951', is_lower_seat: '1' }),
    settlement({ id: 's2', name: 'Othersmall', parent_id: 'ADM', population: '1951', is_lower_seat: '1' }),
  ];

  it('keeps an included place below the floor together with its ancestors, and prunes its sibling', () => {
    const { records } = enrich(rows(), { includedPlaces: { [CC]: new Set(['s1']) } });
    const names = records.map((r) => r.name);
    expect(names).toContain('Smallseat');
    expect(names).toContain('Region');
    expect(names).not.toContain('Othersmall');
    const kept = records.find((r) => r.name === 'Smallseat')!;
    expect(records.find((r) => r.key === kept.parentKey)?.name).toBe('Region');
  });

  it('scopes an inclusion to its own country', () => {
    const { records } = enrich(rows(), { includedPlaces: { other: new Set(['s1']) } });
    expect(records.map((r) => r.name)).not.toContain('Smallseat');
  });

  it('ships Tarna Mare (Satu Mare) in the default include list', () => {
    const raw = [
      { ...country('C_ro'), country_code: 'ro' },
      { ...settlement({ id: '11002072', name: 'Tarna Mare', parent_id: 'C_ro', population: '1951', is_lower_seat: '1' }), country_code: 'ro' },
    ];
    expect(enrich(raw).records.map((r) => r.name)).toContain('Tarna Mare');
  });
});
