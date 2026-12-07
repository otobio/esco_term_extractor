/**
 * Ingest-domain adapter — the tight, self-contained surface a job-ingest service
 * consumes. It owns its OpenSearch connection and taxonomy data (zero dependency
 * on any caller) and exposes free functions over a `Runtime`:
 *
 *   createRuntime(config)          → holds the OS client + lexical/gazetteer data
 *   derive(input, opts)            → one structured field, or a custom `profile`
 *                                    (e.g. `title`) that resolves many buckets
 *   deriveMany(requests, opts)     → a batch of structured fields (one _msearch)
 *   analyzeJobListing(text, opts)  → unstructured body → matches + salary ranges
 *   explicitBuckets(matches)       → group/dedupe matches into per-bucket keys
 *
 * Structured finite buckets resolve from the packed lexical/runtime binary;
 * open buckets still go through OpenSearch. The dense `--verify` path is
 * intentionally not wired here.
 */
import { fileURLToPath } from 'node:url';
import { gazetteerCountryBucket, openGazetteer, splitLocationClauses } from '@term-extractor/gazetteer';
import { americanToBritishOrthography, isLikelyEnglishVerb, toEnglishVerbRootForm } from '@term-extractor/utils/lang';
import { timed } from '@term-extractor/utils/perf';
import { getOccupationFamilyContext, giveObjectRelated, giveVerbSynonym } from 'occupation-search-engine';
import { OccupationCapabilityMap } from '../derive/capabilities.js';
import { CollarMap } from '../derive/collar.js';
import { MATCH_ACCEPT_THRESHOLD, searchCapability } from '../derive/skill-spans.js';
import { DisplayTitleStore } from '../display-titles.js';
import { inferAltFamilyFromJobFunction } from '../inference/occupation.js';
import { LexicalIndex } from '../lexical-index.js';
import { additiveHybridStrategy } from '../matchers/additive-hybrid.js';
import { finalizeFinite, osFinalize } from '../matchers/finite.js';
import { lexicalStrategy } from '../matchers/lexical.js';
import { createOpenSearchClient } from '../matchers/os-client.js';
import { buildFilters, strategyForBucket } from '../matchers/resolve.js';
import { resolveDescription, resolveTitle } from '../profiles/index.js';
import { extractSalary } from '../salary/salary.js';
import { ALL_BUCKETS, } from '../types.js';
import { logIngestCall, summarizeIngestOptions } from './logger.js';
export { defaultTierOf, mergeSignals, } from './merge.js';
const DEFAULT_DATA_DIR = fileURLToPath(new URL('../../data', import.meta.url));
export function createRuntime(config = {}) {
    const client = createOpenSearchClient(config);
    const dataDir = config.dataDir ?? DEFAULT_DATA_DIR;
    const gazetteerDataDir = config.gazetteerDataDir ?? process.env.ESCO_TERM_EXTRACTOR_GAZETTEER_DATA_DIR;
    let lexicalP;
    let gazetteerP;
    let displayTitlesP;
    let collarP;
    let capabilitiesP;
    return {
        client,
        lexical: () => (lexicalP ??= timed(() => LexicalIndex.load(dataDir), 'runtime_lexical_load')),
        gazetteer: () => (gazetteerP ??= timed(() => openGazetteer(gazetteerDataDir), 'runtime_gazetteer_load')),
        displayTitles: () => (displayTitlesP ??= timed(() => DisplayTitleStore.load(dataDir), 'runtime_display_titles_load')),
        collar: () => (collarP ??= timed(() => CollarMap.load(dataDir), 'runtime_collar_load')),
        capabilities: () => (capabilitiesP ??= timed(() => OccupationCapabilityMap.load(dataDir), 'runtime_capabilities_load')),
    };
}
export async function getDisplayTitles(input, options) {
    const requests = Array.isArray(input) && input.length === 2 && typeof input[0] === 'string' && typeof input[1] === 'string'
        ? [input]
        : input;
    const store = await options.runtime.displayTitles();
    const gazetteer = requests.some(([bucket]) => bucket === 'location')
        ? (await options.runtime.gazetteer())
        : undefined;
    const titles = await Promise.all(requests.map(async ([bucket, canonicalKey]) => {
        if (bucket === 'location') {
            return gazetteer?.displayTitleForKey(canonicalKey) ?? null;
        }
        return store?.titleFor(bucket, canonicalKey) ?? null;
    }));
    return requests.length === 1 ? (titles[0] ?? null) : titles;
}
function strategyFor(bucket, mode) {
    if (mode === 'lexical')
        return lexicalStrategy;
    if (mode === 'neural' || mode === 'hybrid')
        return additiveHybridStrategy;
    return strategyForBucket(bucket);
}
const FINITE_BINARY_BUCKETS = new Set([
    'employment',
    'schedule',
    'level',
    'workplace',
    'benefits',
    'compensation',
    'qualifications',
    'sector',
    'job_function',
    'company_size',
]);
function isBinaryFiniteBucket(bucket) {
    return FINITE_BINARY_BUCKETS.has(bucket);
}
function toResolvedTerm(entry, span) {
    return {
        key: entry.canonicalKey,
        name: entry.displayName,
        score: 1,
        lang: entry.languageCode,
        status: 'resolved',
        span,
    };
}
async function resolveFiniteStructured(items, runtime, options = {}) {
    if (!items.length)
        return { results: [], altFamilyMatches: [] };
    const lexical = await timed(() => runtime.lexical(), 'ingest_resolve_finite_structured_lexical');
    const collar = items.some((it) => it.bucket === 'job_function')
        ? await timed(() => runtime.collar(), 'ingest_resolve_finite_structured_collar')
        : undefined;
    const out = [];
    const altFamilyMatches = [];
    for (const it of items) {
        const termClauses = [{ text: it.surface, source: 'structured' }];
        const hits = options.scanSurface
            ? lexical.lookup(it.surface, it.bucket, it.locale ? [it.locale] : undefined)
            : lexical
                .lookupExact(it.surface, it.bucket, it.locale ? [it.locale] : undefined)
                .map((entry) => ({ entry, gram: it.surface }));
        const resolved = hits.map((hit) => toResolvedTerm(hit.entry, hit.gram));
        const terms = finalizeFinite(it.bucket, resolved, termClauses, { locale: it.locale, titleMode: true });
        for (const term of terms)
            out.push({ bucket: it.bucket, sourceText: it.surface, term });
        if (it.bucket === 'job_function') {
            for (const t of await inferAltFamilyFromJobFunction(it.surface, it.locale)) {
                altFamilyMatches.push(altToMatch(t, it.surface));
                if (collar) {
                    altFamilyMatches.push(...(await altFamilyCollarMatches(t, it.surface, collar)));
                }
            }
        }
    }
    return { results: out, altFamilyMatches };
}
/**
 * Structured resolution uses the cheapest trustworthy path per bucket:
 * - finite lexical buckets still probe OS and union that with inference;
 * - `sector` and `job_function` are now finite-only and resolve locally from the
 *   facet rules, with no OS call at all;
 * - occupation still goes through the title profile, not this function.
 */
