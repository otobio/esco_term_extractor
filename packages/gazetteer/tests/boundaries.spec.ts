import { describe, expect, it } from 'vitest';
import { boundaryCountry } from '../src/boundaries/countries.ts';
import { joinUnitsToPlaces, toPlaceEdges } from '../src/boundaries/join.ts';
import { buildAdjacency, parseBoundaryUnits } from '../src/boundaries/osm.ts';

/*
 * Synthetic OPL and places only: country-agnostic behavior of the boundary build.
 * Names are opaque tokens, never real places.
 */

const relation = (id: number, level: number, name: string, ways: number[], extra = ''): string =>
  `r${id} v1 dV c1 t2020-01-01T00:00:00Z i1 uu T${extra}admin_level=${level},boundary=administrative,name=${name} M${ways
    .map((w) => `w${w}@outer`)
    .join(',')}`;

const opl = [
  relation(1, 4, 'Alpha', [10, 11]),
  relation(2, 4, 'Beta', [11, 12]),
  relation(3, 4, 'Gamma', [13]),
  relation(4, 4, 'Delta', [12, 14]),
  relation(5, 6, 'Inner', [10, 11, 12]),
  `n99 v1 T`,
].join('\n');

const places = ['alpha', 'beta', 'gamma', 'delta'].map((n) => ({ key: `k:${n}`, surfaces: [n] }));

describe('parseBoundaryUnits', () => {
  it('keeps administrative relations with way members and decodes OPL escapes', () => {
    const units = parseBoundaryUnits(relation(7, 4, 'Two%20%Words', [1]));
    expect(units).toHaveLength(1);
    expect(units[0].tags.name).toBe('Two Words');
    expect(units[0].wayIds).toEqual(['1']);
  });

  it('drops relations without ways, non-administrative boundaries, and non-numeric levels', () => {
    const lines = [
      'r1 v1 dV Tadmin_level=4,boundary=administrative M',
      'r2 v1 dV Tadmin_level=4,boundary=protected_area Mw1@outer',
      'r3 v1 dV Tadmin_level=x,boundary=administrative Mw1@outer',
    ].join('\n');
    expect(parseBoundaryUnits(lines)).toEqual([]);
  });
});

describe('buildAdjacency', () => {
  const units = parseBoundaryUnits(opl).filter((u) => u.adminLevel === 4);
  const adjacency = buildAdjacency(units);

  it('links same-level units that share a way, symmetrically', () => {
    expect([...(adjacency.get('1') ?? [])]).toEqual(['2']);
    expect([...(adjacency.get('2') ?? [])].sort()).toEqual(['1', '4']);
    expect([...(adjacency.get('4') ?? [])]).toEqual(['2']);
  });

  it('leaves a unit with no shared way isolated rather than guessing', () => {
    expect(adjacency.get('3')?.size).toBe(0);
  });

  it('does not link across levels when the caller scopes to one level', () => {
    expect(adjacency.has('5')).toBe(false);
  });
});

describe('joinUnitsToPlaces', () => {
  const units = parseBoundaryUnits(opl).filter((u) => u.adminLevel === 4);

  it('joins a unit by override when its name is not a place surface', () => {
    const renamed = units.map((u) => (u.tags.name === 'Alpha' ? { ...u, tags: { ...u.tags, name: 'Zzz' } } : u));
    const missed = joinUnitsToPlaces(renamed, places, ['name']);
    expect(missed.unmatched).toHaveLength(1);
    const pinned = joinUnitsToPlaces(renamed, places, ['name'], { Zzz: 'k:alpha' });
    expect(pinned.unmatched).toEqual([]);
    expect([...pinned.joined.values()]).toContain('k:alpha');
  });

  it('ignores an override whose place is absent at the depth', () => {
    const renamed = units.map((u) => (u.tags.name === 'Alpha' ? { ...u, tags: { ...u.tags, name: 'Zzz' } } : u));
    const stale = joinUnitsToPlaces(renamed, places, ['name'], { Zzz: 'k:gone' });
    expect(stale.unmatched).toHaveLength(1);
  });

  it('joins by normalized name and lifts adjacency to sorted place edges', () => {
    const join = joinUnitsToPlaces(units, places, ['name']);
    expect(join.unmatched).toEqual([]);
    expect(toPlaceEdges(buildAdjacency(units), join.joined)).toEqual([
      ['k:alpha', 'k:beta'],
      ['k:beta', 'k:delta'],
    ]);
  });

  it('reports unmatched units and never joins them', () => {
    const join = joinUnitsToPlaces(units, places.filter((p) => p.key !== 'k:gamma'), ['name']);
    expect(join.unmatched.map((u) => u.tags.name)).toEqual(['Gamma']);
    expect(join.joined.size).toBe(3);
  });

  it('rejects a name that matches several places instead of picking one', () => {
    const clash = [...places, { key: 'k:alpha2', surfaces: ['alpha'] }];
    const join = joinUnitsToPlaces(units, clash, ['name']);
    expect(join.ambiguous.map((a) => a.unit.tags.name)).toEqual(['Alpha']);
    expect(join.joined.has('1')).toBe(false);
  });

  it('rejects two units claiming the same place', () => {
    const dup = parseBoundaryUnits([relation(1, 4, 'Alpha', [1]), relation(2, 4, 'Alpha', [2])].join('\n'));
    const join = joinUnitsToPlaces(dup, places, ['name']);
    expect(join.ambiguous).toHaveLength(2);
    expect(join.joined.size).toBe(0);
  });

  it('falls through to the next name tag only when the earlier tag yields nothing', () => {
    const tagged = parseBoundaryUnits(relation(1, 4, 'Unknown', [1], 'name:xx=Beta,'));
    expect(joinUnitsToPlaces(tagged, places, ['name', 'name:xx']).joined.get('1')).toBe('k:beta');
  });
});

describe('unit tier config', () => {
  it.each([
    ['ro', 8],
    ['hu', 8],
    ['et', 7],
    ['lv', 5],
    ['lt', 5],
  ])('configures the municipal tier for %s one depth below its first admin tier', (code, osmAdminLevel) => {
    const cfg = boundaryCountry(code);
    expect(cfg.unitTier).toEqual({ osmAdminLevel, depth: 2 });
    expect(cfg.unitTier?.depth).toBeGreaterThan(Math.max(...cfg.levels.map((l) => l.depth)));
  });

  it('leaves countries without a unit tier unset', () => {
    expect(boundaryCountry('ng').unitTier).toBeUndefined();
  });
});

describe('boundaryCountry', () => {
  it('fails loudly for an unconfigured country', () => {
    expect(() => boundaryCountry('zz')).toThrow(/No boundary config/);
  });
});
