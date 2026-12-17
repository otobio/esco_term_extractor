/**
 * location-store.ts — single-file importer + enrichment + storage manager for the
 * Jobs-focused location dataset that backs the runtime gazetteer.
 *
 * Flow:  GeoNames per-country dumps ──importer──▶ raw rows
 *                                   ──enrich()──▶ pruned, enriched LocationRecord[]
 *                                   ──sink─────▶ MySQL `location_search_engine`
 *                                                (place / place_surface / build_run)
 *                                                + optional JSONL export (runtime intermediate)
 *
 * The MySQL DB is the curated pre-runtime store; the runtime bundle is generated
 * from it in a later step. The resolver engine is untouched.
 *
 * Jobs-specific enrichment (no POI / streets / physical features):
 *   · country → admin → settlement hierarchy, depth computed from parent chain
 *   · PRUNE settlements below a population floor, but always keep every admin
 *     container, the country capital and first-order (ADM1) seats
 *   · multilingual match surfaces: native + GeoNames alternate names (Latin-script
 *     only) + admin type-word variants ("Adamawa State", "judetul Cluj")
 *   · population + capital/seat flags + derived prominence
 *   · per-(name, country) DOMINANCE marker for the same-name tiebreak
 *   · stop-word flag for names colliding with common words (seed list; replace with
 *     a frequency-derived list later)
 *
 * Population-floor pruning and unknown population: a GeoNames population of 0 (or
 * missing) means "never recorded", not "verified empty" — every candidate row is
 * fclass P, an inhabited place. A LOWER-tier admin seat (county/commune/district;
 * GeoNames fcode PPLA2+, tracked as is_lower_seat/isLowerSeat) is exempted from
 * the population floor ONLY when its own population is unknown; one with a real,
 * known-low population is still pruned exactly as before. isLowerSeat is
 * deliberately its own flag, separate from is_seat/isAdminSeat (first-order/PPLA
 * only): isAdminSeat feeds isMajor at pack time, which the resolver trusts as a
 * bare mention needing no county corroboration (resolver.ts `accept()`).
 * Broadening isAdminSeat itself to lower tiers would flood that resolve-time
 * trust with every commune seat and reintroduce the village-name false-positive
 * problem the admin-gating exists to prevent — isLowerSeat is consumed ONLY by
 * enrich()'s pruning step below, never by isAdminSeat/isMajor.
 *
 * Dominance and duplicates: GeoNames often lists one real town twice (a PPLA2 seat
 * plus a PPL row, ~1 km apart, same ADM2). Rows sharing country, name AND ADM2 code
 * are one place and are collapsed (largest population represents them) before the
 * 3x dominance test. Same-name rows in DIFFERENT ADM2s are different places even
 * under one parent (measured: 8 of 10 same-parent groups, 10-104 km apart) and are
 * never merged. build prints the distinct same-parent groups so this stays auditable.
 *
 * Key stability: a canonical key is permanent for its sourceId. build reads the previous
 * dataset and pins its keys (the keys of pruned places stay reserved). A NEW place whose base key is taken is suffixed with
 * its ADM2 name, then its GeoNames id, never a counter, so it cannot steal an old key.
 *
 * Excluded places (EXCLUDED_PLACES_BY_COUNTRY): GeoNames ids kept out on purpose, a stopgap. The lowered EE
 * floor admitted small places that share a name with an admin seat GeoNames lists at population 0
 * (a Tallinn "Kose", a Võrumaa "Kose", a second "Liiva") and would out-rank the real seat.
 * build prints every previously dominant place that lost dominance so new collisions are visible.
 *
 * Included places (INCLUDED_PLACES_BY_COUNTRY): GeoNames ids kept despite the population floor, the mirror of
 * the exclude list, for named places real postings use that the floor removed (a commune seat under 3000).
 * Ancestors are re-added like for any kept place, and an included name leaves home-owned-names.json because
 * the home index then owns it. Every inclusion is a precision decision: build prints lost dominance.
 *
 * Alias ownership: a GeoNames alternate name that equals ANOTHER place's primary name in
 * the same country is dropped from a SETTLEMENT alias holder (a village listing "Kuressaare" as an
 * alternate must not compete with the town Kuressaare). The exact-name owner always wins.
 * Admin containers keep their aliases (a county's short name vs a same-named town is
 * separated by the tier cue, e.g. "Saare maakond"). Code-owned aliases
 * (RECORD_ALIASES_BY_COUNTRY), cross-country aliases and the type-word core are not affected.
 *
 * Home-owned names (home-owned-names.json): the resolver vetoes an uncorroborated foreign place whose
 * surface a pruned home-country village owns (Mădăras RO vs Mádaras HU). Only names that equal a surface of
 * a kept non-country place in ANOTHER country can ever be looked up, so only those are kept (~200 of ~96k
 * pruned names); a name no foreign place carries is unreachable. Computed over every country the build reads,
 * so adding a country needs no code change. Names that are also a kept primary name of the same country are
 * excluded: the home index already owns them.
 *
 * CLI:
 *   tsx src/location-store.ts build    --geonames-dir <dir> --altnames <file> --file data/location [--mysql] [--database location_search_engine]
 *   (build/check pin every sourceId→key of --previous <dir> (default: --file) and fail if an existing key would move)
 *   tsx src/location-store.ts check    --geonames-dir <dir> --altnames <file> --file data/location   (rebuild in memory, compare checksum to the committed dataset)
 *   tsx src/location-store.ts inputs   write|verify --geonames-dir <dir> --altnames <file>           (SOURCES.json of input SHA-256 hashes)
 *   tsx src/location-store.ts validate --file data/location
 *   tsx src/location-store.ts stats    [--database location_search_engine]                           (needs MySQL populated via build --mysql)
 *
 * The JSONL dataset is built entirely from GeoNames inputs + code-owned enrichment in this file.
 * MySQL is an optional write-only copy (`build --mysql`); it is never read back by build/pack/runtime.
 * MySQL (env, local defaults): MYSQL_HOST=localhost MYSQL_PORT=3306 MYSQL_USER=root
 *   MYSQL_PASSWORD=root MYSQL_DATABASE=location_search_engine . Requires `mysql2`.
 * GeoNames dumps: per-country `<ISO>.txt` from download.geonames.org/export/dump/.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { loadCountryAltNames, mergeCountries, parseCountryInfo, reportCollisions } from './countries.js';
import { isLatinName, normalizeText } from './normalize.js';

export const DATASET_SCHEMA_VERSION = 1;

// ─────────────────────────────────────────────────────────────── storage schema

export type LocationKind = 'country' | 'admin1' | 'admin2' | 'admin3' | 'settlement';
const CONTAINER_KINDS: ReadonlySet<LocationKind> = new Set(['country', 'admin1', 'admin2', 'admin3']);

export type SurfaceKind = 'native' | 'alt' | 'typeword';
export interface Surface {
  text: string;
  kind: SurfaceKind;
}

/** One enriched place — the unit of the stored dataset. */
export interface LocationRecord {
  key: string; // canonical, e.g. location:depth2:cluj
  sourceId: string;
  parentKey: string | null;
  name: string;
  kind: LocationKind;
  depth: number; // country=0, coarsest subdivision=1, … leaf deepest
  countryCode: string; // runtime locale gate (ro/ng/hu/et)
  population: number | null;
  isCapital: boolean;
  isAdminSeat: boolean;
  prominence: number;
  dominant: boolean; // clearly dominates same-name siblings in-country
  surfaces: Surface[];
  stopword: boolean;
  lat: number | null;
  lng: number | null;
  geonamesId: string | null;
}

export interface DatasetMeta {
  schemaVersion: number;
  generatedAt: string;
  sources: string;
  thresholds: { minPopulationByCountry: Record<string, number>; dominanceRatio: number };
  counts: { total: number; byKind: Record<string, number>; surfaces: number; stopwords: number; dominant: number };
  checksum: string;
}

// ───────────────────────────────────────────────────────────────── coercions