async function resolveStructured(items, runtime, options = {}) {
    if (!items.length)
        return [];
    const out = [];
    const strategies = items.map((it) => strategyFor(it.bucket, it.mode));
    const queryItems = items
        .map((it, i) => ({ it, i }))
        .filter(({ it }) => options.allowBinaryFiniteBucketsInOs || !isBinaryFiniteBucket(it.bucket));
    const responses = queryItems.length
        ? await timed(async () => {
            const ctx = { queryModelId: await runtime.client.queryModelId(), buildFilters };
            return runtime.client.msearch(queryItems.map(({ it, i }) => strategies[i].buildQuery({ bucket: it.bucket, surface: it.surface, locale: it.locale }, ctx)));
        }, `ingest_resolve_structured items=${queryItems.length}`)
        : [];
    items.forEach((it, i) => {
        const termClauses = [{ text: it.surface, source: 'structured' }];
        const responseIndex = queryItems.findIndex(({ i: originalIndex }) => originalIndex === i);
        const os = osFinalize(it.bucket, [{ surface: it.surface, source: 'span', response: responses[responseIndex] }], { locale: it.locale }, strategies[i]);
        const terms = finalizeFinite(it.bucket, os, termClauses, { locale: it.locale, titleMode: true });
        for (const term of terms)
            out.push({ bucket: it.bucket, sourceText: it.surface, term });
    });
    return out;
}
function altOccupationCanonicalKey(term) {
    if (term.bucket === 'capabilities')
        return term.canonicalKey;
    const prefix = term.termType === 'occupation_group' ? 'occupation:alt_family' : 'occupation:alt';
    return `${prefix}:${term.canonicalKey}`;
}
function validationKeyForMatch(match) {
    if (match.bucket !== 'occupation')
        return match.canonicalKey;
    if (match.canonicalKey.startsWith('occupation:alt_family:'))
        return match.canonicalKey.slice('occupation:alt_family:'.length);
    if (match.canonicalKey.startsWith('occupation:alt:'))
        return match.canonicalKey.slice('occupation:alt:'.length);
    return match.canonicalKey;
}
async function validateKnownMatches(matches, runtime) {
    const store = await runtime.displayTitles();
    if (!store)
        return matches;
    return matches.filter((match) => {
        if (match.bucket === 'location')
            return true;
        const validationKey = validationKeyForMatch(match);
        return store.titleFor(match.bucket, validationKey) !== null;
    });
}
/** Alt occupation-engine term → CanonicalMatch: bucket `occupation`, an
 *  `alt_occupation`/`alt_occupation_family` signal, and the engine's own confidence. */
