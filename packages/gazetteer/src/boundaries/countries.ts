/**
 * Per-country boundary build configuration. Adding a country is one entry here:
 * the Geofabrik extract path, and for each OSM `admin_level` we want adjacency for,
 * the gazetteer depth it corresponds to. Everything else (download, filter, parse,
 * adjacency, join, report) is country-agnostic and lives in the build pipeline.
 *
 * `depth` is the gazetteer depth of the places the units are joined to, so it must
 * match the country's own tree (RO: 1 = county). `isoPrefix` drops units of
 * neighbouring countries that the extract also contains (a country's extract
 * includes the border relations of the countries next door). `nameTags` lists the OSM
 * tags whose values are tried, in order, against place surfaces when joining.
 *
 * `unitOverrides` pins an OSM unit `name` to a place key where the official OSM name
 * is not among the place's surfaces. It is the only place join exceptions live, so
 * a rebuild reproduces them.
 *
 * `unitTier` describes the municipal tier (communes) for countries whose depth-2
 * places stand for an admin unit. Its units are joined to places by geometry (a
 * place point inside the unit polygon), never by name, because unit names repeat
 * across counties (see boundaries/communes.ts). It is built in addition to `levels`.
 *
 * Adjacency is exact where OSM topology shares boundary ways between same-level
 * relations; units whose relations share no way come out isolated and are reported,
 * not guessed.
 */

export interface BoundaryLevel {
  osmAdminLevel: number;
  depth: number;
  isoPrefix?: string;
}

export interface UnitTier {
  osmAdminLevel: number;
  depth: number;
}

export interface BoundaryCountry {
  code: string;
  geofabrikPath: string;
  levels: BoundaryLevel[];
  unitTier?: UnitTier;
  nameTags: string[];
  unitOverrides: Record<string, string>;
}

const BASE_NAME_TAGS = ['name', 'name:en', 'official_name', 'alt_name'];

function country(
  code: string,
  geofabrikPath: string,
  localeTags: string[],
  levels: BoundaryLevel[],
  unitOverrides: Record<string, string> = {},
  unitTier?: UnitTier,
): BoundaryCountry {
  return {
    code,
    geofabrikPath,
    levels,
    nameTags: [...BASE_NAME_TAGS, ...localeTags],
    unitOverrides,
    ...(unitTier && { unitTier }),
  };
}

export const BOUNDARY_COUNTRIES: Record<string, BoundaryCountry> = {
  ro: country('ro', 'europe/romania', ['name:ro'], [{ osmAdminLevel: 4, depth: 1, isoPrefix: 'RO-' }], {}, { osmAdminLevel: 8, depth: 2 }),
  hu: country('hu', 'europe/hungary', ['name:hu'], [{ osmAdminLevel: 6, depth: 1, isoPrefix: 'HU-' }], {}, {
    osmAdminLevel: 8,
    depth: 2,
  }),
  ng: country('ng', 'africa/nigeria', [], [{ osmAdminLevel: 4, depth: 1, isoPrefix: 'NG-' }]),
  et: country('et', 'europe/estonia', ['name:et'], [{ osmAdminLevel: 6, depth: 1, isoPrefix: 'EE-' }], {}, {
    osmAdminLevel: 7,
    depth: 2,
  }),
  lv: country(
    'lv',
    'europe/latvia',
    ['name:lv'],
    [{ osmAdminLevel: 5, depth: 1, isoPrefix: 'LV-' }],
    { 'Valmieras novads': 'location:depth1:valmiera' },
    { osmAdminLevel: 5, depth: 2 },
  ),
  lt: country(
    'lt',
    'europe/lithuania',
    ['name:lt'],
    [{ osmAdminLevel: 4, depth: 1, isoPrefix: 'LT-' }],
    { 'Panevėžio apskritis': 'location:depth1:panevezys' },
    { osmAdminLevel: 5, depth: 2 },
  ),
};

export function boundaryCountry(code: string): BoundaryCountry {
  const found = BOUNDARY_COUNTRIES[code.toLowerCase()];
  if (!found) throw new Error(`No boundary config for "${code}". Known: ${Object.keys(BOUNDARY_COUNTRIES).join(', ')}`);
  return found;
}