const asStr = (v: unknown): string => (v == null ? '' : String(v)).trim();
const asNum = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[, ]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const asBool = (v: unknown): boolean => v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true';
const asList = (v: unknown): string[] => {
  const s = asStr(v);
  if (!s) return [];
  if (s.startsWith('[')) {
    try {
      const a = JSON.parse(s);
      if (Array.isArray(a)) return a.map(asStr).filter(Boolean);
    } catch {
      /* fall through */
    }
  }
  return s
    .split(/[;|,]/)
    .map((x) => x.trim())
    .filter(Boolean);
};

// ─────────────────────────────────────────────────────────── GeoNames importer

export type RawRow = Record<string, unknown>;

/** One GeoNames per-country dump + how its ISO maps to our runtime locale code. */
export interface GeonamesCountryFile {
  file: string;
  iso: string;
  locale: string;
  countryName: string;
  aliases?: string[];
}

/** The starter set: Romania, Nigeria, Hungary, Estonia (GeoNames uses EE for Estonia). */
export const DEFAULT_GEONAMES: GeonamesCountryFile[] = [
  { file: 'RO.txt', iso: 'RO', locale: 'ro', countryName: 'Romania' },
  { file: 'NG.txt', iso: 'NG', locale: 'ng', countryName: 'Nigeria' },
  { file: 'HU.txt', iso: 'HU', locale: 'hu', countryName: 'Hungary', aliases: ['Magyarország'] },
  { file: 'EE.txt', iso: 'EE', locale: 'et', countryName: 'Estonia' },
  { file: 'LV.txt', iso: 'LV', locale: 'lv', countryName: 'Latvia', aliases: ['Lettország', 'Letonia', 'Lettorszag', 'Lati'] },
  { file: 'LT.txt', iso: 'LT', locale: 'lt', countryName: 'Lithuania', aliases: ['Lituania', 'Litvania', 'Leedu'] },
];

/**
 * Parse GeoNames per-country dumps into flat rows with a resolved `parent_id`.
 * Keeps admin containers (ADM1/ADM2) and populated places (class P); synthesizes a
 * country node per file; drops everything else (ADM3+, mountains, rivers, …).
 * GeoNames columns (tab-sep): 0 id · 1 name · 2 ascii · 3 alternates · 4 lat · 5 lng
 *   · 6 fclass · 7 fcode · 8 cc · 10 admin1 · 11 admin2 · 14 population.
 */
export async function readGeonames(dir: string, files: GeonamesCountryFile[] = DEFAULT_GEONAMES): Promise<RawRow[]> {
  const out: RawRow[] = [];
  for (const cf of files) {
    const text = await readFile(join(dir, cf.file), 'utf8');
    const countryId = `C_${cf.locale}`;
    out.push({
      id: countryId,
      name: cf.countryName,
      type: 'country',
      country_code: cf.locale,
      parent_id: '',
      population: '',
      is_capital: '0',
      is_seat: '0',
      is_lower_seat: '0',
      alternate_names: JSON.stringify([...(cf.aliases ?? [])]),
      latitude: '',
      longitude: '',
      geonames_id: '',
    });

    // Containers = ADM1 only (clean, few, the corroboration tier jobs actually use).
    // ADM2 is dropped: it is inconsistent across countries (RO=communes with type
    // prefixes, NG=LGAs, HU=districts) and would pollute the trusted-bare set. The
    // job-relevant leaf layer is the populated places (class P), which have clean
    // names + population; their parent is resolved to the ADM1 by admin1_code.
    const adm1 = new Map<string, string>(); // iso.a1 -> geonameid
    const adm2Names = new Map<string, string>(); // iso.a1.a2 -> name
    const kept: string[][] = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      const c = line.split('\t');
      const fclass = c[6];
      const fcode = c[7];
      if (fclass === 'A' && fcode === 'ADM1') {
        kept.push(c);
        adm1.set(`${cf.iso}.${c[10]}`, c[0]);
      } else if (fclass === 'A' && fcode === 'ADM2') adm2Names.set(`${cf.iso}.${c[10]}.${c[11]}`, c[1]);
      else if (fclass === 'P') kept.push(c);
    }
    for (const c of kept) {
      const [gid, name, ascii, alt, lat, lng, fclass, fcode, , , a1] = c;
      const pop = c[14];
      let type: string;
      let parent: string;
      if (fclass === 'A') {
        type = 'admin1';
        parent = countryId;
      } else {
        type = 'settlement';
        parent = adm1.get(`${cf.iso}.${a1}`) ?? countryId;
      }
      const alts = [ascii, ...(alt ? alt.split(',') : [])].map((s) => s.trim()).filter((s) => s && isLatinName(s));
      out.push({
        id: gid,
        name,
        type,
        country_code: cf.locale,
        parent_id: parent,
        population: pop,
        is_capital: fcode === 'PPLC' ? '1' : '0',
        is_seat: fcode === 'PPLA' ? '1' : '0', // first-order admin seat (county/state capital)
        is_lower_seat: /^PPLA\d+$/.test(fcode) ? '1' : '0', // lower-order seat; see module doc
        alternate_names: JSON.stringify([...new Set(alts)].slice(0, 12)),
        geonames_ascii: ascii,
        admin2_code: c[11] ?? '',
        admin2_name: fclass === 'P' ? (adm2Names.get(`${cf.iso}.${a1}.${c[11]}`) ?? '') : '',
        latitude: lat,
        longitude: lng,
        geonames_id: gid,
      });
    }
  }
  return out;
}

// ───────────────────────────────────── country-only records (abroad detection)

/**
 * One country the gazetteer should recognize as a bare, childless place — used to
 * detect a structured location field naming a country other than the listing's own
 * (see `abroadFromLocation` in src/ingest/index.ts). Unlike DEFAULT_GEONAMES this has
 * no admin/settlement hierarchy, just a country node with locale exonym surfaces.
 * RO/HU/EE/NG/LV/LT are deliberately excluded — they already have full hierarchies under
 * those codes, so re-adding them here would collide on both countryCode and key.
 */
export interface CountryDef {
  code: string; // ISO 3166-1 alpha-2, lowercase
  name: string; // canonical (English) name
  aliases?: string[]; // ro/hu/et exonyms a job listing might use to name it
}

/** Foreign countries we want to recognize as country-level signals.
 *  The six with full hierarchies (ro/hu/et/ng/lv/lt) are excluded here; the rest are
 *  synthetic country rows that get added to the DB during the build. */