function altToMatch(term, sourceText) {
    const span = term.evidence?.[0]?.clause ?? term.displayName;
    const bucket = term.bucket === 'capabilities' ? 'capabilities' : 'occupation';
    const evidenceSignal = term.bucket === 'capabilities'
        ? 'alt_capabilities'
        : term.termType === 'occupation_group'
            ? 'alt_occupation_family'
            : 'alt_occupation';
    return {
        canonicalKey: altOccupationCanonicalKey(term),
        bucket,
        termType: term.termType,
        matchedAlias: span,
        sourceText,
        evidenceSignal,
        evidenceMatchText: span,
        itemIndex: 0,
        propositionIndex: 0,
        confidence: term.score, // engine confidence, already in [0,1]
        source: 'derived',
        isConditional: false,
        isPreferred: false,
        isOffered: false,
        structuralTrust: 1,
        legitimacyScore: 1,
    };
}
async function altFamilyCollarMatches(term, sourceText, collar) {
    if (term.termType === 'occupation') {
        const edge = collar.lookup(`occupation:${term.canonicalKey}`) ?? collar.lookup(term.canonicalKey);
        if (edge) {
            return [
                {
                    canonicalKey: edge.collar,
                    bucket: 'collar_kind',
                    termType: 'canonical',
                    matchedAlias: term.evidence?.[0]?.clause ?? term.displayName,
                    sourceText,
                    evidenceSignal: 'alt_occupation_family_collar',
                    evidenceMatchText: term.evidence?.[0]?.clause ?? term.displayName,
                    itemIndex: 0,
                    propositionIndex: 0,
                    confidence: edge.confidence,
                    source: 'derived',
                    isConditional: false,
                    isPreferred: false,
                    isOffered: false,
                    structuralTrust: 1,
                    legitimacyScore: 1,
                },
            ];
        }
        return [];
    }
    if (term.termType !== 'occupation_group') {
        return [];
    }
    const context = await getOccupationFamilyContext(term.displayName);
    if (!context)
        return [];
    return [
        {
            canonicalKey: context.collarKind,
            bucket: 'collar_kind',
            termType: 'canonical',
            matchedAlias: term.evidence?.[0]?.clause ?? term.displayName,
            sourceText,
            evidenceSignal: 'alt_occupation_family_collar',
            evidenceMatchText: term.evidence?.[0]?.clause ?? term.displayName,
            itemIndex: 0,
            propositionIndex: 0,
            confidence: 10,
            source: 'derived',
            isConditional: false,
            isPreferred: false,
            isOffered: false,
            structuralTrust: 1,
            legitimacyScore: 1,
        },
    ];
}
function toMatch(term, bucket, sourceText, signal) {
    return {
        canonicalKey: term.key,
        bucket,
        termType: 'canonical',
        matchedAlias: term.span,
        sourceText,
        evidenceSignal: signal,
        evidenceMatchText: term.span,
        itemIndex: 0,
        propositionIndex: 0,
        // Resolved is a confident single winner; ambiguous is a soft co-candidate that
        // should rank but not clear the searchable-confidence gate.
        confidence: term.relation === 'neighbour' ? term.score : term.status === 'resolved' ? 1 : 0.5,
        source: 'derived',
        isConditional: false,
        isPreferred: false,
        isOffered: false,
        structuralTrust: 1,
        legitimacyScore: 1,
        ...(term.ancestors && { ancestors: term.ancestors }),
        ...(term.relation && { relation: term.relation }),
        ...(term.neighbourOf && { neighbourOf: term.neighbourOf }),
    };
}
/**
 * A structured location field that resolves ONLY to a country other than the
 * listing's own is a "works abroad" signal — e.g. a `ro` listing with location
 * "Franta". Gold treats `location` as abstaining in this case (no idiom word to
 * match, no local place to resolve), so this is emitted into `workplace`
 * instead of `location` (`workplace:abroad` already exists as a canonical term
 * for the idiom-word case; this covers the bare-foreign-country-name case that
 * idiom regexes can't catch). Unfiltered re-resolve (no `countryCode` gate) so
 * a foreign country's own gazetteer entries are visible for the comparison.
 */
