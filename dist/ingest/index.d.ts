import type { GazetteerResolver, NeighbourOptions } from '@term-extractor/gazetteer';
import { OccupationCapabilityMap } from '../derive/capabilities.js';
import { CollarMap } from '../derive/collar.js';
import { DisplayTitleStore } from '../display-titles.js';
import { LexicalIndex } from '../lexical-index.js';
import { type OpenSearchClientOptions } from '../matchers/os-client.js';
import type { OpenSearchClient } from '../matchers/types.js';
import { type BucketName } from '../types.js';
export type SearchBucket = BucketName;
export { defaultTierOf, type MergePolicy, type MergeTier, mergeSignals, } from './merge.js';
export interface CanonicalMatch {
    canonicalKey: string;
    bucket: SearchBucket;
    termType: string;
    matchedAlias: string;
    sourceText: string;
    evidenceSignal: string;
    evidenceMatchText: string;
    itemIndex: number;
    propositionIndex: number;
    confidence: number;
    source: 'lexical' | 'fuzzy' | 'fallback' | 'neural' | 'derived';
    isConditional: boolean;
    isPreferred: boolean;
    isOffered: boolean;
    structuralTrust: number;
    legitimacyScore: number;
    /** Location only: admin ancestors of a directly matched place, nearest first.
     *  Absent on ancestor entries emitted by hierarchy expansion. */
    ancestors?: string[];
    /** Location only, present when neighbours were requested: how the place relates to the input. */
    relation?: 'direct' | 'ancestor' | 'neighbour';
    /** Location neighbours only: key of the matched (or lifted parent) place this one borders. */
    neighbourOf?: string;
}
export interface SalaryRangeMatch {
    minAmount: number | null;
    maxAmount: number | null;
    currency: 'RON' | 'EUR' | 'USD' | 'HUF' | null;
    period: 'hour' | 'day' | 'week' | 'month' | 'year' | null;
    taxMode: 'gross' | 'net' | null;
    rawText: string;
    normalizedText: string;
    confidence: number;
}
export interface IngestJobAnalysisResult {
    matches: CanonicalMatch[];
    salaryRanges: SalaryRangeMatch[];
}
export interface DeriveRequest {
    bucket?: SearchBucket;
    input: string;
    /** `lexical` forces the exact/fuzzy strategy; `neural`/`hybrid` force additive-hybrid. */
    mode?: string;
    /** Custom analysis pipeline for a free-text field (currently only `title`). */
    profile?: string;
    /** Text language — lexical scan / OS surface filter. */
    locale?: string;
    /** Gazetteer COUNTRY gate (ro/ng/hu/ee), distinct from `locale`. Used by the
     *  gazetteer-backed title profile; a Nigerian listing is country `ng` even when
     *  its text is English. Defaults to `locale` when omitted. */
    countryCode?: string;
    /** Resolved canonical job_function slug used as title-profile context for occupation disambiguation. */
    jobFunction?: string;
    /** Location bucket only: also return same-depth border neighbours of matched places. */
    neighbours?: NeighbourOptions;
}
export interface RuntimeConfig extends OpenSearchClientOptions {
    /** Directory holding the lexical + gazetteer snapshots (defaults to the packaged data). */
    dataDir?: string;
    /** Directory containing gazetteer.gzb. Defaults to the gazetteer package data. */
    gazetteerDataDir?: string;
}
export interface Runtime {
    readonly client: OpenSearchClient;
    lexical(): Promise<LexicalIndex>;
    gazetteer(): Promise<GazetteerResolver | undefined>;
    displayTitles(): Promise<DisplayTitleStore | undefined>;
    /** occupation→collar_kind graph edges; used by the title profile to derive collar. */
    collar(): Promise<CollarMap | undefined>;
    /** occupation→essential/optional capability graph edges; used by the title profile
     *  to backfill essential capabilities the text never mentioned. */
    capabilities(): Promise<OccupationCapabilityMap | undefined>;
}
export interface DeriveOptions {
    runtime: Runtime;
    /** Text language — lexical scan / OS surface filter. */
    locale?: string;
    /** Gazetteer COUNTRY gate (ro/ng/hu/ee), distinct from `locale`; defaults to `locale`. */
    countryCode?: string;
    /** Resolved canonical job_function slug used as title-profile context for occupation disambiguation. */
    jobFunction?: string;
    bucket?: SearchBucket;
    profile?: string;
    mode?: string;
    neighbours?: NeighbourOptions;
}
export interface BatchOptions {
    runtime: Runtime;
    locale?: string;
    /** Gazetteer COUNTRY gate (ro/ng/hu/ee), distinct from `locale`; defaults to `locale`. */
    countryCode?: string;
    /** Location only: neighbours of matched places; a request's own `neighbours` wins. */
    neighbours?: NeighbourOptions;
}
export interface AnalyzeJobListingOptions extends BatchOptions {
    /** Restrict canonical extraction to this subset (default: every bucket but occupation).
     *  `location` remains gazetteer-owned rather than part of the clause/OS cross product, but
     *  it still obeys this allow-list; `occupation` stays excluded regardless because unstructured
     *  body text should not claim job identity. Narrowing this is the biggest lever on query
     *  volume because each non-location bucket dropped removes one probe per surviving clause. */
    buckets?: SearchBucket[];
}
export interface DisplayTitleOptions {
    runtime: Pick<Runtime, 'gazetteer' | 'displayTitles'>;
}
export type DisplayTitleRequest = readonly [bucket: SearchBucket, canonicalKey: string];
export declare function createRuntime(config?: RuntimeConfig): Runtime;
export declare function getDisplayTitles(input: DisplayTitleRequest | DisplayTitleRequest[], options: DisplayTitleOptions): Promise<string | null | (string | null)[]>;
/** Resolve one structured field, or run a custom `profile` (e.g. `title`) over free text. */
export declare function derive(input: string, opts: DeriveOptions): Promise<CanonicalMatch[]>;
/** Resolve a batch of structured fields in a single `_msearch` (profile requests delegate to `derive`). */
export declare function deriveMany(requests: DeriveRequest[], opts: BatchOptions): Promise<CanonicalMatch[]>;
/** Unstructured body: every clause probed against the requested buckets, deduped per key, plus salary parsing. */
export declare function analyzeJobListing(text: string, opts: AnalyzeJobListingOptions): Promise<IngestJobAnalysisResult>;
/** Group matches into per-bucket canonical-key lists, deduped, highest confidence winning. */
export declare function explicitBuckets(matches: CanonicalMatch[]): Record<SearchBucket, string[]>;
export interface GetEnglishRelatedVerbsOptions {
    limit?: number;
}
export interface GetRelatedObjectsOptions {
    limit?: number;
}
/**
 * Related verbs for `verb`, deduplicated (highest-evidence first, since that's
 * the order `giveVerbSynonym` returns), reduced to root form (before the
 * spelling pass, so inflection stripping never runs through the British
 * double-consonant rule) and normalized to British spelling, then filtered
 * down to tokens that are plausibly actual English verbs. Always English —
 * ESCO's verb/object graph has no locale dimension here.
 *
 * `limit` bounds the final, filtered/deduped list — it is applied here, not
 * forwarded to `giveVerbSynonym`, since that limit is over raw (pre-filter)
 * rows and would otherwise starve the result before verb-filtering runs.
 */
export declare function getEnglishRelatedVerbs(verb: string, options?: GetEnglishRelatedVerbsOptions): Promise<string[]>;
/**
 * Related objects for `object`, deduplicated (highest-evidence first).
 *
 * `limit` bounds the final, deduped list — it is applied here, not forwarded
 * to `giveObjectRelated`, so dedup never starves the result below `limit`.
 */
export declare function getRelatedObjects(object: string, options?: GetRelatedObjectsOptions): Promise<string[]>;