export const DEFAULT_EUROPEAN_COUNTRIES: CountryDef[] = [
  { code: 'fr', name: 'France', aliases: ['Franta', 'Franța', 'Franciaország', 'Franciaorszag', 'Prantsusmaa'] },
  { code: 'de', name: 'Germany', aliases: ['Germania', 'Németország', 'Nemetorszag', 'Saksamaa'] },
  { code: 'it', name: 'Italy', aliases: ['Italia', 'Olaszország', 'Olaszorszag', 'Itaalia'] },
  { code: 'es', name: 'Spain', aliases: ['Spania', 'Spanyolország', 'Spanyolorszag', 'Hispaania'] },
  { code: 'pt', name: 'Portugal', aliases: ['Portugália', 'Portugalia', 'Portugal'] },
  {
    code: 'gb',
    name: 'United Kingdom',
    aliases: [
      'Marea Britanie',
      'Anglia',
      'Regatul Unit',
      'Egyesült Királyság',
      'Egyesult Kiralysag',
      'Nagy-Britannia',
      'Suurbritannia',
    ],
  },
  { code: 'ie', name: 'Ireland', aliases: ['Irlanda', 'Írország', 'Irorszag', 'Iirimaa'] },
  { code: 'nl', name: 'Netherlands', aliases: ['Olanda', 'Hollandia', 'Holland'] },
  { code: 'be', name: 'Belgium', aliases: ['Belgium'] },
  { code: 'lu', name: 'Luxembourg', aliases: ['Luxemburg'] },
  { code: 'ch', name: 'Switzerland', aliases: ['Elvetia', 'Elveția', 'Svájc', 'Svajc', 'Sveits'] },
  { code: 'at', name: 'Austria', aliases: ['Ausztria'] },
  { code: 'se', name: 'Sweden', aliases: ['Svédország', 'Suedia', 'Svedorszag', 'Rootsi'] },
  { code: 'no', name: 'Norway', aliases: ['Norvégia', 'Norvegia', 'Norra'] },
  { code: 'dk', name: 'Denmark', aliases: ['Dánia', 'Danemarca', 'Dania', 'Taani'] },
  { code: 'fi', name: 'Finland', aliases: ['Finlanda', 'Finnorszag', 'Soome'] },
  { code: 'is', name: 'Iceland', aliases: ['Islanda', 'Izland', 'Island'] },
  { code: 'pl', name: 'Poland', aliases: ['Lengyelország', 'Polonia', 'Lengyelorszag', 'Poola'] },
  { code: 'cz', name: 'Czechia', aliases: ['Csehország', 'Cehia', 'Republica Ceha', 'Csehorszag', 'Tsehhi'] },
  { code: 'sk', name: 'Slovakia', aliases: ['Szlovákia', 'Slovacia', 'Szlovakia', 'Slovakkia'] },
  { code: 'si', name: 'Slovenia', aliases: ['Szlovénia', 'Slovenia', 'Szlovenia', 'Sloveenia'] },
  { code: 'hr', name: 'Croatia', aliases: ['Horvátország', 'Croatia', 'Croația', 'Horvatorszag', 'Horvaatia'] },
  { code: 'rs', name: 'Serbia', aliases: ['Szerbia', 'Serbia'] },
  {
    code: 'ba',
    name: 'Bosnia and Herzegovina',
    aliases: ['Bosnia si Hertegovina', 'Bosznia-Hercegovina', 'Bosnia ja Hertsegoviina'],
  },
  { code: 'mk', name: 'North Macedonia', aliases: ['Macedonia de Nord', 'Eszak-Macedonia', 'Pohja-Makedoonia'] },
  { code: 'me', name: 'Montenegro', aliases: ['Muntenegru', 'Montenegro'] },
  { code: 'al', name: 'Albania', aliases: ['Albania', 'Albaania'] },
  { code: 'bg', name: 'Bulgaria', aliases: ['Bulgaria', 'Bulgaaria'] },
  { code: 'gr', name: 'Greece', aliases: ['Görögország', 'Grecia', 'Gorogorszag', 'Kreeka'] },
  { code: 'md', name: 'Moldova', aliases: ['Republica Moldova'] },
  { code: 'ua', name: 'Ukraine', aliases: ['Ukrajna', 'Ukrajna', 'Ukraina'] },
  { code: 'by', name: 'Belarus', aliases: ['Belarus', 'Bielorusia', 'Feheroroszag', 'Valgevene'] },
  { code: 'ru', name: 'Russia', aliases: ['Oroszország', 'Rusia', 'Oroszorszag', 'Venemaa'] },
  { code: 'tr', name: 'Turkey', aliases: ['Törökország', 'Turcia', 'Torokorszag', 'Turgi'] },
  { code: 'cy', name: 'Cyprus', aliases: ['Ciprus', 'Cipru', 'Kupros'] },
  { code: 'mt', name: 'Malta' },
  { code: 'us', name: 'United States', aliases: ['USA', 'United States of America'] },
];

const COUNTRY_BUCKET_BY_ISO = new Map<string, string>(
  DEFAULT_GEONAMES.map((c): [string, string] => [c.iso.toLowerCase(), c.locale]),
);

/**
 * ISO 3166-1 alpha-2 country code (any case) → the bucket a place's `languageCode`
 * stores. Derived from the same tables the gazetteer is built from, so it cannot
 * drift: GeoNames countries map to their data locale (EE → et), synthetic countries
 * are their own lowercase code. Unknown codes pass through lowercased.
 */
export function gazetteerCountryBucket(code: string): string;
export function gazetteerCountryBucket(code: string | undefined): string | undefined;
export function gazetteerCountryBucket(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const lower = code.toLowerCase();
  return COUNTRY_BUCKET_BY_ISO.get(lower) ?? lower;
}

/** Synthetic, childless RawRows for `countries` — same shape as the country row
 *  readGeonames() synthesizes per file, but with no admin/settlement children. */
export function europeanCountryRows(countries: CountryDef[] = DEFAULT_EUROPEAN_COUNTRIES): RawRow[] {
  return countries.map((c) => ({
    id: `C_${c.code}`,
    name: c.name,
    type: 'country',
    country_code: c.code,
    parent_id: '',
    population: '',
    is_capital: '0',
    is_seat: '0',
    is_lower_seat: '0',
    alternate_names: JSON.stringify([...new Set(c.aliases ?? [])]),
    latitude: '',
    longitude: '',
    geonames_id: '',
  }));
}

/**
 * Which alternate-name languages to keep PER COUNTRY: the local language + English
 * + relevant cross-border languages (Hungarian & German for Romania's Transylvanian
 * / Saxon names). This is what turns the untagged-and-capped alternates into clean
 * exonyms — keeps Kolozsvár/Temesvár, drops the "logos"→Lagos junk.
 */
export const ALT_LANGS_BY_COUNTRY: Record<string, ReadonlySet<string>> = {
  ro: new Set(['ro', 'en', 'hu', 'de']),
  ng: new Set(['en']),
  hu: new Set(['hu', 'en']),
  et: new Set(['et', 'en']),
};

/**
 * Stream the GeoNames alternateNamesV2 dump and collect, per geonameid present in
 * `rows`, the alternate names whose `isolanguage` is allowed for that place's country.
 * Columns: 0 altId · 1 geonameid · 2 isolanguage · 3 name · … . Memory-safe (readline),
 * gated by the geonameid set so it stays fast despite the 19M-row file.
 */
