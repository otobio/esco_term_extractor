/**
 * Intended aliases (tests/fixtures/aliases.json) must resolve from the committed gazetteer.gzb
 * (the production runtime), not from legacy GazetteerIndex tables. A failure means an
 * alias is missing from the dataset: add it to RECORD_ALIASES_BY_COUNTRY
 * (location-store.ts) and run `npm run build:dataset && npm run pack`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openGazetteerSync } from '../src/gazetteer-bin.ts';

const aliases: { country: string; text: string; key: string }[] = JSON.parse(
  readFileSync(new URL('./fixtures/aliases.json', import.meta.url), 'utf8'),
);
const resolver = openGazetteerSync();
const keysOf = (text: string, country: string): string[] =>
  resolver!.resolve([{ text, source: 'text' }], undefined, country).map((t) => t.canonicalKey);

describe('committed .gzb honours intended aliases', () => {
  it('opens the packed binary', () => {
    expect(resolver).toBeDefined();
  });

  it.each(aliases)('$country: "$text" resolves to $key', ({ country, text, key }) => {
    expect(keysOf(text, country)).toContain(key);
  });
});
