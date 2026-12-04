/**
 * Hungarian lingua-franca cues against the committed gazetteer binary: "főváros" /
 * "fővárosi" are build-time aliases of Budapest, and the HU `kerület` subdivision rule
 * points at Budapest only when a district identifier (Roman I–XXIII or dotted 1–23)
 * starts the clause and directly precedes the noun. The generic clause splitter
 * separates "III." from "kerület"; the resolver rejoins an adjacent bare-ordinal clause.
 * Known ceiling: a comma-separated "Miskolc, 1. kerület" still yields Budapest.
 */
import { describe, expect, it } from 'vitest';
import { openGazetteerSync } from '../src/gazetteer-bin.ts';
import { splitClauses, splitLocationClauses } from '../src/tokenizer.ts';

const resolver = openGazetteerSync();
const BUDAPEST = 'location:depth2:budapest_budapest';
const keysOf = (text: string): string[] =>
  resolver!.resolve(splitLocationClauses(text, 'text'), undefined, 'hu').map((t) => t.canonicalKey);
const keysViaGenericSplit = (text: string): string[] =>
  resolver!.resolve(splitClauses(text, 'text'), undefined, 'hu').map((t) => t.canonicalKey);

const MATCH = [
  'I. kerület',
  'III. kerület',
  'V. kerület',
  'XIII. kerület',
  'XXIII. kerület',
  '3. kerület',
  '13. kerület',
  '23. kerület',
  'XIII.kerület',
  'xiii. kerület',
  'XIII. kerulet',
  'XIII. kerület, iroda',
];
const REJECT = [
  'Miskolc 1. kerület',
  'kerület',
  'kerületi vezető',
  'XXIV. kerület',
  '0. kerület',
  '24. kerület',
  '13 kerület',
  'Iroda XIII. kerület',
  'Debrecen irodai munka',
  'capital city office',
];

describe('hu lingua-franca', () => {
  it.each(['főváros', 'fővárosi iroda', ...MATCH])('%s -> Budapest', (text) => {
    expect(keysOf(text)).toContain(BUDAPEST);
  });

  it('Budapest XIII. kerület resolves to the dataset district under Budapest', () => {
    expect(keysOf('Budapest XIII. kerület')).toContain('location:depth1:budapest');
  });

  it.each(REJECT)('%s -> no Budapest', (text) => {
    expect(keysOf(text)).not.toContain(BUDAPEST);
  });
});

describe('hu district via generic clause splitter', () => {
  it.each(['III. kerület', 'XIII. kerület', '13. kerület', 'Budapest, XXIII. kerület'])('%s -> Budapest', (text) => {
    expect(keysViaGenericSplit(text)).toContain(BUDAPEST);
  });

  it.each(['Miskolc 1. kerület', 'kerület', 'kerületi vezető', 'XXIV. kerület', 'Iroda XIII. kerület'])(
    '%s -> no Budapest',
    (text) => {
      expect(keysViaGenericSplit(text)).not.toContain(BUDAPEST);
    },
  );
});

describe('hu district known ceiling', () => {
  it('generic splitter drops one-character clauses, so "3. kerület" abstains there', () => {
    expect(keysViaGenericSplit('3. kerület')).not.toContain(BUDAPEST);
  });

  it('comma-separated "Miskolc, 1. kerület" still resolves to Budapest', () => {
    expect(keysOf('Miskolc, 1. kerület')).toContain(BUDAPEST);
  });
});