export async function loadAlternateNames(
  v2path: string,
  rows: RawRow[],
  allowed: Record<string, ReadonlySet<string>> = ALT_LANGS_BY_COUNTRY,
  perGidCap = 20,
): Promise<Map<string, string[]>> {
  const gidCountry = new Map<string, string>();
  for (const r of rows) {
    const g = asStr(r.geonames_id);
    if (g) gidCountry.set(g, asStr(r.country_code));
  }
  const out = new Map<string, string[]>();
  const rl = createInterface({ input: createReadStream(v2path, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    const t = line.split('\t');
    const cc = gidCountry.get(t[1]);
    if (!cc) continue;
    const langs = allowed[cc];
    if (!langs?.has(t[2]) || !t[3] || !isLatinName(t[3])) continue;
    let arr = out.get(t[1]);
    if (!arr) out.set(t[1], (arr = []));
    if (arr.length < perGidCap && !arr.includes(t[3])) arr.push(t[3]);
  }
  return out;
}

/** Replace each row's alternates with (ascii + language-filtered exonyms). Returns
 *  the number of places that got at least one tagged exonym. */
export function applyAlternateNames(rows: RawRow[], altMap: Map<string, string[]>): number {
  let hit = 0;
  for (const r of rows) {
    const alts = altMap.get(asStr(r.geonames_id));
    if (!alts?.length) continue;
    r.alternate_names = JSON.stringify([...new Set([asStr(r.geonames_ascii), ...alts].filter(Boolean))]);
    hit++;
  }
  return hit;
}

// ─────────────────────────────────────────────────────────────── column mapping

export interface ColumnMap {
  id: string;
  name: string;
  kind: string;
  countryCode: string;
  parentId: string;
  population: string;
  isCapital: string;
  isSeat: string;
  isLowerSeat: string;
  alternateNames: string;
  lat: string;
  lng: string;
  geonamesId: string;
  admin2Code: string;
  admin2Name: string;
}
export const DEFAULT_COLUMNS: ColumnMap = {
  id: 'id',
  name: 'name',
  kind: 'type',
  countryCode: 'country_code',
  parentId: 'parent_id',
  population: 'population',
  isCapital: 'is_capital',
  isSeat: 'is_seat',
  isLowerSeat: 'is_lower_seat',
  alternateNames: 'alternate_names',
  lat: 'latitude',
  lng: 'longitude',
  geonamesId: 'geonames_id',
  admin2Code: 'admin2_code',
  admin2Name: 'admin2_name',
};
export const DEFAULT_KIND_MAP: Record<string, LocationKind> = {
  country: 'country',
  admin1: 'admin1',
  state: 'admin1',
  province: 'admin1',
  region: 'admin1',
  admin2: 'admin2',
  county: 'admin2',
  district: 'admin2',
  lga: 'admin2',
  admin3: 'admin3',
  settlement: 'settlement',
  city: 'settlement',
  town: 'settlement',
  village: 'settlement',
  locality: 'settlement',
};

/** Admin type-words appended as surfaces so natural phrasings corroborate. Both orders. */
export const ADMIN_TYPE_WORDS: Record<string, Partial<Record<LocationKind, string[]>>> = {
  ng: { admin1: ['state'], admin2: ['lga'] },
  ro: { admin1: ['judet', 'judetul', 'jud'] },
  hu: { admin1: ['megye'] },
  et: { admin1: ['maakond'] },
  lt: { admin1: ['apskritis'] },
};
const ENGLISH_TYPE_WORDS: Partial<Record<LocationKind, string[]>> = {
  admin1: ['state', 'county', 'province', 'region'],
  admin2: ['county', 'district'],
};

/** Curated alias overrides for places whose preferred public label changed more
 *  recently than the upstream GeoNames display name. Keep these as surfaces only:
 *  the tree and canonical key stay unchanged. */
const RECORD_ALIASES_BY_COUNTRY: Record<string, Record<string, string[]>> = {
  hu: {
    'csongrad megye': ['Csongrád-Csanád megye', 'Csongrád-Csanád county'],
    budapest: ['főváros', 'fővárosi'],
  },
};

/** GeoNames ids (= sourceId) left out of the dataset; see the module doc. */
const EXCLUDED_PLACES_BY_COUNTRY: Record<string, ReadonlySet<string>> = {
  et: new Set(['591076', '794296', '590644']),
};

/** GeoNames ids (= sourceId) kept despite the population floor; see the module doc. */
const INCLUDED_PLACES_BY_COUNTRY: Record<string, ReadonlySet<string>> = {
  ro: new Set(['11002072']),
};

/** Drop a leading/trailing admin type-word token to expose the bare core name
 *  ("Delta State"→"delta", "Csongrád megye"→"csongrad"). Returns a normalized core. */
function stripTypeWord(name: string, words: ReadonlySet<string>): string {
  const toks = normalizeText(name).split(' ').filter(Boolean);
  if (toks.length > 1 && words.has(toks[toks.length - 1])) toks.pop();
  else if (toks.length > 1 && words.has(toks[0])) toks.shift();
  return toks.join(' ');
}

/** Seed common-word collisions per locale (replace with a frequency-derived list). */
export const DEFAULT_COMMON_WORDS: Record<string, ReadonlySet<string>> = {
  ng: new Set(['delta', 'plateau', 'niger']),
};

// ───────────────────────────────────────────────────────────────── enrichment

export interface EnrichConfig {
  columns?: Partial<ColumnMap>;
  kindMap?: Record<string, LocationKind>;
  minPopulationByCountry?: Record<string, number>;
  dominanceRatio?: number;
  commonWords?: Record<string, ReadonlySet<string>>;
  adminTypeWords?: Record<string, Partial<Record<LocationKind, string[]>>>;
  /** Country code → GeoNames ids kept despite the population floor (default: INCLUDED_PLACES_BY_COUNTRY). */
  includedPlaces?: Record<string, ReadonlySet<string>>;
  /** sourceId → canonical key from the previously published dataset; those keys never move or get reused. */
  previousKeys?: ReadonlyMap<string, string>;
}
export interface EnrichReport {
  read: number;
  kept: number;
  prunedSettlements: number;
  orphans: number;
  stopwords: number;
  dominantGroups: number;
  ambiguousGroups: number;
  /** Lower-tier admin seats (county/commune/district) kept despite no reliable
   *  population figure — a data gap, not a verified-empty place. See enrich(). */
  rescuedUnknownPopulationSeats: number;
  /** Same-name rows inside one ADM2 collapsed to a single place for dominance. */
  mergedDuplicates: number;
  /** Same-name, same-parent groups left distinct (different or unknown ADM2): audit these. */
  sameParentDistinct: string[];
  /** GeoNames alternate names dropped because another place in the country owns that exact primary name. */
  aliasSurfacesDropped: number;
  /** Country code → sorted normalized names of pruned settlements that a kept place of another country also carries. */
  homeOwnedNames: Record<string, string[]>;
}

export type HomeOwnedNames = Record<string, string[]>;

function homeOwnedNamesOf(prunedByCountry: Map<string, string[]>, records: LocationRecord[]): HomeOwnedNames {
  const keptPrimary = new Map<string, Set<string>>();
  const placeSurfaces = new Map<string, Set<string>>();
  for (const r of records) {
    const primary = keptPrimary.get(r.countryCode) ?? new Set<string>();
    primary.add(normalizeText(r.name));
    keptPrimary.set(r.countryCode, primary);
    if (r.depth === 0) continue;
    const surfaces = placeSurfaces.get(r.countryCode) ?? new Set<string>();
    for (const s of r.surfaces) surfaces.add(s.text);
    placeSurfaces.set(r.countryCode, surfaces);
  }
  const owned: HomeOwnedNames = {};
  for (const [country, names] of prunedByCountry) {
    const foreign = [...placeSurfaces].filter(([other]) => other !== country).map(([, surfaces]) => surfaces);
    const homonyms = [...new Set(names)]
      .filter((n) => !keptPrimary.get(country)?.has(n))
      .filter((n) => foreign.some((surfaces) => surfaces.has(n)))
      .sort();
    if (homonyms.length) owned[country] = homonyms;
  }
  return owned;
}

interface Interim {
  sourceId: string;
  parentSourceId: string | null;
  name: string;
  kind: LocationKind;
  countryCode: string;
  population: number | null;
  isCapital: boolean;
  isSeat: boolean;
  isLowerSeat: boolean;
  alts: string[];
  lat: number | null;
  lng: number | null;
  geonamesId: string | null;
  admin2Code: string;
  admin2Name: string;
  depth: number;
  key: string;
  parentKey: string | null;
}

const slugify = (s: string): string => normalizeText(s).replace(/\s+/g, '_') || 'x';
const usableSurface = (norm: string): boolean => norm.length >= 3 && !/^\d+$/.test(norm);

export const DEFAULT_MIN_POPULATION = 3000;

/** Per-locale population floors: small countries keep every settlement with a recorded population. */
export const DEFAULT_MIN_POPULATION_BY_COUNTRY: Record<string, number> = { lv: 1, lt: 1, et: 200 };

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function collapseWithinAdmin2(members: Interim[]): Interim[] {
  const best = new Map<string, Interim>();
  const loose: Interim[] = [];
  for (const it of members) {
    if (!it.admin2Code) {
      loose.push(it);
      continue;
    }
    const cur = best.get(it.admin2Code);
    if (!cur) {
      best.set(it.admin2Code, it);
      continue;
    }
    const itPop = it.population ?? 0;
    const curPop = cur.population ?? 0;
    const wins = itPop > curPop || (itPop === curPop && it.sourceId.localeCompare(cur.sourceId, undefined, { numeric: true }) < 0);
    if (wins) best.set(it.admin2Code, it);
  }
  return [...best.values(), ...loose];
}

/** Pure: raw rows → validated, pruned, enriched records + a report. */
export function enrich(raw: RawRow[], cfg: EnrichConfig = {}): { records: LocationRecord[]; report: EnrichReport } {
  const col = { ...DEFAULT_COLUMNS, ...cfg.columns };
  const kindMap = cfg.kindMap ?? DEFAULT_KIND_MAP;
  const minPopByCountry = cfg.minPopulationByCountry ?? DEFAULT_MIN_POPULATION_BY_COUNTRY;
  const ratio = cfg.dominanceRatio ?? 3;
  const typeWords = cfg.adminTypeWords ?? ADMIN_TYPE_WORDS;
  const commonWords = cfg.commonWords ?? DEFAULT_COMMON_WORDS;
  const includedPlaces = cfg.includedPlaces ?? INCLUDED_PLACES_BY_COUNTRY;

  const items: Interim[] = raw
    .map((r) => ({
      sourceId: asStr(r[col.id]),
      parentSourceId: asStr(r[col.parentId]) || null,
      name: asStr(r[col.name]),
      kind: kindMap[normalizeText(asStr(r[col.kind]))] ?? 'settlement',
      countryCode: asStr(r[col.countryCode]).toLowerCase(),
      population: asNum(r[col.population]),
      isCapital: asBool(r[col.isCapital]),
      isSeat: asBool(r[col.isSeat]),
      isLowerSeat: asBool(r[col.isLowerSeat]),
      alts: asList(r[col.alternateNames]),
      lat: asNum(r[col.lat]),
      lng: asNum(r[col.lng]),
      geonamesId: asStr(r[col.geonamesId]) || null,
      admin2Code: asStr(r[col.admin2Code]),
      admin2Name: asStr(r[col.admin2Name]),
      depth: 0,
      key: '',
      parentKey: null,
    }))
    .filter((it) => it.sourceId && it.name)
    .filter((it) => !EXCLUDED_PLACES_BY_COUNTRY[it.countryCode]?.has(it.sourceId));

  const bySource = new Map<string, Interim>(items.map((it) => [it.sourceId, it]));

  // depth via parent walk (cycle-guarded)
  let orphans = 0;
  for (const it of items) {
    let d = 0;
    let cur: Interim | undefined = it;
    const seen = new Set<string>();
    while (cur?.parentSourceId) {
      if (seen.has(cur.sourceId)) break;
      seen.add(cur.sourceId);
      const p = bySource.get(cur.parentSourceId);
      if (!p) {
        orphans++;
        break;
      }
      d++;
      cur = p;
    }
    it.depth = d;
  }

  // prune: keep containers + capital + first-order seat unconditionally, plus a
  // lower-tier seat with unknown population (rescued); settlements by population.
  // See module doc for the rationale.
  const keep = new Set<string>();
  let prunedSettlements = 0;
  const prunedNamesByCountry = new Map<string, string[]>();
  let rescuedUnknownPopulationSeats = 0;
  for (const it of items) {
    const populationUnknown = it.population == null || it.population === 0;
    const rescued = it.isLowerSeat && populationUnknown;
    const included = includedPlaces[it.countryCode]?.has(it.sourceId) ?? false;
    if (CONTAINER_KINDS.has(it.kind) || it.isCapital || it.isSeat || rescued || included || (it.population ?? 0) >= (minPopByCountry[it.countryCode] ?? DEFAULT_MIN_POPULATION)) {
      keep.add(it.sourceId);
      if (rescued && !it.isSeat && !it.isCapital && !CONTAINER_KINDS.has(it.kind)) rescuedUnknownPopulationSeats++;
    } else {
      prunedSettlements++;
      const name = normalizeText(it.name);
      if (usableSurface(name)) pushTo(prunedNamesByCountry, it.countryCode, name);
    }
  }
  for (const id of [...keep]) {
    // re-add ancestors so no chain breaks
    let cur = bySource.get(id);
    while (cur?.parentSourceId) {
      const p = bySource.get(cur.parentSourceId);
      if (!p || keep.has(p.sourceId)) break;
      keep.add(p.sourceId);
      cur = p;
    }
  }
  const kept = items.filter((it) => keep.has(it.sourceId));

  // canonical keys + parent wiring
  const groups = new Map<string, Interim[]>();
  for (const it of kept) pushTo(groups, `${it.countryCode}|${normalizeText(it.name)}`, it);

  const previousKeys = cfg.previousKeys ?? new Map<string, string>();
  const pinned = new Map<string, string>();
  for (const it of kept) {
    const previous = previousKeys.get(it.sourceId);
    if (previous) pinned.set(it.sourceId, previous);
  }

  const used = new Set<string>(previousKeys.values());
  const baseKeyOf = (it: Interim): string => {
    const parent = it.parentSourceId ? bySource.get(it.parentSourceId) : undefined;
    const base =
      CONTAINER_KINDS.has(it.kind) || !parent ? slugify(it.name) : `${slugify(it.name)}_${slugify(parent.name)}`;
    return `location:depth${it.depth}:${base}`;
  };
  const assigned = new Set<string>();
  for (const it of kept) {
    const key = pinned.get(it.sourceId);
    if (!key || assigned.has(key)) continue;
    it.key = key;
    assigned.add(key);
  }
  for (const it of kept) {
    if (it.key) continue;
    const base = baseKeyOf(it);
    const candidates = [base, it.admin2Name && `${base}_${slugify(it.admin2Name)}`, it.geonamesId && `${base}_${it.geonamesId}`, `${base}_${it.sourceId}`];
    const key = candidates.find((c): c is string => !!c && !used.has(c) && !assigned.has(c))!;
    it.key = key;
    assigned.add(key);
  }
  for (const it of kept)
    it.parentKey = it.parentSourceId && keep.has(it.parentSourceId) ? bySource.get(it.parentSourceId)!.key : null;

  // dominance per (country, normalized name)
  const dominantOf = new Set<string>();
  let dominantGroups = 0;
  let ambiguousGroups = 0;
  let mergedDuplicates = 0;
  const sameParentDistinct: string[] = [];
  for (const members of groups.values()) {
    const g = collapseWithinAdmin2(members);
    mergedDuplicates += members.length - g.length;
    const byParent = new Map<string | null, Interim[]>();
    for (const it of g) pushTo(byParent, it.parentKey, it);
    for (const sameParent of byParent.values())
      if (sameParent.length > 1) sameParentDistinct.push(`${sameParent[0].countryCode}|${sameParent[0].name}|${sameParent[0].parentKey}`);
    if (g.length === 1) {
      dominantOf.add(g[0].sourceId);
      continue;
    }
    const s = [...g].sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
    const top = s[0].population ?? 0;
    const second = s[1].population ?? 0;
    if (top > 0 && top >= ratio * second) {
      dominantOf.add(s[0].sourceId);
      dominantGroups++;
    } else ambiguousGroups++;
  }

  const primaryOwners = new Map<string, Set<string>>();
  for (const it of kept) {
    if (it.kind !== 'settlement') continue;
    const k = `${it.countryCode}|${normalizeText(it.name)}`;
    const owners = primaryOwners.get(k);
    if (owners) owners.add(it.sourceId);
    else primaryOwners.set(k, new Set([it.sourceId]));
  }
  const ownedByAnotherPlace = (it: Interim, alias: string): boolean => {
    const owners = primaryOwners.get(`${it.countryCode}|${normalizeText(alias)}`);
    return owners !== undefined && [...owners].some((id) => id !== it.sourceId);
  };

  // surfaces (typed) + stopword + final records
  let stopwords = 0;
  let aliasSurfacesDropped = 0;
  const records: LocationRecord[] = kept
    .map((it) => {
      const seen = new Set<string>();
      const surfaces: Surface[] = [];
      const add = (raw: string, kind: SurfaceKind) => {
        const n = normalizeText(raw);
        if (usableSurface(n) && !seen.has(n)) {
          seen.add(n);
          surfaces.push({ text: n, kind });
        }
      };
      const ctryWords = typeWords[it.countryCode]?.[it.kind] ?? [];
      const engWords = ENGLISH_TYPE_WORDS[it.kind] ?? [];
      const extraAliases = RECORD_ALIASES_BY_COUNTRY[it.countryCode]?.[normalizeText(it.name)] ?? [];
      const core = stripTypeWord(it.name, new Set([...ctryWords, ...engWords])); // "Delta State" -> "delta"
      const appendWords = ctryWords.length ? ctryWords : engWords;
      add(it.name, 'native');
      if (core && core !== normalizeText(it.name)) add(core, 'alt'); // bare core, e.g. "delta"
      for (const a of it.alts) {
        if (it.kind === 'settlement' && !seen.has(normalizeText(a)) && ownedByAnotherPlace(it, a)) {
          aliasSurfacesDropped++;
          continue;
        }
        add(a, 'alt');
      }
      for (const a of extraAliases) add(a, 'alt');
      for (const w of appendWords) {
        add(`${core} ${w}`, 'typeword');
        add(`${w} ${core}`, 'typeword');
      }

      // stopword judged on the CORE (so "Delta State" flags via "delta")
      const stopword = core.length > 0 && !core.includes(' ') && (commonWords[it.countryCode]?.has(core) ?? false);
      if (stopword) stopwords++;
      const prominence = (it.population ?? 0) + (it.isCapital ? 5_000_000 : 0) + (it.isSeat ? 500_000 : 0);
      return {
        key: it.key,
        sourceId: it.sourceId,
        parentKey: it.parentKey,
        name: it.name,
        kind: it.kind,
        depth: it.depth,
        countryCode: it.countryCode,
        population: it.population,
        isCapital: it.isCapital,
        isAdminSeat: it.isSeat,
        prominence,
        dominant: dominantOf.has(it.sourceId),
        surfaces,
        stopword,
        lat: it.lat,
        lng: it.lng,
        geonamesId: it.geonamesId,
      };
    })
    .filter((r) => r.surfaces.length > 0);

  return {
    records,
    report: {
      read: items.length,
      kept: records.length,
      prunedSettlements,
      orphans,
      stopwords,
      dominantGroups,
      ambiguousGroups,
      rescuedUnknownPopulationSeats,
      mergedDuplicates,
      sameParentDistinct,
      aliasSurfacesDropped,
      homeOwnedNames: homeOwnedNamesOf(prunedNamesByCountry, records),
    },
  };
}

// ───────────────────────────────────────────────────── file sink (runtime intermediate)

const JSONL_FILE = 'location-dataset.jsonl';
const META_FILE = 'location-dataset.meta.json';
const HOME_OWNED_FILE = 'home-owned-names.json';

function buildMeta(
  records: LocationRecord[],
  sources: string,
  thresholds: DatasetMeta['thresholds'],
  jsonl: string,
): DatasetMeta {
  const byKind: Record<string, number> = {};
  for (const r of records) byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
  return {
    schemaVersion: DATASET_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    sources,
    thresholds,
    counts: {
      total: records.length,
      byKind,
      surfaces: records.reduce((s, r) => s + r.surfaces.length, 0),
      stopwords: records.filter((r) => r.stopword).length,
      dominant: records.filter((r) => r.dominant).length,
    },
    checksum: createHash('sha256').update(jsonl).digest('hex'),
  };
}

export async function saveFile(
  dir: string,
  records: LocationRecord[],
  sources: string,
  thresholds: DatasetMeta['thresholds'],
  homeOwnedNames: HomeOwnedNames = {},
): Promise<DatasetMeta> {
  await mkdir(dir, { recursive: true });
  const jsonl = `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
  const meta = buildMeta(records, sources, thresholds, jsonl);
  await writeFile(join(dir, JSONL_FILE), jsonl);
  await writeFile(join(dir, META_FILE), JSON.stringify(meta, null, 2));
  await writeFile(join(dir, HOME_OWNED_FILE), `${JSON.stringify(homeOwnedNames, null, 2)}\n`);
  return meta;
}

export async function loadHomeOwnedNames(dir: string): Promise<HomeOwnedNames> {
  return readFile(join(dir, HOME_OWNED_FILE), 'utf8').then(
    (text) => JSON.parse(text) as HomeOwnedNames,
    () => ({}),
  );
}

export async function loadFile(dir: string): Promise<{ records: LocationRecord[]; meta: DatasetMeta }> {
  const [jsonl, metaRaw] = await Promise.all([
    readFile(join(dir, JSONL_FILE), 'utf8'),
    readFile(join(dir, META_FILE), 'utf8'),
  ]);
  const meta = JSON.parse(metaRaw) as DatasetMeta;
  if (meta.schemaVersion !== DATASET_SCHEMA_VERSION)
    throw new Error(`dataset schema ${meta.schemaVersion} != ${DATASET_SCHEMA_VERSION}`);
  if (createHash('sha256').update(jsonl).digest('hex') !== meta.checksum) throw new Error('dataset checksum mismatch');
  return {
    records: jsonl
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as LocationRecord),
    meta,
  };
}

export interface Issue {
  key: string;
  problem: string;
}
export function validate(records: LocationRecord[]): Issue[] {
  const issues: Issue[] = [];
  const byKey = new Map<string, LocationRecord>();
  for (const r of records) {
    if (byKey.has(r.key)) issues.push({ key: r.key, problem: 'duplicate key' });
    byKey.set(r.key, r);
  }
  for (const r of records) {
    if (!r.countryCode) issues.push({ key: r.key, problem: 'missing countryCode' });
    if (!r.surfaces.length) issues.push({ key: r.key, problem: 'no surfaces' });
    if (r.parentKey) {
      const p = byKey.get(r.parentKey);
      if (!p) issues.push({ key: r.key, problem: `parentKey ${r.parentKey} not found` });
      else if (p.depth !== r.depth - 1)
        issues.push({ key: r.key, problem: `depth ${r.depth} != parent.depth+1 (${p.depth})` });
    } else if (r.kind !== 'country') issues.push({ key: r.key, problem: 'non-country has no parent' });
  }
  return issues;
}

export function keyStabilityIssues(previous: LocationRecord[], next: LocationRecord[]): Issue[] {
  const nextByKey = new Map(next.map((r) => [r.key, r]));
  const issues: Issue[] = [];
  for (const old of previous) {
    const now = nextByKey.get(old.key);
    if (now && now.sourceId !== old.sourceId) issues.push({ key: old.key, problem: `key moved from source ${old.sourceId} to ${now.sourceId}` });
  }
  return issues;
}

export function lostDominance(previous: LocationRecord[], next: LocationRecord[]): string[] {
  const nextBySource = new Map(next.map((r) => [r.sourceId, r]));
  return previous.filter((r) => r.dominant && nextBySource.get(r.sourceId)?.dominant === false).map((r) => r.key);
}

export function previousKeyMap(previous: LocationRecord[]): Map<string, string> {
  return new Map(previous.map((r) => [r.sourceId, r.key]));
}

// ───────────────────────────────────────────────────────────── MySQL sink (store)

export interface MysqlSink {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function connect(cfg: MysqlSink): Promise<any> {
  const spec = 'mysql2/promise';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mysql: any = await import(spec).catch(() => {
    throw new Error('mysql2 not installed — run: npm i mysql2');
  });
  return mysql.createConnection({
    host: cfg.host ?? process.env.MYSQL_HOST ?? 'localhost',
    port: cfg.port ?? Number(process.env.MYSQL_PORT ?? 3306),
    user: cfg.user ?? process.env.MYSQL_USER ?? 'root',
    password: cfg.password ?? process.env.MYSQL_PASSWORD ?? 'root',
    database: cfg.database ?? process.env.MYSQL_DATABASE ?? 'location_search_engine',
    multipleStatements: true,
  });
}

const DDL = `
CREATE TABLE IF NOT EXISTS place (
  \`key\` VARCHAR(191) PRIMARY KEY,
  source_id VARCHAR(64), parent_key VARCHAR(191) NULL,
  name VARCHAR(255) NOT NULL, kind VARCHAR(16) NOT NULL, depth TINYINT NOT NULL,
  country_code VARCHAR(8) NOT NULL, population INT NULL,
  is_capital TINYINT(1) NOT NULL DEFAULT 0, is_admin_seat TINYINT(1) NOT NULL DEFAULT 0,
  prominence BIGINT NOT NULL DEFAULT 0, dominant TINYINT(1) NOT NULL DEFAULT 0, stopword TINYINT(1) NOT NULL DEFAULT 0,
  lat DOUBLE NULL, lng DOUBLE NULL, geonames_id VARCHAR(32) NULL,
  INDEX idx_country (country_code), INDEX idx_parent (parent_key), INDEX idx_kind (kind)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS place_surface (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  place_key VARCHAR(191) NOT NULL, surface VARCHAR(191) COLLATE utf8mb4_bin NOT NULL, surface_kind VARCHAR(16) NOT NULL,
  INDEX idx_surface (surface), INDEX idx_place (place_key),
  UNIQUE KEY uq_place_surface (place_key, surface)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS build_run (
  id BIGINT AUTO_INCREMENT PRIMARY KEY, created_at DATETIME NOT NULL,
  sources TEXT, thresholds TEXT, counts TEXT, checksum CHAR(64)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`;

/** Create the schema, upsert rows by natural key (never deletes), and record a build_run. */
export async function writeMysql(cfg: MysqlSink, records: LocationRecord[], meta: DatasetMeta): Promise<void> {
  const conn = await connect(cfg);
  try {
    await conn.query(DDL);
    const [[hasUnique]] = await conn.query(
      "SELECT COUNT(*) n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'place_surface' AND index_name = 'uq_place_surface'",
    );
    if (!hasUnique.n) {
      await conn.query('ALTER TABLE place_surface MODIFY surface VARCHAR(191) COLLATE utf8mb4_bin NOT NULL');
      await conn.query('ALTER TABLE place_surface ADD UNIQUE KEY uq_place_surface (place_key, surface)');
    }
    const chunk = 1000;
    const placeRows = records.map((r) => [
      r.key,
      r.sourceId,
      r.parentKey,
      r.name,
      r.kind,
      r.depth,
      r.countryCode,
      r.population,
      r.isCapital ? 1 : 0,
      r.isAdminSeat ? 1 : 0,
      r.prominence,
      r.dominant ? 1 : 0,
      r.stopword ? 1 : 0,
      r.lat,
      r.lng,
      r.geonamesId,
    ]);
    for (let i = 0; i < placeRows.length; i += chunk) {
      await conn.query(
        'INSERT INTO place (`key`,source_id,parent_key,name,kind,depth,country_code,population,is_capital,is_admin_seat,prominence,dominant,stopword,lat,lng,geonames_id) VALUES ? ' +
          'ON DUPLICATE KEY UPDATE source_id=VALUES(source_id),parent_key=VALUES(parent_key),name=VALUES(name),kind=VALUES(kind),depth=VALUES(depth),country_code=VALUES(country_code),population=VALUES(population),is_capital=VALUES(is_capital),is_admin_seat=VALUES(is_admin_seat),prominence=VALUES(prominence),dominant=VALUES(dominant),stopword=VALUES(stopword),lat=VALUES(lat),lng=VALUES(lng),geonames_id=VALUES(geonames_id)',
        [placeRows.slice(i, i + chunk)],
      );
    }
    const surfRows = records.flatMap((r) => r.surfaces.map((s) => [r.key, s.text, s.kind]));
    for (let i = 0; i < surfRows.length; i += chunk) {
      await conn.query('INSERT INTO place_surface (place_key,surface,surface_kind) VALUES ? ON DUPLICATE KEY UPDATE surface_kind=VALUES(surface_kind)', [
        surfRows.slice(i, i + chunk),
      ]);
    }
    await conn.query('INSERT INTO build_run (created_at,sources,thresholds,counts,checksum) VALUES (NOW(),?,?,?,?)', [
      meta.sources,
      JSON.stringify(meta.thresholds),
      JSON.stringify(meta.counts),
      meta.checksum,
    ]);
  } finally {
    await conn.end();
  }
}

export async function statsMysql(cfg: MysqlSink): Promise<void> {
  const conn = await connect(cfg);
  try {
    const [[pc]] = await conn.query('SELECT COUNT(*) n FROM place');
    const [[sc]] = await conn.query('SELECT COUNT(*) n FROM place_surface');
    const [byKind] = await conn.query('SELECT kind, COUNT(*) n FROM place GROUP BY kind ORDER BY n DESC');
    const [byCountry] = await conn.query(
      'SELECT country_code, COUNT(*) n, SUM(dominant) dom, SUM(stopword) stop FROM place GROUP BY country_code',
    );
    const [[run]] = await conn.query('SELECT created_at, checksum FROM build_run ORDER BY id DESC LIMIT 1');
    console.log(`place ${pc.n} · place_surface ${sc.n}`);
    console.log(`by kind: ${byKind.map((r: RawRow) => `${r.kind}=${r.n}`).join(' ')}`);
    console.log(
      `by country: ${byCountry.map((r: RawRow) => `${r.country_code}(${r.n}, dom ${r.dom}, stop ${r.stop})`).join(' ')}`,
    );
    if (run) console.log(`last build ${run.created_at} · checksum ${String(run.checksum).slice(0, 12)}…`);
  } finally {
    await conn.end();
  }
}

// ─────────────────────────────────────────────────────────────────────── CLI

const INPUTS_FILE = 'SOURCES.json';
export const COUNTRY_INFO_FILE = 'countryInfo.txt';

interface BuildOptions {
  geonamesDir: string;
  altnamesPath: string | undefined;
  thresholds: DatasetMeta['thresholds'];
  previousKeys?: ReadonlyMap<string, string>;
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function inputFilePaths(geonamesDir: string, altnamesPath: string | undefined): string[] {
  const dumps = DEFAULT_GEONAMES.map((g) => join(geonamesDir, g.file));
  const withCountryInfo = [...dumps, join(geonamesDir, COUNTRY_INFO_FILE)];
  return altnamesPath ? [...withCountryInfo, altnamesPath] : withCountryInfo;
}

async function hashInputs(geonamesDir: string, altnamesPath: string | undefined): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  for (const path of inputFilePaths(geonamesDir, altnamesPath)) {
    hashes[basename(path)] = await sha256File(path);
  }
  return hashes;
}

async function writeInputs(geonamesDir: string, altnamesPath: string | undefined): Promise<void> {
  const files = await hashInputs(geonamesDir, altnamesPath);
  const doc = { downloadedAt: new Date().toISOString(), source: 'https://download.geonames.org/export/dump/', files };
  await writeFile(join(geonamesDir, INPUTS_FILE), `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`✓ wrote ${join(geonamesDir, INPUTS_FILE)} (${Object.keys(files).length} files)`);
}

async function verifyInputs(geonamesDir: string, altnamesPath: string | undefined): Promise<string[]> {
  const recorded = JSON.parse(await readFile(join(geonamesDir, INPUTS_FILE), 'utf8')).files as Record<string, string>;
  const actual = await hashInputs(geonamesDir, altnamesPath);
  return Object.keys(actual).filter((name) => recorded[name] !== actual[name]);
}

function appendCountryAliases(rows: RawRow[], countries: CountryDef[]): void {
  const byBucket = new Map(countries.map((c) => [gazetteerCountryBucket(c.code), c]));
  for (const row of rows) {
    if (row.type !== 'country') continue;
    const country = byBucket.get(asStr(row.country_code));
    if (!country) continue;
    const existing: string[] = JSON.parse(asStr(row.alternate_names) || '[]');
    row.alternate_names = JSON.stringify([...new Set([...existing, country.name, ...(country.aliases ?? [])])]);
  }
}

function placeSurfaces(rows: RawRow[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const row of rows) {
    if (row.type === 'country') continue;
    const alternates: string[] = JSON.parse(asStr(row.alternate_names) || '[]');
    for (const surface of new Set([asStr(row.name), ...alternates].map(normalizeText))) {
      const places = out.get(surface) ?? [];
      places.push(`${asStr(row.name)} [${asStr(row.country_code)}]`);
      out.set(surface, places);
    }
  }
  return out;
}

async function buildRecords(opts: BuildOptions): Promise<{ records: LocationRecord[]; report: EnrichReport }> {
  const hierarchyRows = await readGeonames(opts.geonamesDir);
  const info = parseCountryInfo(await readFile(join(opts.geonamesDir, COUNTRY_INFO_FILE), 'utf8'));
  const altNames = opts.altnamesPath ? await loadCountryAltNames(opts.altnamesPath, info) : new Map<string, string[]>();
  const { countries, report: countryReport } = mergeCountries(info, altNames, DEFAULT_EUROPEAN_COUNTRIES);
  const hierarchyCodes = new Set(DEFAULT_GEONAMES.map((g) => g.iso.toLowerCase()));
  const hierarchyLocales = new Set(DEFAULT_GEONAMES.map((g) => g.locale));
  const syntheticCountries = countries
    .filter((c) => !hierarchyCodes.has(c.code))
    .map((c) => (hierarchyLocales.has(c.code) ? { ...c, code: `${c.code}_iso` } : c));
  appendCountryAliases(hierarchyRows, countries.filter((c) => hierarchyCodes.has(c.code)));

  const raw = [...hierarchyRows, ...europeanCountryRows(syntheticCountries)];
  if (opts.altnamesPath) {
    const altMap = await loadAlternateNames(opts.altnamesPath, raw);
    const hit = applyAlternateNames(raw, altMap);
    console.log(`alt-names: language-filtered exonyms attached to ${hit} places (from ${opts.altnamesPath})`);
  }

  console.log(`countries: ${countries.length} generated, ${countryReport.dropped.length} shared surfaces dropped`);
  for (const d of countryReport.dropped) console.log(`  dropped ${d.surface}: ${d.isos.join(',')}`);
  const collisions = reportCollisions(countries, placeSurfaces(raw));
  console.log(`country/place surface collisions: ${collisions.length}`);
  for (const line of collisions) console.log(`  ${line}`);
  return enrich(raw, { ...opts.thresholds, previousKeys: opts.previousKeys });
}

function jsonlOf(records: LocationRecord[]): string {
  return `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
}

function datasetSources(): string {
  return `geonames:${DEFAULT_GEONAMES.map((g) => g.iso).join(',')}+countryInfo`;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'geonames-dir': { type: 'string' },
      altnames: { type: 'string' },
      mysql: { type: 'boolean', default: false },
      database: { type: 'string', default: 'location_search_engine' },
      file: { type: 'string' },
      previous: { type: 'string' },
      'dominance-ratio': { type: 'string', default: '3' },
    },
  });
  const cmd = positionals[0] ?? 'build';
  const thresholds = { minPopulationByCountry: DEFAULT_MIN_POPULATION_BY_COUNTRY, dominanceRatio: Number(values['dominance-ratio']) };

  if (cmd === 'inputs') {
    const geonamesDir = values['geonames-dir'];
    if (!geonamesDir) throw new Error('inputs requires --geonames-dir <dir>');
    const action = positionals[1];
    if (action === 'write') return writeInputs(geonamesDir, values.altnames);
    if (action === 'verify') {
      const changed = await verifyInputs(geonamesDir, values.altnames);
      console.log(changed.length ? `⚠ inputs differ from ${INPUTS_FILE}: ${changed.join(', ')}` : `✓ inputs match ${INPUTS_FILE}`);
      if (changed.length) process.exitCode = 1;
      return;
    }
    throw new Error('inputs requires an action: write | verify');
  }

  if (cmd === 'build' || cmd === 'check') {
    const geonamesDir = values['geonames-dir'];
    if (!geonamesDir) throw new Error(`${cmd} requires --geonames-dir <dir with the DEFAULT_GEONAMES country dumps>`);
    if (!values.file) throw new Error(`${cmd} requires --file <dataset dir>`);
    const changed = await verifyInputs(geonamesDir, values.altnames).catch(() => null);
    if (changed === null) console.log(`⚠ no ${INPUTS_FILE} in ${geonamesDir}; input provenance unverified (run: inputs write)`);
    else if (changed.length) console.log(`⚠ inputs differ from ${INPUTS_FILE}: ${changed.join(', ')}`);

    const previous = await loadFile(values.previous ?? values.file).then((d) => d.records, () => []);
    console.log(`Importing GeoNames from ${geonamesDir} → enrich (Jobs profile); pinning ${previous.length} previous keys …`);
    const { records, report } = await buildRecords({ geonamesDir, altnamesPath: values.altnames, thresholds, previousKeys: previousKeyMap(previous) });
    const moved = keyStabilityIssues(previous, records);
    if (moved.length) {
      console.log(`✗ ${moved.length} existing keys now point to a different place (first 10): ${JSON.stringify(moved.slice(0, 10))}`);
      process.exitCode = 1;
      return;
    }
    const jsonl = jsonlOf(records);

    if (cmd === 'check') {
      const committed = (await loadFile(values.file)).meta.checksum;
      const rebuilt = createHash('sha256').update(jsonl).digest('hex');
      console.log(rebuilt === committed ? `✓ rebuild matches committed dataset (${rebuilt.slice(0, 12)}…)` : `✗ rebuild ${rebuilt.slice(0, 12)}… != committed ${committed.slice(0, 12)}…`);
      if (rebuilt !== committed) process.exitCode = 1;
      return;
    }

    const meta = buildMeta(records, datasetSources(), thresholds, jsonl);
    const lost = lostDominance(previous, records);
    console.log(`previously dominant places that are no longer dominant (audit): ${lost.length}`);
    for (const k of lost) console.log(`  lost dominance: ${k}`);
    console.log(
      `read ${report.read} · kept ${report.kept} · pruned ${report.prunedSettlements} · orphans ${report.orphans} · rescued (unknown-population admin seats) ${report.rescuedUnknownPopulationSeats}`,
    );
    console.log(
      `surfaces ${meta.counts.surfaces} · stopwords ${report.stopwords} · dominant groups ${report.dominantGroups} · still-ambiguous ${report.ambiguousGroups}`,
    );
    console.log(`same-name rows merged within one ADM2: ${report.mergedDuplicates} · same-name same-parent groups kept distinct (audit): ${report.sameParentDistinct.length}`);
    for (const g of report.sameParentDistinct) console.log(`  distinct: ${g}`);
    console.log(`alias surfaces dropped (owned as primary name by another place): ${report.aliasSurfacesDropped}`);
    console.log(`home-owned names: ${JSON.stringify(Object.fromEntries(Object.entries(report.homeOwnedNames).map(([c, n]) => [c, n.length])))}`);
    console.log(`by kind: ${JSON.stringify(meta.counts.byKind)}`);
    const issues = validate(records);
    console.log(
      issues.length
        ? `⚠ ${issues.length} validation issues (first 10): ${JSON.stringify(issues.slice(0, 10))}`
        : '✓ validation clean',
    );
    await saveFile(values.file, records, meta.sources, thresholds, report.homeOwnedNames);
    console.log(`✓ exported JSONL → ${values.file}/`);
    if (values.mysql) {
      await writeMysql({ database: values.database }, records, meta);
      console.log(`✓ wrote MySQL ${values.database} (place + place_surface + build_run)`);
    }
    return;
  }
  if (cmd === 'stats') {
    await statsMysql({ database: values.database });
    return;
  }
  if (cmd === 'validate') {
    if (!values.file) throw new Error('validate requires --file <dir>');
    const { records } = await loadFile(values.file);
    const issues = validate(records);
    console.log(
      issues.length
        ? `⚠ ${issues.length} issues:\n${JSON.stringify(issues.slice(0, 20), null, 2)}`
        : `✓ ${records.length} records valid`,
    );
    return;
  }
  console.error(`unknown command: ${cmd} (build | check | inputs | validate | stats)`);
  process.exit(1);
}

const invokedDirectly = process.argv[1] != null && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly)
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
