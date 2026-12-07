/**
 * countries.ts — generates the country list from GeoNames countryInfo.txt plus the
 * alternateNamesV2 dump, merged under the code-owned override list.
 *
 * Rules: override name wins and override aliases are always kept; generated surfaces
 * are Latin-script, non-historic, non-colloquial, at least MIN_SURFACE_LENGTH normalized characters, and
 * come from a language in BASE_LANGUAGES, the untagged set, or the country's own
 * languages. A generated surface owned by two countries is dropped for both and
 * reported, unless an override claims it, in which case only the override keeps it.
 * EXCLUDED_SURFACES lists generated names that are ordinary words in the supported
 * languages (island = Icelandic for Iceland, chosen = Korean Chosen, mien = Myanmar) and
 * would fire as false countries in prose; the country name itself and overrides are never
 * excluded.
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { CountryDef } from './location-store.js';
import { isLatinName, normalizeText } from './normalize.js';

export interface CountryInfoRow {
  iso: string;
  name: string;
  geonameId: string;
  languages: string[];
}

export interface DroppedSurface {
  surface: string;
  isos: string[];
}

export interface MergeReport {
  dropped: DroppedSurface[];
}

const MIN_SURFACE_LENGTH = 4;
const BASE_LANGUAGES = ['en', 'ro', 'hu', 'et', 'lv', 'lt', ''];
export const EXCLUDED_SURFACES: ReadonlySet<string> = new Set(['island', 'chosen', 'mien']);
const COLLOQUIAL_COLUMN = 6;
const HISTORIC_COLUMN = 7;

const isUsableSurface = (name: string): boolean =>
  isLatinName(name) && normalizeText(name).length >= MIN_SURFACE_LENGTH;

const primaryLanguage = (tag: string): string => tag.split('-')[0] ?? '';

export function parseCountryInfo(text: string): CountryInfoRow[] {
  const rows: CountryInfoRow[] = [];
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const cols = line.split('\t');
    const languages = (cols[15] ?? '').split(',').map(primaryLanguage).filter(Boolean);
    rows.push({ iso: cols[0] ?? '', name: cols[4] ?? '', geonameId: cols[16] ?? '', languages });
  }
  return rows;
}

export async function loadCountryAltNames(
  altNamesPath: string,
  info: CountryInfoRow[],
): Promise<Map<string, string[]>> {
  const byGeonameId = new Map<string, { iso: string; allowed: Set<string> }>();
  for (const row of info) {
    byGeonameId.set(row.geonameId, { iso: row.iso.toLowerCase(), allowed: new Set([...BASE_LANGUAGES, ...row.languages]) });
  }
  const out = new Map<string, string[]>();
  const lines = createInterface({ input: createReadStream(altNamesPath, 'utf8'), crlfDelay: Infinity });
  for await (const line of lines) {
    const cols = line.split('\t');
    const country = byGeonameId.get(cols[1] ?? '');
    if (!country) continue;
    const name = cols[3] ?? '';
    if (!country.allowed.has(cols[2] ?? '')) continue;
    if (cols[HISTORIC_COLUMN] === '1' || cols[COLLOQUIAL_COLUMN] === '1') continue;
    if (!isUsableSurface(name)) continue;
    const names = out.get(country.iso) ?? [];
    if (!names.includes(name)) names.push(name);
    out.set(country.iso, names);
  }
  return out;
}

export function mergeCountries(
  info: CountryInfoRow[],
  altNames: Map<string, string[]>,
  overrides: CountryDef[],
  excluded: ReadonlySet<string> = EXCLUDED_SURFACES,
): { countries: CountryDef[]; report: MergeReport } {
  const overrideByCode = new Map(overrides.map((o) => [o.code, o]));

  const claimed = new Set<string>();
  for (const o of overrides) {
    for (const surface of [o.name, ...(o.aliases ?? [])]) claimed.add(normalizeText(surface));
  }

  const generated = new Map<string, { name: string; surfaces: string[] }>();
  const owners = new Map<string, Set<string>>();
  for (const row of info) {
    const code = row.iso.toLowerCase();
    const surfaces = [row.name, ...(altNames.get(code) ?? [])].filter(isUsableSurface);
    generated.set(code, { name: row.name, surfaces });
    for (const surface of surfaces) {
      const key = normalizeText(surface);
      const set = owners.get(key) ?? new Set<string>();
      set.add(code);
      owners.set(key, set);
    }
  }

  const dropped: DroppedSurface[] = [];
  for (const [surface, isos] of owners) {
    if (isos.size > 1 && !claimed.has(surface)) dropped.push({ surface, isos: [...isos].sort() });
  }
  const droppedKeys = new Set(dropped.map((d) => d.surface));

  const countries: CountryDef[] = [];
  for (const [code, gen] of generated) {
    const override = overrideByCode.get(code);
    const name = override?.name ?? gen.name;
    const nameKey = normalizeText(name);
    const keptGenerated = gen.surfaces.filter((s) => {
      const key = normalizeText(s);
      return !droppedKeys.has(key) && !claimed.has(key) && !excluded.has(key);
    });
    const aliases: string[] = [];
    const seen = new Set([nameKey]);
    for (const surface of [...keptGenerated, ...(override?.aliases ?? []), gen.name]) {
      const key = normalizeText(surface);
      if (seen.has(key)) continue;
      seen.add(key);
      aliases.push(surface);
    }
    countries.push({ code, name, aliases });
  }

  for (const o of overrides) {
    if (!generated.has(o.code)) countries.push({ code: o.code, name: o.name, aliases: o.aliases ?? [] });
  }
  return { countries, report: { dropped } };
}

export function reportCollisions(countries: CountryDef[], existing: Map<string, string[]>): string[] {
  const lines: string[] = [];
  for (const country of countries) {
    const surfaces = new Set([country.name, ...(country.aliases ?? [])].map(normalizeText));
    for (const surface of surfaces) {
      const places = existing.get(surface);
      if (places?.length) lines.push(`${surface} (${country.code.toUpperCase()}) ~ ${places.join(', ')}`);
    }
  }
  return lines;
}
