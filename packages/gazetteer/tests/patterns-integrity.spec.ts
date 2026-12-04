/**
 * Every dataset reference inside src/patterns.ts (exonym targets, subdivision parents,
 * major-city parent slugs) must resolve against the committed dataset. These references
 * are keyed by GeoNames-derived slugs, so a rebuild or a GeoNames refresh can silently
 * orphan them; this test fails loudly instead.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATA_DIR } from '../src/gazetteer-bin.ts';
import { loadFile, type LocationRecord } from '../src/location-store.ts';
import { normalizeText } from '../src/normalize.ts';
import { LOCALE_PATTERNS } from '../src/patterns.ts';

const { records } = await loadFile(join(DATA_DIR, 'location'));
const byKey = new Map<string, LocationRecord>(records.map((r) => [r.key, r]));
const slugOf = (key: string): string => key.slice(key.lastIndexOf(':') + 1);

describe.each(LOCALE_PATTERNS.map((l) => [l.language, l] as const))('patterns reference real dataset nodes: %s', (language, locale) => {
  it('exonym targets exist and belong to the locale country', () => {
    for (const [exonym, key] of Object.entries(locale.exonyms ?? {})) {
      const place = byKey.get(key);
      expect(place, `exonym "${exonym}" -> ${key}`).toBeDefined();
      expect(place?.countryCode, `exonym "${exonym}" country`).toBe(language);
    }
  });

  it('subdivision parents exist and belong to the locale country', () => {
    for (const sub of locale.subdivisions ?? []) {
      const place = byKey.get(sub.parentKey);
      expect(place, `subdivision ${String(sub.re)} -> ${sub.parentKey}`).toBeDefined();
      expect(place?.countryCode).toBe(language);
    }
  });

  it('every major city exists in the dataset under the named parent slug', () => {
    const inCountry = records.filter((r) => r.countryCode === language);
    for (const [city, parentSlug] of Object.entries(locale.majorCities)) {
      const candidates = inCountry.filter((r) => r.surfaces.some((s) => normalizeText(s.text) === normalizeText(city)));
      const underParent = candidates.some((r) => r.parentKey !== null && slugOf(r.parentKey) === parentSlug);
      expect(underParent, `major city "${city}" under parent slug "${parentSlug}"`).toBe(true);
    }
  });
});
