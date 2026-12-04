/**
 * Intended aliases and subdivision rules must resolve from the committed gazetteer.gzb
 * (the production runtime), not from legacy GazetteerIndex tables. A failure means an
 * alias lives only in patterns.ts and needs to move into RECORD_ALIASES_BY_COUNTRY
 * (location-store.ts) followed by `npm run build:dataset && npm run pack`.
 */
import { describe, expect, it } from 'vitest';
import { openGazetteerSync } from '../src/gazetteer-bin.ts';
import { LOCALE_PATTERNS } from '../src/patterns.ts';

const resolver = openGazetteerSync();
const keysOf = (text: string, country: string): string[] =>
  resolver!.resolve([{ text, source: 'text' }], undefined, country).map((t) => t.canonicalKey);

describe('committed .gzb honours intended aliases', () => {
  it('opens the packed binary', () => {
    expect(resolver).toBeDefined();
  });

  const exonymCases = LOCALE_PATTERNS.flatMap((l) =>
    Object.entries(l.exonyms ?? {}).map(([exonym, key]) => [l.language, exonym, key] as const),
  );

  it.each(exonymCases)('%s: exonym %s resolves to %s', (language, exonym, key) => {
    expect(keysOf(exonym, language)).toContain(key);
  });

  it('hu: district identifier and főváros resolve to Budapest', () => {
    const budapest = 'location:depth2:budapest_budapest';
    expect(keysOf('XIII. kerület', 'hu')).toContain(budapest);
    expect(keysOf('főváros', 'hu')).toContain(budapest);
  });
});
