/**
 * Gazetteer resolver — turns clauses (+ an optional structured location field)
 * into canonical location terms. Pure string + admin-hierarchy logic, no
 * embeddings. See docs/GAZETTEER_PLAN.md §7 for the pipeline.
 *
 * Notes on non-obvious behavior:
 * - `countryCode` gates by COUNTRY (a place's `languageCode` field actually
 *   holds the country bucket — ro/ng/hu/ee), not by text language: a Nigerian
 *   listing is country `ng` even when its text is English.
 * - Fuzzy matching is enabled only for the structured location field (a
 *   deliberate, possibly typo'd place); it stays off for free text, where
 *   edit-distance-1 of common words is catastrophic (munca→Lunca, masina→Magina).
 * - `accept()` is the precision core for a bare single-token leaf mention: it is
 *   trusted only if it's a major/container place, a "primary seat" (a leaf named
 *   like its own coarser ancestor — Iași, Tartu), or corroborated by an ancestor
 *   container appearing elsewhere in the text.
 * - A foreign country directly after a locale preposition ("based in Uganda") is a trusted mention
 *   unless the preposition is negated or the country name is also a common word.
 * - `disambiguate()` first checks per-locale depth-shape templates ({@link
 *   SpecificityTemplate} in patterns.ts): a duplicate-name ancestor/descendant
 *   collision resolves to the more specific place once its own coarser ancestor
 *   is separately named in the text. Otherwise it scores by major > corroborated
 *   > seat > coarser-depth, and abstains if the winner has no distinguishing
 *   signal (a guess among same-named villages is worse than a miss).
 * - Directly matched places carry `ancestors`: their full admin chain as canonical
 *   keys, nearest first, read from `parentsOf` per place. Hierarchy expansion still
 *   adds those ancestors as flat inferred entries (which carry no `ancestors`), so
 *   flat-list consumers are unchanged while structured consumers can tell a match's
 *   own containers apart from rival places. A shared ancestor is merged once in the
 *   flat map, but each claiming match keeps it in its own chain.
 * - Neighbour expansion is opt-in (`neighbourHops` > 0, default 0): each directly
 *   matched place also yields its border neighbours up to that many hops, at the
 *   same depth only, as `inferred` evidence scored below hierarchy expansion. It
 *   needs a reader with `neighbours` (the packed binary); other readers skip it.
 *   Neighbours are never `direct`, so they carry no `ancestors`, and they sit outside
 *   `maxPerBucket` (a unit can border ten others) — the cap bounds direct and
 *   hierarchy terms only. A neighbour that is itself a direct or inferred match keeps
 *   that stronger term instead.
 * - `vetoedByHome()` drops an uncorroborated foreign non-country candidate from an exact mention whose
 *   surface a pruned home-country village owns (`GazetteerReader.prunedIn`): "Mădăras" in a Romanian
 *   listing is the Romanian village the population floor removed, not Mádaras (HU). Cued mentions, fuzzy
 *   mentions (fuzzy is home-only when a country is given), country-level places, and foreign places whose
 *   own admin chain is named in the text are never vetoed; without `countryCode` nothing is vetoed.
 * - A tier-cue word beside another matched token is the cue itself, never a place of that name.
 * - A tier cue ("jud.", "megye", "maakond", "State") written directly before or after
 *   a matched span restricts that mention to the cued depth of the cue's own country
 *   (`GazetteerConfig.tierCues`). The explicit tier statement also stands in for the
 *   corroboration a bare name would need. It applies only when a candidate exists at
 *   that depth; otherwise the mention resolves as if the cue were absent.
 * - `toTerm()` prefers the literal matched surface (e.g. "Bucuresti") as
 *   `displayName` over the entity's canonical name (e.g. "Bucharest"), falling
 *   back to canonical only for ancestors added purely by hierarchy expansion.
 * - `GazetteerConfig.stopNames` / `subdivisions` / `specificityTemplates` default
 *   to the merged per-locale views in patterns.ts, but are injectable so tests
 *   can supply synthetic data without coupling to real locale data.
 */
import type { GazetteerReader } from './gazetteer-index.js';
import type { SpecificityTemplate } from './patterns.js';
import type { Clause, ExtractedTerm, ResolveOptions, SupportedLanguage } from './types.js';
export interface GazetteerConfig {
    maxPerBucket: number;
    fuzzyMinLen: number;
    enableFuzzy: boolean;
    enableHierarchyExpansion: boolean;
    neighbourHops: number;
    scores: {
        structured: number;
        exact: number;
        fuzzy: number;
        inferred: number;
        neighbour: number;
    };
    stopNames: ReadonlySet<string>;
    subdivisions: readonly {
        re: RegExp;
        parentKey: string;
    }[];
    specificityTemplates: ReadonlyMap<SupportedLanguage, readonly SpecificityTemplate[]>;
    tierCues: ReadonlyMap<SupportedLanguage, ReadonlyMap<string, number>>;
    commonWordCountries: ReadonlySet<string>;
    countryPrepositions: ReadonlyMap<SupportedLanguage, {
        phrases: ReadonlyMap<number, ReadonlySet<string>>;
        negators: ReadonlySet<string>;
    }>;
}
export declare const GAZETTEER_CONFIG: GazetteerConfig;
export declare class GazetteerResolver {
    private readonly gaz;
    private readonly cfg;
    constructor(gaz: GazetteerReader, cfg?: GazetteerConfig);
    resolve(clauses: Clause[], structuredLocation?: string, countryCode?: string, options?: ResolveOptions): ExtractedTerm[];
    private neighbourOptions;
    private neighbourTerms;
    private neighbourAnchor;
    displayTitleForKey(key: string): string | null;
    private scanSpans;
    private followsCountryPreposition;
    private isCueBesideMatch;
    private cuedIdxs;
    private scanSubdivisions;
    private accept;
    private trustsCountry;
    private vetoedByHome;
    private isPrimarySeat;
    private corroborated;
    private preferHome;
    private isHomeAnchor;
    private disambiguate;
    private add;
    private toTerm;
}