function abroadFromLocation(gaz, input, country) {
    if (!country)
        return [];
    const terms = gaz.resolve([], input, undefined);
    if (!terms.length)
        return [];
    const countryBucket = gazetteerCountryBucket(country);
    const allForeign = terms.every((t) => t.languageCode !== countryBucket);
    if (!allForeign)
        return [];
    return [
        {
            canonicalKey: 'workplace:abroad',
            bucket: 'workplace',
            termType: 'canonical',
            matchedAlias: input,
            sourceText: input,
            evidenceSignal: 'structured',
            evidenceMatchText: input,
            itemIndex: 0,
            propositionIndex: 0,
            confidence: 1,
            source: 'derived',
            isConditional: false,
            isPreferred: false,
            isOffered: false,
            structuralTrust: 1,
            legitimacyScore: 1,
        },
    ];
}
function bodyNeighbours(request, mode) {
    if (!request || mode === 'structured')
        return request;
    return { ...request, anchors: 'strong' };
}
/**
 * Location is resolved by the GAZETTEER, never the OS index — the gazetteer is the
 * accurate, extensible place authority (it will cover places OS does not). Both the
 * structured path (a place field) and the unstructured path (free-text body) route
 * here, gated by `countryCode` (falling back to `locale`).
 */
async function deriveLocation(input, opts, mode, signal) {
    const gaz = await timed(() => opts.runtime.gazetteer(), 'ingest_derive_location_gazetteer');
    if (!gaz)
        return [];
    const country = gazetteerCountryBucket(opts.countryCode ?? opts.locale);
    const resolveOptions = {
        neighbours: bodyNeighbours(opts.neighbours, mode),
        foreign: 'keep',
        trustBareForeignCountry: true,
    };
    const terms = mode === 'structured'
        ? gaz.resolve([], input, country, resolveOptions)
        : gaz.resolve(splitLocationClauses(input, 'text'), undefined, country, resolveOptions);
    const matches = terms.map((t) => {
        const span = t.evidence?.[0]?.clause ?? t.displayName;
        return {
            canonicalKey: t.canonicalKey,
            bucket: 'location',
            termType: t.termType ?? 'canonical',
            matchedAlias: span,
            sourceText: input,
            evidenceSignal: signal,
            evidenceMatchText: span,
            itemIndex: 0,
            propositionIndex: 0,
            confidence: t.score, // gazetteer score (depth/corroboration), not a flat 1
            source: 'derived',
            isConditional: false,
            isPreferred: false,
            isOffered: false,
            structuralTrust: 1,
            legitimacyScore: 1,
            ...(t.ancestors && { ancestors: t.ancestors }),
            ...(t.relation && { relation: t.relation }),
            ...(t.neighbourOf && { neighbourOf: t.neighbourOf }),
        };
    });
    // Cross-country check only applies to an actual structured place field, not free text
    // (a country name mentioned in a job description body is not a "works abroad" signal).
    if (mode === 'structured')
        matches.push(...abroadFromLocation(gaz, input, country));
    return matches;
}
/**
 * Free-text `title` profile: full title-profile pipeline (clause split, lexical
 * alias-scan, modifier-peeled residual, OS additive query, generic-head
 * suppression, alt-occupation engine, collar_kind derivation). Every bucket the
 * pipeline resolves is kept, tagged with the `title` evidence signal.
 */
