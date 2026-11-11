import { describe, expect, it } from 'vitest';
import { joinCarriers } from '../src/boundaries/communes.ts';
import { buildPolygons, locatePolygon, parseGeometry } from '../src/boundaries/geometry.ts';
import { buildAdjacency, parseBoundaryUnits } from '../src/boundaries/osm.ts';
import { toPlaceEdges } from '../src/boundaries/join.ts';

/*
 * Three 10x10 squares in a row: A (x 0-10), B (x 10-20), C (x 20-30),
 * plus D, an open ring. A and B share way 100, B and C share way 101. Geometry, adjacency and carrier choice run on synthetic OPL.
 */

const nodes = [
  [1, 0, 0], [2, 10, 0], [3, 10, 10], [4, 0, 10],
  [5, 20, 0], [6, 20, 10], [7, 30, 0], [8, 30, 10],
  [9, 50, 0], [10, 60, 0], [11, 60, 10],
];
const ways: Record<number, number[]> = {
  100: [2, 3],
  101: [5, 6],
  1: [3, 4, 1, 2],
  5: [2, 5],
  6: [6, 3],
  7: [5, 7],
  8: [7, 8],
  9: [8, 6],
  4: [9, 10, 11],
};
const relation = (id: number, name: string, wayIds: number[]) =>
  `r${id} v1 Tadmin_level=8,boundary=administrative,name=${name},type=boundary M${wayIds.map((w) => `w${w}@outer`).join(',')}`;

const opl = [
  ...nodes.map(([id, x, y]) => `n${id} x${x} y${y}`),
  ...Object.entries(ways).map(([id, refs]) => `w${id} N${refs.map((n) => `n${n}`).join(',')}`),
  relation(1, 'A', [1, 100]),
  relation(2, 'B', [100, 5, 101, 6]),
  relation(3, 'C', [101, 7, 8, 9]),
  relation(4, 'D', [4]),
].join('\n');

const place = (key: string, lng: number, lat: number, population: number | null, surfaces: string[] = [key]) => ({
  key,
  surfaces,
  population,
  lng,
  lat,
});

describe('commune geometry', () => {
  const units = parseBoundaryUnits(opl);
  const geometry = parseGeometry(opl);

  it('closes rings from member ways and reports open relations as unclosed', () => {
    const { polygons, unclosed } = buildPolygons(units, geometry);
    expect(polygons.map((p) => p.unitId).sort()).toEqual(['1', '2', '3']);
    expect(unclosed.map((u) => u.tags.name)).toEqual(['D']);
  });

  it('locates a point in the containing polygon and none outside', () => {
    const { polygons } = buildPolygons(units, geometry);
    expect(locatePolygon(polygons, [5, 5])?.unitId).toBe('1');
    expect(locatePolygon(polygons, [25, 5])?.unitId).toBe('3');
    expect(locatePolygon(polygons, [45, 5])).toBeUndefined();
  });

  it('joins carriers by position and links only carrier-bearing neighbours', () => {
    const { polygons } = buildPolygons(units, geometry);
    const places = [
      place('a_small', 2, 2, 100),
      place('a_big', 8, 8, 9000),
      place('b_only', 15, 5, 500),
      place('far', 99, 99, 1),
    ];
    const join = joinCarriers(units, polygons, places, ['name']);
    expect(join.carriers.get('1')).toBe('a_big');
    expect(join.carriers.get('2')).toBe('b_only');
    expect(join.carriers.has('3')).toBe(false);
    expect(join.uncarried).toEqual(['a_small']);
    expect(join.outside).toEqual(['far']);
    expect(toPlaceEdges(buildAdjacency(units), join.carriers)).toEqual([['a_big', 'b_only']]);
  });

  it('prefers the place named like the unit over a larger one inside', () => {
    const { polygons } = buildPolygons(units, geometry);
    const places = [place('big', 8, 8, 9000), place('named', 2, 2, 10, ['A'])];
    expect(joinCarriers(units, polygons, places, ['name']).carriers.get('1')).toBe('named');
  });
});
