import { openGazetteer } from '@term-extractor/gazetteer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setOccupationResolver } from '../src/inference/occupation.ts';
import { analyzeJobListing, type Runtime } from '../src/ingest/index.ts';
import type { OpenSearchClient } from '../src/matchers/types.ts';
import { resolveTitle } from '../src/profiles/title.ts';
import { buildLexicalIndex } from './support/lexical.ts';

/*
 * HU district precision through the production callers (title profile, description
 * profile via ingest) against the shipped gazetteer: a district identifier before
 * "kerület" resolves to Budapest; a bare or foreign-city "kerület" abstains.
 */

const gazetteer = await openGazetteer();
const BUDAPEST_UNIT = 'location:depth1:budapest';
const emptyClient: OpenSearchClient = {
  queryModelId: async () => 'model-1',
  msearch: async (queries) => queries.map(() => ({ hits: { hits: [] } })),
};
const runtime: Runtime = {
  client: emptyClient,
  lexical: async () => buildLexicalIndex([]),
  gazetteer: async () => gazetteer,
  displayTitles: async () => undefined,
  collar: async () => undefined,
  capabilities: async () => undefined,
};

const titleKeys = async (title: string): Promise<string[]> => {
  const result = await resolveTitle(title, {
    client: emptyClient,
    lexical: { lookupAll: () => [] } as never,
    gazetteer,
    locale: 'hu',
    countryCode: 'hu',
  });
  return (result.byBucket.location ?? []).map((t) => t.key);
};

const bodyKeys = async (text: string): Promise<string[]> => {
  const { matches } = await analyzeJobListing(text, { runtime, locale: 'hu', countryCode: 'hu', buckets: ['location'] });
  return matches.filter((m) => m.bucket === 'location').map((m) => m.canonicalKey);
};

const MATCH = 'XIII. kerület';
const REJECT = 'Miskolc 1. kerület';

describe('hu district precision across production paths', () => {
  beforeEach(() =>
    setOccupationResolver(
      async () =>
        ({
          occupationContexts: [
            { selectedLeafTerm: null, selectedFamilyTerm: null, altLeafCanonicalTerms: [], altFamilyCanonicalTerms: [], capabilityTerms: [] },
          ],
        }) as never,
    ),
  );
  afterEach(() => setOccupationResolver(undefined));

  it('title: "Eladó, XIII. kerület" resolves to Budapest', async () => {
    expect(await titleKeys(`Eladó, ${MATCH}`)).toContain(BUDAPEST_UNIT);
  });

  it('title: "Eladó, Miskolc 1. kerület" does not resolve to Budapest', async () => {
    expect(await titleKeys(`Eladó, ${REJECT}`)).not.toContain(BUDAPEST_UNIT);
  });

  it('description: "XIII. kerület" resolves to Budapest', async () => {
    expect(await bodyKeys(`Munkavégzés helye: ${MATCH}`)).toContain(BUDAPEST_UNIT);
  });

  it('description: "Miskolc 1. kerület" does not resolve to Budapest', async () => {
    expect(await bodyKeys(`Munkavégzés helye: ${REJECT}`)).not.toContain(BUDAPEST_UNIT);
  });
});
