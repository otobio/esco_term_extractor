import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inferQualifications } from '../src/inference/qualifications.ts';
import { EDUCATION_CORPUS } from './support/education-corpus.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/education-golden.json', import.meta.url));

const liveSnapshot = () =>
  EDUCATION_CORPUS.map(({ text, languages, titleMode }) => ({
    text,
    languages,
    titleMode,
    keys: inferQualifications([{ text, source: 'text' }], languages, { titleMode })
      .map((term) => term.canonicalKey)
      .sort(),
  }));

describe('education golden snapshot', () => {
  it('matches the frozen education inference output', () => {
    const live = liveSnapshot();
    if (process.env.UPDATE_GOLDEN) writeFileSync(FIXTURE, `${JSON.stringify(live, null, 2)}\n`);
    expect(live).toEqual(JSON.parse(readFileSync(FIXTURE, 'utf8')));
  });
});
