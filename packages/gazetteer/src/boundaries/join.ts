/**
 * Joins OSM units to gazetteer places and lifts unit adjacency to place edges.
 *
 * The join is by normalized name, tier by tier: the first name tag (in config
 * order) that yields exactly one place wins; a tier with several candidate places
 * is ambiguous and the next tier is not consulted for that unit, so a guess never
 * replaces a miss. Two units claiming the same place are both rejected. Places are
 * pre-scoped by the caller to one country and depth.
 *
 * `overrides` maps an OSM unit `name` to a place key for units whose official name
 * never appears among the place surfaces (genitive or type-suffixed forms such as
 * `Valmieras novads` for place `Valmiera`). An override applies only when its place
 * exists at the joined depth, and still goes through the duplicate-claim check.
 */
import { normalizeText } from '../normalize.js';
import type { OsmUnit } from './osm.js';

export interface JoinablePlace {
  key: string;
  surfaces: string[];
}

export interface AmbiguousUnit {
  unit: OsmUnit;
  candidates: string[];
}

export interface UnitJoin {
  joined: Map<string, string>;
  unmatched: OsmUnit[];
  ambiguous: AmbiguousUnit[];
}

function indexSurfaces(places: JoinablePlace[]): Map<string, Set<string>> {
  const keysBySurface = new Map<string, Set<string>>();
  for (const place of places) {
    for (const surface of place.surfaces) {
      const norm = normalizeText(surface);
      const keys = keysBySurface.get(norm) ?? new Set<string>();
      keys.add(place.key);
      keysBySurface.set(norm, keys);
    }
  }
  return keysBySurface;
}

function candidateNames(unit: OsmUnit, nameTags: string[]): string[][] {
  return nameTags.map((tag) =>
    (unit.tags[tag] ?? '')
      .split(';')
      .map((n) => normalizeText(n))
      .filter(Boolean),
  );
}

function resolveUnit(unit: OsmUnit, nameTags: string[], keysBySurface: Map<string, Set<string>>): string[] {
  for (const names of candidateNames(unit, nameTags)) {
    const keys = new Set<string>();
    for (const name of names) {
      for (const key of keysBySurface.get(name) ?? []) keys.add(key);
    }
    if (keys.size) return [...keys];
  }
  return [];
}

function resolveWithOverride(
  unit: OsmUnit,
  nameTags: string[],
  keysBySurface: Map<string, Set<string>>,
  placeKeys: Set<string>,
  overrides: Record<string, string>,
): string[] {
  const overrideKey = overrides[unit.tags.name ?? ''];
  if (overrideKey && placeKeys.has(overrideKey)) return [overrideKey];
  return resolveUnit(unit, nameTags, keysBySurface);
}

export function joinUnitsToPlaces(
  units: OsmUnit[],
  places: JoinablePlace[],
  nameTags: string[],
  overrides: Record<string, string> = {},
): UnitJoin {
  const keysBySurface = indexSurfaces(places);
  const placeKeys = new Set(places.map((p) => p.key));
  const resolved = units.map((unit) => ({
    unit,
    keys: resolveWithOverride(unit, nameTags, keysBySurface, placeKeys, overrides),
  }));

  const claims = new Map<string, number>();
  for (const { keys } of resolved) {
    if (keys.length === 1) claims.set(keys[0], (claims.get(keys[0]) ?? 0) + 1);
  }

  const result: UnitJoin = { joined: new Map(), unmatched: [], ambiguous: [] };
  for (const { unit, keys } of resolved) {
    if (!keys.length) result.unmatched.push(unit);
    else if (keys.length > 1 || (claims.get(keys[0]) ?? 0) > 1) result.ambiguous.push({ unit, candidates: keys });
    else result.joined.set(unit.id, keys[0]);
  }
  return result;
}

export function toPlaceEdges(adjacency: Map<string, Set<string>>, joined: Map<string, string>): [string, string][] {
  const edges: [string, string][] = [];
  for (const [unitId, neighbourIds] of adjacency) {
    const a = joined.get(unitId);
    if (!a) continue;
    for (const neighbourId of neighbourIds) {
      const b = joined.get(neighbourId);
      if (b && a < b) edges.push([a, b]);
    }
  }
  return edges.sort((x, y) => (x[0] === y[0] ? (x[1] < y[1] ? -1 : 1) : x[0] < y[0] ? -1 : 1));
}
