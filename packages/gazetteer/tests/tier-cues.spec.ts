import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DATA_DIR, GazetteerBin } from '../src/gazetteer-bin.ts';
import { TIER_CUES } from '../src/patterns.ts';
import { GAZETTEER_CONFIG, GazetteerResolver } from '../src/resolver.ts';
import { splitLocationClauses } from '../src/tokenizer.ts';
import type { SupportedLanguage } from '../src/types.ts';

/*
 * Tier-cue behavior against the shipped gzb. Per-country expectations live in
 * tests/fixtures/tier-cues.json (adding a country is adding a block):
 *   cued    cue word + name selects the cued-depth unit as a direct match
 *   bare    the same name without a cue keeps its previous result
 *   ignored the cue is not adjacent, or no candidate exists at the cued depth, so
 *           the mention resolves as if the cue were absent
 * Engine rules are covered with synthetic data in gazetteer-bin.spec.ts.
 */

interface Case {
  text: string;
  key: string;
}
interface CountryFixture {
  cued: Case[];
  bare: Case[];
  ignored: Case[];
  subject: Subject;
  depth2Subject?: Subject;
}
interface Subject {
  name: string;
  key: string;
  extraCues: string[];
}

const fixture: Record<string, CountryFixture> = JSON.parse(
  readFileSync(new URL('./fixtures/tier-cues.json', import.meta.url), 'utf8'),
);
const bin = await GazetteerBin.load(`${DATA_DIR}/gazetteer.gzb`);
const resolver = new GazetteerResolver(bin, { ...GAZETTEER_CONFIG, stopNames: new Set(), subdivisions: [] });
const direct = (text: string, country: string) =>
  resolver
    .resolve([{ text, source: 'text' }], undefined, country)
    .filter((t) => t.ancestors !== undefined)
    .map((t) => t.canonicalKey);

describe.each(Object.entries(fixture))('tier cues: %s', (country, { cued, bare, ignored }) => {
  it('has at least 10 cued cases', () => {
    expect(cued.length).toBeGreaterThanOrEqual(10);
  });

  it.each(cued)('"$text" selects the cued unit only', ({ text, key }) => {
    expect(direct(text, country)).toEqual([key]);
  });

  it.each(bare)('bare "$text" keeps its uncued result', ({ text, key }) => {
    expect(direct(text, country)).toEqual([key]);
  });

  it.each(ignored)('"$text" does not apply the cue', ({ text, key }) => {
    expect(direct(text, country)).toEqual([key]);
  });

  it('does not apply the cue across countries', () => {
    const other = Object.keys(fixture).find((c) => c !== country)!;
    for (const { text } of cued) expect(direct(text, other)).not.toContain(cued.find((c) => c.text === text)!.key);
  });
});

const viaText = (text: string, country: string) =>
  resolver
    .resolve(splitLocationClauses(text, 'text'), undefined, country)
    .filter((t) => t.ancestors !== undefined)
    .map((t) => t.canonicalKey);

const placements: [string, (name: string, cue: string) => string][] = [
  ['cue before', (n, c) => `${c} ${n}`],
  ['cue before with period', (n, c) => `${c}. ${n}`],
  ['cue before without space', (n, c) => `${c}.${n}`],
  ['cue before with colon', (n, c) => `${c}: ${n}`],
  ['cue after', (n, c) => `${n} ${c}`],
  ['cue after in parentheses', (n, c) => `${n} (${c})`],
  ['cue after with period', (n, c) => `${n} ${c}.`],
  ['inside a sentence', (n, c) => `Angajam in ${c} ${n}, pozitie noua`],
  ['uppercase', (n, c) => `${c} ${n}`.toUpperCase()],
  ['trailing comma', (n, c) => `${c} ${n},`],
];

const cueWordsAt = (country: string, depth: number): string[] =>
  [...(TIER_CUES.get(country as SupportedLanguage) ?? [])].filter(([, d]) => d === depth).map(([word]) => word);

describe.each(Object.entries(fixture))('tier cue variations through the text path: %s', (country, { subject, depth2Subject, cued }) => {
  const subjects = [
    { subject, depth: 1 },
    ...(depth2Subject ? [{ subject: depth2Subject, depth: 2 }] : []),
  ];
  const forms = subjects.flatMap(({ subject: s, depth }) =>
    [...new Set([...cueWordsAt(country, depth), ...s.extraCues])].flatMap((cue) =>
      placements.map(([label, build]) => ({ label, cue, text: build(s.name, cue), key: s.key })),
    ),
  );

  it('exercises every configured cue word', () => {
    const used = new Set(forms.map((f) => f.cue));
    expect(used.size).toBeGreaterThanOrEqual(2);
    for (const [word, depth] of TIER_CUES.get(country as SupportedLanguage)!) if (depth > 0) expect(used).toContain(word);
  });

  it.each(forms)('$label: "$text"', ({ text, key }) => {
    expect(viaText(text, country)).toEqual([key]);
  });

  it('keeps every fixture cued case intact through the text path', () => {
    for (const { text, key } of cued) expect(viaText(text, country)).toEqual([key]);
  });
});

describe('splitLocationClauses', () => {
  it.each([
    ['jud. Alba', ['jud Alba']],
    ['jud.Alba', ['jud Alba']],
    ['Județ: Alba', ['Județ Alba']],
    ['Angajam in jud. Alba, Romania', ['Angajam in jud Alba', 'Romania']],
    ['Str. Mare, Cluj', ['Str', 'Mare', 'Cluj']],
    ['III. kerület', ['III. kerület']],
    ['Budapest, XIII. kerület', ['Budapest', 'XIII. kerület']],
    ['3. kerület', ['3. kerület']],
  ])('%s', (text, expected) => {
    expect(splitLocationClauses(text, 'text').map((c) => c.text)).toEqual(expected);
  });
});
