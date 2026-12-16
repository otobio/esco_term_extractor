/**
 * Location runtime configuration, organized per locale so every supported language
 * contributes its own data and adding a locale is a single self-contained block. The
 * resolver consumes the MERGED views (`STOP_NAMES`, `SUBDIVISIONS`, `TIER_CUES`,
 * `SPECIFICITY_TEMPLATES`) because a posting in one language may still name a place in
 * another.
 *
 * Runtime contract: the shipped package is `data/gazetteer.gzb`, packed from the JSONL
 * dataset. Production reads only the tables in this file; place names and aliases are
 * dataset surfaces. A durable alias therefore belongs in `RECORD_ALIASES_BY_COUNTRY`
 * (location-store.ts), applied by `build:dataset` before `pack`, and
 * `tests/patterns-artifact.spec.ts` plus `tests/artifact-sync.spec.ts` enforce that the
 * committed `.gzb` honours it. Legacy `GazetteerIndex` majorCities/exonyms are injected
 * by tests, never defaulted from here.
 *
 * The structural resolver logic (corroboration, admin-level, county-seat, abstention,
 * hierarchy) is language-agnostic; these lists only add per-locale precision/recall.
 *
 * The HU `kerület` rule needs a district identifier (Roman I–XXIII or dotted 1–23) at the
 * start of the clause, so bare `kerület` and "Miskolc 1. kerület" abstain; the
 * comma-separated "Miskolc, 1. kerület" is a known ceiling. `splitLocationClauses` and the
 * resolver keep `III.` attached to `kerület`. `főváros` is a Budapest alias in
 * `RECORD_ALIASES_BY_COUNTRY`.
 */
import type { SupportedLanguage } from './types.js';
export interface LocalePatterns {
    language: SupportedLanguage;
    /** common words that collide with place names (single-token free-text is dropped). */
    stopNames: string[];
    /** city subdivisions ("Sector 2", "kerület") -> the parent place they resolve to. */
    subdivisions?: {
        re: RegExp;
        parentKey: string;
    }[];
    /** Depth-shape rules this locale's listings commonly follow (see
     *  {@link SpecificityTemplate}); adding coverage for a new shape is a template
     *  reference here, not new resolver code. */
    specificityTemplates?: SpecificityTemplate[];
    /** Words that name an admin tier when written next to a place ("jud. Iasi",
     *  "Pest megye", "Lagos State"): normalized cue -> the depth it selects. Only words
     *  that cannot also be the place's own distinguishing name belong here (LV
     *  "novads" is excluded: state cities and municipalities share names). */
    tierCues?: {
        depth: number;
        words: string[];
    }[];
    /** Job-location phrases that, directly before a foreign country name, make a bare
     *  mention a real location ("based in Uganda"); `negators` directly before the phrase
     *  cancel it ("not based in Uganda"). A bare "in" is not enough: "clients in Uganda"
     *  is not a job location. Normalized, per locale: phrasing differs by language. */
    countryPrepositions?: {
        phrases: string[];
        negators: string[];
    };
}
/**
 * Depth-shape rule for a duplicate-name collision between a place and its own
 * like-named ancestor (e.g. depth-2 "Bucharest" vs. depth-1 "București", both
 * matching the literal span "bucharest"). The generic disambiguation tie-break
 * prefers the coarser candidate — right for genuinely ambiguous same-named
 * places, wrong here since the mention is naming the specific place. When the
 * coarser candidate's own ancestor at `contextDepth` is *separately* resolved
 * elsewhere in the same text (already named explicitly, so it isn't standing
 * in for the specific place), the deeper candidate wins instead.
 *
 * Locales opt in by listing the named templates that match their common
 * listing conventions. Coverage for a new shape (a locale with a different
 * hierarchy depth, or a different common trailing qualifier) is a matter of
 * writing a new `pattern` string below, not a resolver code change.
 */
export interface SpecificityTemplate {
    name: string;
    /** Depth shape, e.g. "{DEPTH_2},{DEPTH_0}" — resolve to the first depth once
     *  the second depth is separately present elsewhere in the same text. */
    pattern: string;
    descendantDepth: number;
    contextDepth: number;
}
/** "{city}, {country}" — the near-universal job-listing convention. */
export declare const TEMPLATE_CITY_COUNTRY: SpecificityTemplate;
export declare const DISTRICT_ORDINAL = "(?:(?=[IVX])(?:XX(?:I{1,3})?|X?(?:IX|IV|V?I{0,3}))|(?:[1-9]|1\\d|2[0-3]))";
export declare const LOCALE_PATTERNS: readonly LocalePatterns[];
export declare const STOP_NAMES: ReadonlySet<string>;
export declare const SUBDIVISIONS: readonly {
    re: RegExp;
    parentKey: string;
}[];
/** Canonical keys of countries whose names are also ordinary words or given names
 *  (Jordan, Chad, Turkey...). A bare mention in prose is never trusted for these,
 *  even when `trustBareForeignCountry` is set; they need a structured field, a country
 *  cue or location shape. */
export declare const COMMON_WORD_COUNTRIES: ReadonlySet<string>;
/** language -> normalized cue word -> admin depth it selects (per locale: the same
 *  word can name different tiers in different countries). */
export declare const TIER_CUES: ReadonlyMap<SupportedLanguage, ReadonlyMap<string, number>>;
export declare const COUNTRY_PREPOSITIONS: ReadonlyMap<SupportedLanguage, {
    phrases: ReadonlyMap<number, ReadonlySet<string>>;
    negators: ReadonlySet<string>;
}>;
/** language -> its opted-in specificity templates (per-locale, not merged flat —
 *  depth semantics differ by country, so a template must only apply to its own). */
export declare const SPECIFICITY_TEMPLATES: ReadonlyMap<SupportedLanguage, readonly SpecificityTemplate[]>;
