/**
 * Municipal (commune) tier: neighbour edges between depth-2 places via geometry.
 *
 * Commune names repeat across counties, so places join to communes by position,
 * never by name: a place belongs to the smallest commune polygon containing its
 * point. Each commune is represented by one carrier place, chosen as the place
 * whose surface equals the commune name, else the most populous place inside,
 * else the lowest key. Communes without a place carry nothing and contribute no
 * edge, so only directly bordering carriers are linked; multi-hop walks over this
 * tier are therefore a lower bound. Places that share a commune with a carrier are
 * reported as uncarried and get no edges. Unit ownership needs no mask: a unit
 * with no dataset place inside it (foreign or empty) never gets a carrier.
 */
import { normalizeText } from '../normalize.js';
import { locatePolygon, type Polygon } from './geometry.js';
import type { OsmUnit } from './osm.js';

export interface PlacePoint {
  key: string;
  surfaces: string[];
  population: number | null;
  lat: number | null;
  lng: number | null;
}

export interface CarrierJoin {
  carriers: Map<string, string>;
  uncarried: string[];
  outside: string[];
}

function unitNames(unit: OsmUnit, nameTags: string[]): Set<string> {
  const names = nameTags.flatMap((tag) => (unit.tags[tag] ?? '').split(';')).map((n) => normalizeText(n));
  return new Set(names.filter(Boolean));
}

function pickCarrier(places: PlacePoint[], names: Set<string>): PlacePoint {
  const named = places.filter((p) => p.surfaces.some((s) => names.has(normalizeText(s))));
  const pool = named.length ? named : places;
  return [...pool].sort((a, b) => (b.population ?? 0) - (a.population ?? 0) || a.key.localeCompare(b.key))[0];
}

export function joinCarriers(
  units: OsmUnit[],
  polygons: Polygon[],
  places: PlacePoint[],
  nameTags: string[],
): CarrierJoin {
  const placesByUnit = new Map<string, PlacePoint[]>();
  const outside: string[] = [];
  for (const place of places) {
    const polygon = place.lat === null || place.lng === null ? undefined : locatePolygon(polygons, [place.lng, place.lat]);
    if (!polygon) {
      outside.push(place.key);
      continue;
    }
    placesByUnit.set(polygon.unitId, [...(placesByUnit.get(polygon.unitId) ?? []), place]);
  }

  const unitById = new Map(units.map((u) => [u.id, u]));
  const carriers = new Map<string, string>();
  const uncarried: string[] = [];
  for (const [unitId, inside] of placesByUnit) {
    const carrier = pickCarrier(inside, unitNames(unitById.get(unitId) as OsmUnit, nameTags));
    carriers.set(unitId, carrier.key);
    for (const place of inside) if (place.key !== carrier.key) uncarried.push(place.key);
  }
  return { carriers, uncarried: uncarried.sort(), outside: outside.sort() };
}
