/**
 * Polygon geometry for OSM administrative relations, no GIS dependency.
 *
 * Input is the same OPL as `parseBoundaryUnits` (it carries nodes, ways and
 * relations). A relation's outer member ways are stitched end to end into closed
 * rings. A relation whose ways do not close is reported as unclosed and never
 * guessed: in a real extract this happens when OSM itself holds an open relation
 * (no assembler can close it), so those units simply get no polygon. Inner rings
 * are ignored; a unit that sits in another unit's hole is resolved by choosing the
 * smallest containing polygon. Coordinates are [lng, lat].
 */
import type { OsmUnit } from './osm.js';

export type Point = [number, number];

export interface Polygon {
  unitId: string;
  rings: Point[][];
  bbox: [number, number, number, number];
}

export interface OsmGeometry {
  nodes: Map<string, Point>;
  ways: Map<string, string[]>;
  outerWays: Map<string, string[]>;
}

const OUTER_WAY_RE = /^w(\d+)@(outer)?$/;

function field(fields: string[], prefix: string): string | undefined {
  return fields.find((f) => f[0] === prefix)?.slice(1);
}

function parseNode(fields: string[], nodes: Map<string, Point>): void {
  const x = field(fields, 'x');
  const y = field(fields, 'y');
  if (x && y) nodes.set(fields[0].slice(1), [Number(x), Number(y)]);
}

function parseWay(fields: string[], ways: Map<string, string[]>): void {
  const refs = field(fields, 'N');
  if (refs) ways.set(fields[0].slice(1), refs.split(',').map((n) => n.slice(1)));
}

function parseOuterWays(fields: string[], outerWays: Map<string, string[]>): void {
  const members = field(fields, 'M');
  if (!members) return;
  const ids: string[] = [];
  for (const member of members.split(',')) {
    const match = OUTER_WAY_RE.exec(member);
    if (match) ids.push(match[1]);
  }
  outerWays.set(fields[0].slice(1), ids);
}

export function parseGeometry(opl: string): OsmGeometry {
  const geometry: OsmGeometry = { nodes: new Map(), ways: new Map(), outerWays: new Map() };
  for (const line of opl.split('\n')) {
    const kind = line[0];
    if (kind !== 'n' && kind !== 'w' && kind !== 'r') continue;
    const fields = line.split(' ');
    if (kind === 'n') parseNode(fields, geometry.nodes);
    else if (kind === 'w') parseWay(fields, geometry.ways);
    else parseOuterWays(fields, geometry.outerWays);
  }
  return geometry;
}

function stitchRing(pool: string[][]): string[] | null {
  const ring = pool.pop() as string[];
  let current = ring;
  let grew = true;
  while (grew && current[0] !== current[current.length - 1]) {
    grew = false;
    for (let i = 0; i < pool.length; i++) {
      const segment = pool[i];
      const head = current[0];
      const tail = current[current.length - 1];
      if (segment[0] === tail) current = current.concat(segment.slice(1));
      else if (segment[segment.length - 1] === tail) current = current.concat(segment.slice(0, -1).reverse());
      else if (segment[segment.length - 1] === head) current = segment.concat(current.slice(1));
      else if (segment[0] === head) current = segment.slice().reverse().concat(current.slice(1));
      else continue;
      pool.splice(i, 1);
      grew = true;
      break;
    }
  }
  return current[0] === current[current.length - 1] ? current : null;
}

function toPoints(nodeIds: string[], nodes: Map<string, Point>): Point[] | null {
  const points: Point[] = [];
  for (const id of nodeIds) {
    const point = nodes.get(id);
    if (!point) return null;
    points.push(point);
  }
  return points;
}

function boundingBox(rings: Point[][]): Polygon['bbox'] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings) {
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return [minX, minY, maxX, maxY];
}

export function assemblePolygon(unitId: string, geometry: OsmGeometry): Polygon | null {
  const pool = (geometry.outerWays.get(unitId) ?? [])
    .map((id) => geometry.ways.get(id))
    .filter((w): w is string[] => !!w && w.length > 1)
    .map((w) => [...w]);
  if (!pool.length) return null;

  const rings: Point[][] = [];
  while (pool.length) {
    const nodeIds = stitchRing(pool);
    if (!nodeIds) return null;
    const points = toPoints(nodeIds, geometry.nodes);
    if (!points) return null;
    rings.push(points);
  }
  return { unitId, rings, bbox: boundingBox(rings) };
}

export function buildPolygons(units: OsmUnit[], geometry: OsmGeometry): { polygons: Polygon[]; unclosed: OsmUnit[] } {
  const polygons: Polygon[] = [];
  const unclosed: OsmUnit[] = [];
  for (const unit of units) {
    const polygon = assemblePolygon(unit.id, geometry);
    if (polygon) polygons.push(polygon);
    else unclosed.push(unit);
  }
  return { polygons, unclosed };
}

function inRing([x, y]: Point, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const crosses = ring[i][1] > y !== ring[j][1] > y;
    if (crosses && x < ((ring[j][0] - ring[i][0]) * (y - ring[i][1])) / (ring[j][1] - ring[i][1]) + ring[i][0]) {
      inside = !inside;
    }
  }
  return inside;
}

export function polygonContains(polygon: Polygon, point: Point): boolean {
  const [minX, minY, maxX, maxY] = polygon.bbox;
  if (point[0] < minX || point[0] > maxX || point[1] < minY || point[1] > maxY) return false;
  return polygon.rings.some((ring) => inRing(point, ring));
}

const bboxArea = (p: Polygon): number => (p.bbox[2] - p.bbox[0]) * (p.bbox[3] - p.bbox[1]);

export function locatePolygon(polygons: Polygon[], point: Point): Polygon | undefined {
  let best: Polygon | undefined;
  for (const polygon of polygons) {
    if (!polygonContains(polygon, point)) continue;
    if (!best || bboxArea(polygon) < bboxArea(best)) best = polygon;
  }
  return best;
}