async function deriveProfile(input, opts) {
    if (opts.profile !== 'title')
        throw new Error(`unknown profile: "${opts.profile}" (known: title)`);
    const [lexical, gazetteer, collar, capabilities] = await timed(() => Promise.all([
        opts.runtime.lexical(),
        opts.runtime.gazetteer(),
        opts.runtime.collar(),
        opts.runtime.capabilities(),
    ]), 'ingest_derive_profile_deps');
    const result = await timed(() => resolveTitle(input, {
        client: opts.runtime.client,
        lexical,
        gazetteer,
        collar, // occupation→collar_kind graph edge
        capabilities, // occupation→essential capability graph edges
        locale: opts.locale,
        countryCode: opts.countryCode, // gazetteer country gate (resolveTitle falls back to locale)
        ...(opts.neighbours && { neighbours: opts.neighbours }),
        ...(opts.jobFunction && { jobFunction: opts.jobFunction }),
    }), 'ingest_derive_profile_resolve_title');
    const matches = [];
    for (const [bucket, terms] of Object.entries(result.byBucket)) {
        for (const t of terms) {
            matches.push(toMatch(t, bucket, input, 'title'));
        }
    }
    // Alt occupation engine (opt-in): surfaced as occupation matches tagged with an
    // alt signal, carrying the engine's own confidence — beside, not overriding, the
    // profile's own occupation. Any collar kinds derivable from the same resolved
    // occupation family are merged here so the profile reports collar consistently
    // even when the winning occupation came from the alt path.
    for (const t of result.altOccupation ?? [])
        matches.push(altToMatch(t, input));
    return validateKnownMatches(matches, { displayTitles: opts.runtime.displayTitles });
}
/**
 * Structured `occupation` field: NOT a separate resolution — it's the same
 * `deriveProfile` title-profile run, narrowed to the `occupation` bucket (a
 * structured occupation field, e.g. "Senior React Developer", is title-shaped,
 * so it deserves the same candidate quality a free-text title gets). Only the
 * `occupation` bucket survives, plus any collar_kind derived from that same
 * occupation family; a structured occupation field must not also surface
 * level/workplace/etc. The plain occupation match's evidence signal is remapped
 * from `title` to `structured` — the alt-occupation engine's own signal
 * (`alt_occupation`/`alt_occupation_family`) passes through unchanged.
 */
async function deriveOccupation(input, opts) {
    const matches = await deriveProfile(input, { ...opts, profile: 'title' });
    return matches
        .filter((m) => m.bucket === 'occupation' || m.bucket === 'collar_kind')
        .map((m) => (m.evidenceSignal === 'title' ? { ...m, evidenceSignal: 'structured' } : m));
}
/**
 * Structured `capabilities` field: lexical-only, no OS round-trip. The
 * capabilities dictionary (data/lexical.lxb) is the full ESCO alias set, so
 * the same exact-first / ratio-gated-fuzzy / ambiguity-penalized engine that
 * scores free-text skill spans (`searchCapability`, see
 * `src/derive/skill-spans.ts`) is reused here to score the whole structured
 * value as a single candidate. Shaky matches (low-coverage fuzzy sub-spans,
 * ambiguous non-knowledge single tokens) score below `MATCH_ACCEPT_THRESHOLD`
 * and are dropped rather than surfaced as a confident structured match.
 */
