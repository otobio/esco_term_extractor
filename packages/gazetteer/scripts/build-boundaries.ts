#!/usr/bin/env tsx
/**
 * Build per-country admin adjacency from an OpenStreetMap (Geofabrik) extract.
 *
 *   npm run build:boundaries -- --country ro
 *   npm run build:boundaries -- --country ro --pbf /path/to/romania-latest.osm.pbf
 *
 * Pipeline: download extract (cached) -> osmium filter to administrative boundaries
 * -> OPL -> parse units -> per configured level: same-level shared-way adjacency ->
 * join units to dataset places -> optional depth-2 unit tier (polygon assembly,
 * point-in-polygon carrier join, carrier-to-carrier edges) -> write
 * data/boundaries/<country>.adjacency.json plus a join report. Run `npm run pack`
 * and `npm run build` afterwards. Never pass --pbf pointing at the
 * <country>-boundaries.osm.pbf output: it overwrites its own input. Requires `osmium` on PATH. Per-country settings live in
 * src/boundaries/countries.ts; polygons and extracts never leave the cache dir.
 */
import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { joinCarriers } from '../src/boundaries/communes.js';
import { type BoundaryCountry, type BoundaryLevel, boundaryCountry, type UnitTier } from '../src/boundaries/countries.js';
import { buildPolygons, parseGeometry } from '../src/boundaries/geometry.js';
import { type JoinablePlace, joinUnitsToPlaces, toPlaceEdges } from '../src/boundaries/join.js';
import { buildAdjacency, type OsmUnit, parseBoundaryUnits } from '../src/boundaries/osm.js';
import { type LocationRecord, loadFile } from '../src/location-store.js';

const run = promisify(execFile);
const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const GEOFABRIK_BASE = 'https://download.geofabrik.de';

interface LevelResult {
  osmAdminLevel: number;
  depth: number;
  units: number;
  joined: number;
  placesAtDepth: number;
  edges: [string, string][];
  isolated: string[];
  unmatched: string[];
  ambiguous: { unit: string; candidates: string[] }[];
  placesWithoutUnit: string[];
  unclosed?: string[];
  uncarried?: string[];
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function ensureExtract(country: BoundaryCountry, cacheDir: string, pbfOverride?: string): Promise<string> {
  if (pbfOverride) return pbfOverride;
  const target = join(cacheDir, `${country.code}.osm.pbf`);
  if (await exists(target)) return target;
  await mkdir(cacheDir, { recursive: true });
  const response = await fetch(`${GEOFABRIK_BASE}/${country.geofabrikPath}-latest.osm.pbf`);
  if (!response.ok || !response.body) throw new Error(`Geofabrik download failed: HTTP ${response.status}`);
  const partial = `${target}.part`;
  await pipeline(Readable.fromWeb(response.body as never), createWriteStream(partial));
  await rename(partial, target);
  return target;
}

async function extractBoundaryOpl(pbf: string, cacheDir: string, code: string): Promise<string> {
  await mkdir(cacheDir, { recursive: true });
  const filtered = join(cacheDir, `${code}-boundaries.osm.pbf`);
  const opl = join(cacheDir, `${code}-boundaries.opl`);
  if (resolve(pbf) === resolve(filtered)) {
    throw new Error(`--pbf must be the full extract, not the filtered output ${filtered} (it would overwrite itself)`);
  }
  await run('osmium', ['tags-filter', pbf, 'r/boundary=administrative', '-o', filtered, '--overwrite']);
  await run('osmium', ['cat', filtered, '-f', 'opl', '-o', opl, '--overwrite']);
  return readFile(opl, 'utf8');
}

function placesAt(records: LocationRecord[], code: string, depth: number): JoinablePlace[] {
  return records
    .filter((r) => r.countryCode === code && r.depth === depth)
    .map((r) => ({ key: r.key, surfaces: [r.name, ...r.surfaces.map((s) => s.text)] }));
}

function unitsAt(units: OsmUnit[], level: BoundaryLevel): OsmUnit[] {
  return units.filter(
    (u) => u.adminLevel === level.osmAdminLevel && (!level.isoPrefix || u.tags['ISO3166-2']?.startsWith(level.isoPrefix)),
  );
}

function buildLevel(country: BoundaryCountry, level: BoundaryLevel, units: OsmUnit[], records: LocationRecord[]): LevelResult {
  const levelUnits = unitsAt(units, level);
  const places = placesAt(records, country.code, level.depth);
  const join = joinUnitsToPlaces(levelUnits, places, country.nameTags, country.unitOverrides);
  const edges = toPlaceEdges(buildAdjacency(levelUnits), join.joined);
  const withEdges = new Set(edges.flat());
  const joinedKeys = new Set(join.joined.values());
  const unitName = (u: OsmUnit): string => u.tags.name ?? u.id;
  return {
    osmAdminLevel: level.osmAdminLevel,
    depth: level.depth,
    units: levelUnits.length,
    joined: join.joined.size,
    placesAtDepth: places.length,
    edges,
    isolated: [...joinedKeys].filter((k) => !withEdges.has(k)).sort(),
    unmatched: join.unmatched.map(unitName).sort(),
    ambiguous: join.ambiguous.map((a) => ({ unit: unitName(a.unit), candidates: a.candidates })),
    placesWithoutUnit: places.filter((p) => !joinedKeys.has(p.key)).map((p) => p.key),
  };
}

function buildUnitTier(tier: UnitTier, country: BoundaryCountry, opl: string, units: OsmUnit[], records: LocationRecord[]): LevelResult {
  const tierUnits = units.filter((u) => u.adminLevel === tier.osmAdminLevel);
  const { polygons, unclosed } = buildPolygons(tierUnits, parseGeometry(opl));
  const places = records
    .filter((r) => r.countryCode === country.code && r.depth === tier.depth)
    .map((r) => ({ key: r.key, surfaces: [r.name, ...r.surfaces.map((s) => s.text)], population: r.population, lat: r.lat, lng: r.lng }));
  const join = joinCarriers(tierUnits, polygons, places, country.nameTags);
  const edges = toPlaceEdges(buildAdjacency(tierUnits), join.carriers);
  const withEdges = new Set(edges.flat());
  const carrierKeys = new Set(join.carriers.values());
  const unitName = (u: OsmUnit): string => u.tags.name ?? u.id;
  return {
    osmAdminLevel: tier.osmAdminLevel,
    depth: tier.depth,
    units: tierUnits.length,
    joined: join.carriers.size,
    placesAtDepth: places.length,
    edges,
    isolated: [...carrierKeys].filter((k) => !withEdges.has(k)).sort(),
    unmatched: [],
    ambiguous: [],
    placesWithoutUnit: join.outside,
    unclosed: unclosed.map(unitName).sort(),
    uncarried: join.uncarried,
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      country: { type: 'string' },
      pbf: { type: 'string' },
      dataset: { type: 'string', default: join(PACKAGE_DIR, 'data/location') },
      out: { type: 'string', default: join(PACKAGE_DIR, 'data/boundaries') },
      cache: { type: 'string', default: join(PACKAGE_DIR, '.cache/osm') },
    },
  });
  if (!values.country) throw new Error('--country <code> is required');
  const country = boundaryCountry(values.country);

  const pbf = await ensureExtract(country, values.cache as string, values.pbf);
  const opl = await extractBoundaryOpl(pbf, values.cache as string, country.code);
  const units = parseBoundaryUnits(opl);
  const { records } = await loadFile(values.dataset as string);
  const levels = country.levels.map((level) => buildLevel(country, level, units, records));
  if (country.unitTier) levels.push(buildUnitTier(country.unitTier, country, opl, units, records));

  await mkdir(values.out as string, { recursive: true });
  const target = join(values.out as string, `${country.code}.adjacency.json`);
  await writeFile(target, `${JSON.stringify({ country: country.code, geofabrikPath: country.geofabrikPath, levels })}\n`);

  for (const l of levels) {
    console.log(
      `${country.code} depth${l.depth} (admin_level ${l.osmAdminLevel}): units=${l.units} joined=${l.joined}/${l.placesAtDepth} places ` +
        `edges=${l.edges.length} isolated=${l.isolated.length} unmatched=${l.unmatched.length} ambiguous=${l.ambiguous.length} placesWithoutUnit=${l.placesWithoutUnit.length} unclosed=${l.unclosed?.length ?? 0} uncarried=${l.uncarried?.length ?? 0}`,
    );
  }
  console.log(`wrote ${target}`);
}

await main();