async function deriveCapability(input, opts) {
    const lexical = await timed(() => opts.runtime.lexical(), 'ingest_derive_capability_lexical');
    const match = searchCapability(input, opts.locale, lexical);
    if (match.matchType === 'none' || !match.escoUri || match.confidence < MATCH_ACCEPT_THRESHOLD)
        return [];
    return [
        toMatch({
            key: match.escoUri,
            name: match.preferredLabel ?? match.escoUri,
            score: match.confidence,
            lang: opts.locale ?? 'global',
            status: 'resolved',
            span: input,
        }, 'capabilities', input, 'structured'),
    ];
}
/** Resolve one structured field, or run a custom `profile` (e.g. `title`) over free text. */
export async function derive(input, opts) {
    if (!input.trim()) {
        await logIngestCall('derive', { input, options: summarizeIngestOptions(opts), output: [] });
        return [];
    }
    const output = await timed(async () => {
        if (opts.profile)
            return deriveProfile(input, opts);
        if (!opts.bucket)
            throw new Error('derive requires a bucket or a profile');
        // Location is gazetteer-owned (structured place field), not an OS lexical bucket.
        if (opts.bucket === 'location')
            return deriveLocation(input, opts, 'structured', 'structured');
        if (opts.bucket === 'occupation')
            return deriveOccupation(input, opts);
        if (opts.bucket === 'capabilities')
            return deriveCapability(input, opts);
        if (isBinaryFiniteBucket(opts.bucket)) {
            const { results, altFamilyMatches } = await resolveFiniteStructured([{ bucket: opts.bucket, surface: input, locale: opts.locale }], opts.runtime);
            return [...results.map((r) => toMatch(r.term, r.bucket, r.sourceText, 'structured')), ...altFamilyMatches];
        }
        const results = await resolveStructured([{ bucket: opts.bucket, surface: input, mode: opts.mode, locale: opts.locale }], opts.runtime);
        return validateKnownMatches(results.map((r) => toMatch(r.term, r.bucket, r.sourceText, 'structured')), { displayTitles: opts.runtime.displayTitles });
    }, `ingest_derive bucket=${opts.bucket ?? ''} profile=${opts.profile ?? ''}`);
    await logIngestCall('derive', { input, options: summarizeIngestOptions(opts), output });
    return output;
}
/** Resolve a batch of structured fields in a single `_msearch` (profile requests delegate to `derive`). */
export async function deriveMany(requests, opts) {
    const structured = requests.filter((r) => !r.profile && r.input.trim());
    const profiled = requests.filter((r) => r.profile && r.input.trim());
    // Location is gazetteer-owned, and occupation goes through the title-profile
    // pipeline (see deriveOccupation) — both resolved separately, not via the OS _msearch.
    const locationReqs = structured.filter((r) => r.bucket === 'location');
    const occupationReqs = structured.filter((r) => r.bucket === 'occupation');
    const capabilityReqs = structured.filter((r) => r.bucket === 'capabilities');
    const binaryItems = structured.filter((r) => r.bucket && isBinaryFiniteBucket(r.bucket));
    const osItems = structured.filter((r) => !!r.bucket && r.bucket !== 'location' && r.bucket !== 'occupation' && !isBinaryFiniteBucket(r.bucket));
    const matches = await timed(async () => {
        const out = [];
        if (binaryItems.length) {
            const { results, altFamilyMatches } = await resolveFiniteStructured(binaryItems.map((r) => {
                if (!r.bucket)
                    throw new Error('a structured deriveMany request requires a bucket');
                return { bucket: r.bucket, surface: r.input, locale: r.locale ?? opts.locale };
            }), opts.runtime);
            out.push(...results.map((r) => toMatch(r.term, r.bucket, r.sourceText, 'structured')));
            out.push(...altFamilyMatches);
        }
        const items = osItems.map((r) => {
            if (!r.bucket)
                throw new Error('a structured deriveMany request requires a bucket');
            return { bucket: r.bucket, surface: r.input, mode: r.mode, locale: r.locale ?? opts.locale };
        });
        const results = await resolveStructured(items, opts.runtime, { allowBinaryFiniteBucketsInOs: true });
        out.push(...results.map((r) => toMatch(r.term, r.bucket, r.sourceText, 'structured')));
        for (const r of locationReqs) {
            out.push(...(await deriveLocation(r.input, {
                runtime: opts.runtime,
                locale: r.locale ?? opts.locale,
                countryCode: r.countryCode ?? opts.countryCode,
                neighbours: r.neighbours ?? opts.neighbours,
            }, 'structured', 'structured')));
        }
        for (const r of occupationReqs) {
            out.push(...(await deriveOccupation(r.input, {
                runtime: opts.runtime,
                locale: r.locale ?? opts.locale,
                countryCode: r.countryCode ?? opts.countryCode,
            })));
        }
        for (const r of profiled) {
            out.push(...(await deriveProfile(r.input, {
                runtime: opts.runtime,
                locale: r.locale ?? opts.locale,
                countryCode: r.countryCode ?? opts.countryCode,
                ...(r.jobFunction && { jobFunction: r.jobFunction }),
                ...((r.neighbours ?? opts.neighbours) && { neighbours: r.neighbours ?? opts.neighbours }),
                profile: r.profile,
            })));
        }
        for (const r of capabilityReqs) {
            out.push(...(await deriveCapability(r.input, {
                runtime: opts.runtime,
                locale: r.locale ?? opts.locale,
            })));
        }
        return validateKnownMatches(out, { displayTitles: opts.runtime.displayTitles });
    }, `ingest_derive_many requests=${requests.length} os=${osItems.length} location=${locationReqs.length} occupation=${occupationReqs.length} profiled=${profiled.length}`);
    await logIngestCall('deriveMany', { requests, options: summarizeIngestOptions(opts), output: matches });
    return matches;
}
function toSalaryMatch(r) {
    return {
        minAmount: r.minAmount ?? null,
        maxAmount: r.maxAmount ?? null,
        currency: r.currency ?? null,
        period: r.period ?? null,
        taxMode: r.taxMode ?? null,
        rawText: r.evidence,
        normalizedText: r.evidence,
        confidence: r.confidence,
    };
}
/** Unstructured body: every clause probed against the requested buckets, deduped per key, plus salary parsing. */
export async function analyzeJobListing(text, opts) {
    if (!text.trim()) {
        const output = { matches: [], salaryRanges: [] };
        await logIngestCall('analyzeJobListing', { input: text, options: summarizeIngestOptions(opts), output });
        return output;
    }
    const requestedBuckets = (opts.buckets ?? ALL_BUCKETS).filter((b) => b !== 'occupation');
    let noSectionStructure = false;
    const matches = await timed(async () => {
        const [lexical, gazetteer] = await Promise.all([opts.runtime.lexical(), opts.runtime.gazetteer()]);
        const result = await resolveDescription(text, {
            client: opts.runtime.client,
            lexical,
            gazetteer,
            locale: opts.locale,
            countryCode: opts.countryCode,
            buckets: requestedBuckets,
            neighbours: opts.neighbours,
        });
        // No header was ever detected — the whole body fell back to one 'unknown'
        // block, so every bucket resolved against unstructured/ungated clauses.
        // Surface this in the call log so a wave of new job-board formats that
        // defeat header detection shows up as a metric, not silently.
        noSectionStructure = result.sections.length <= 1 && result.sections.every((s) => s.kind === 'unknown');
        return Object.entries(result.byBucket).flatMap(([bucket, terms]) => terms.map((term) => toMatch(term, bucket, text, 'description')));
    }, `ingest_analyze_job_listing buckets=${requestedBuckets.length}`);
    const validatedMatches = await validateKnownMatches(matches, {
        displayTitles: opts.runtime.displayTitles,
    });
    const output = { matches: validatedMatches, salaryRanges: extractSalary(text).map(toSalaryMatch) };
    await logIngestCall('analyzeJobListing', {
        input: text,
        options: summarizeIngestOptions(opts),
        output,
        noSectionStructure,
    });
    return output;
}
/** Group matches into per-bucket canonical-key lists, deduped, highest confidence winning. */
export function explicitBuckets(matches) {
    const buckets = Object.fromEntries(ALL_BUCKETS.map((b) => [b, []]));
    const byBucket = new Map();
    for (const match of matches) {
        const list = byBucket.get(match.bucket) ?? [];
        list.push(match);
        byBucket.set(match.bucket, list);
    }
    for (const [bucket, bucketMatches] of byBucket) {
        const deduped = new Map();
        for (const match of bucketMatches) {
            const key = `${match.canonicalKey}:${match.propositionIndex}`;
            const current = deduped.get(key);
            if (!current || match.confidence > current.confidence)
                deduped.set(key, match);
        }
        buckets[bucket] = [...new Set([...deduped.values()].map((m) => m.canonicalKey))];
    }
    return buckets;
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
export async function getEnglishRelatedVerbs(verb, options = {}) {
    const results = await giveVerbSynonym(verb);
    const seen = new Set();
    const verbs = [];
    for (const result of results) {
        const candidate = americanToBritishOrthography(toEnglishVerbRootForm(result.relatedVerb.trim().toLowerCase()));
        if (!candidate || seen.has(candidate) || !isLikelyEnglishVerb(candidate))
            continue;
        seen.add(candidate);
        verbs.push(candidate);
        if (options.limit && verbs.length >= options.limit)
            break;
    }
    return verbs;
}
/**
 * Related objects for `object`, deduplicated (highest-evidence first).
 *
 * `limit` bounds the final, deduped list — it is applied here, not forwarded
 * to `giveObjectRelated`, so dedup never starves the result below `limit`.
 */
export async function getRelatedObjects(object, options = {}) {
    const results = await giveObjectRelated(object);
    const seen = new Set();
    const objects = [];
    for (const result of results) {
        const candidate = result.relatedObject.trim().toLowerCase();
        if (!candidate || seen.has(candidate))
            continue;
        seen.add(candidate);
        objects.push(candidate);
        if (options.limit && objects.length >= options.limit)
            break;
    }
    return objects;
}
