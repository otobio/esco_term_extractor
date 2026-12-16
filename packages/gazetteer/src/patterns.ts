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
  subdivisions?: { re: RegExp; parentKey: string }[];
  /** Depth-shape rules this locale's listings commonly follow (see
   *  {@link SpecificityTemplate}); adding coverage for a new shape is a template
   *  reference here, not new resolver code. */
  specificityTemplates?: SpecificityTemplate[];
  /** Words that name an admin tier when written next to a place ("jud. Iasi",
   *  "Pest megye", "Lagos State"): normalized cue -> the depth it selects. Only words
   *  that cannot also be the place's own distinguishing name belong here (LV
   *  "novads" is excluded: state cities and municipalities share names). */
  tierCues?: { depth: number; words: string[] }[];
  /** Job-location phrases that, directly before a foreign country name, make a bare
   *  mention a real location ("based in Uganda"); `negators` directly before the phrase
   *  cancel it ("not based in Uganda"). A bare "in" is not enough: "clients in Uganda"
   *  is not a job location. Normalized, per locale: phrasing differs by language. */
  countryPrepositions?: { phrases: string[]; negators: string[] };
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

const DEPTH_PATTERN_RE = /^\{DEPTH_(\d+)\},\{DEPTH_(\d+)\}$/;

function specificityTemplate(name: string, pattern: string): SpecificityTemplate {
  const m = DEPTH_PATTERN_RE.exec(pattern);
  if (!m)
    throw new Error(`specificityTemplate ${name}: pattern must look like "{DEPTH_2},{DEPTH_0}", got "${pattern}"`);
  return { name, pattern, descendantDepth: Number(m[1]), contextDepth: Number(m[2]) };
}

/** "{city}, {country}" — the near-universal job-listing convention. */
export const TEMPLATE_CITY_COUNTRY = specificityTemplate('city_country', '{DEPTH_2},{DEPTH_0}');

// --------------------------------------------------------------------------- RO
const RO: LocalePatterns = {
  language: 'ro',
  countryPrepositions: { phrases: ['cu sediul in', 'locatia in', 'locatie in', 'pozitie in', 'munca in'], negators: ['nu', 'fara', 'nici'] },
  tierCues: [
    { depth: 0, words: ['country', 'tara'] },
    { depth: 1, words: ['judet', 'judetul', 'judetului', 'jud', 'county'] },
    { depth: 2, words: ['comuna', 'comunei', 'oras', 'orasul', 'orasului', 'municipiul', 'municipiului'] },
  ],
  specificityTemplates: [TEMPLATE_CITY_COUNTRY],
  stopNames: [
    'centru',
    'vest',
    'est',
    'nord',
    'sud',
    'mijloc',
    'alba',
    'mare',
    'mica',
    'micu',
    'noua',
    'nou',
    'vechi',
    'veche',
    'lunga',
    'lung',
    'verde',
    'rosu',
    'rosie',
    'negru',
    'neagra',
    'frumoasa',
    'seaca',
    'adanca',
    'luna',
    'fata',
    'munca',
    'masina',
    'casa',
    'deal',
    'dealu',
    'vale',
    'valea',
    'apa',
    'camp',
    'campu',
    'padure',
    'padurea',
    'gura',
    'varf',
    'varfu',
    'izvor',
    'izvoru',
    'balta',
    'movila',
    'poiana',
    'lunca',
    'magina',
    'ostrov',
    'ferma',
    'gara',
    'piata',
    'strada',
    'drum',
    'pod',
    'moara',
    'biserica',
    'scoala',
    'spital',
    'parc',
    'lac',
    'limba',
    'viata',
    'tara',
    'lume',
    'floare',
    'brad',
    'plop',
    'salcia',
    'cruce',
    'pentru',
    'tau',
    'legii',
    'independenta',
    'unirea',
    'victoria',
    'libertatii',
  ],
};

// --------------------------------------------------------------------------- HU
const ROMAN_1_23 = '(?=[IVX])(?:XX(?:I{1,3})?|X?(?:IX|IV|V?I{0,3}))';
const ARABIC_1_23 = '(?:[1-9]|1\\d|2[0-3])';

export const DISTRICT_ORDINAL = `(?:${ROMAN_1_23}|${ARABIC_1_23})`;

const HU: LocalePatterns = {
  language: 'hu',
  tierCues: [
    { depth: 0, words: ['country', 'orszag'] },
    { depth: 1, words: ['megye', 'megyei', 'megyeben', 'megyebe', 'megyenek', 'county'] },
    { depth: 2, words: ['varos', 'varosban', 'varosa', 'kozseg', 'kozsegben', 'telepules'] },
  ],
  subdivisions: [
    { re: new RegExp(`^${DISTRICT_ORDINAL}\\.\\s*ker[uü]let\\b`, 'gi'), parentKey: 'location:depth2:budapest_budapest' },
  ],
  stopNames: [
    'uj',
    'nagy',
    'kis',
    'also',
    'felso',
    'kozep',
    'puszta',
    'falu',
    'varos',
    'telep',
    'hegy',
    'to',
    'viz',
    'ut',
    'ter',
    'haz',
    'kert',
    'sziget',
    'part',
    'mezo',
    'erdo',
    'patak',
    'volgy',
    'domb',
    'ret',
    'liget',
    'ujfalu',
    'megye',
    'kerulet',
  ],
};

// --------------------------------------------------------------------------- ET
const ET: LocalePatterns = {
  language: 'et',
  tierCues: [
    { depth: 0, words: ['country', 'riik'] },
    { depth: 1, words: ['maakond', 'maakonna', 'maakonnas', 'maakonnast', 'maakonda', 'maakonnale', 'county'] },
    { depth: 2, words: ['linn', 'linna', 'linnas', 'vald', 'valla', 'vallas'] },
  ],
  stopNames: [
    'uus',
    'vana',
    'suur',
    'vaike',
    'linn',
    'vald',
    'kula',
    'alevik',
    'alev',
    'jarv',
    'magi',
    'mets',
    'metsa',
    'oja',
    'soo',
    'laane',
    'ida',
    'pohja',
    'kesk',
    'nomme',
    'ranna',
    'mae',
    'oru',
    'maakond',
  ],
};

// --------------------------------------------------------------------------- NG
// Nigeria: 2 tiers (state > LGA-leaf). States are containers (trusted bare); the
// well-known cities are LGA leaves promoted to their state. Several state names ARE
// common English words (Delta, Plateau, Niger) — listed as stop-names so a bare
// free-text mention is not a location signal (a corroborated one still resolves).
const NG: LocalePatterns = {
  language: 'ng',
  countryPrepositions: { phrases: ['based in', 'located in', 'location in', 'position in', 'work in', 'working in'], negators: ['not', 'no'] },
  tierCues: [
    { depth: 0, words: ['country'] },
    { depth: 1, words: ['state'] },
  ],
  stopNames: ['delta', 'plateau', 'niger'],
};

// --------------------------------------------------------------------------- LV
const LV: LocalePatterns = {
  language: 'lv',
  stopNames: [],
  tierCues: [
    { depth: 0, words: ['country', 'valsts'] },
    { depth: 1, words: ['county'] },
    { depth: 2, words: ['pilseta', 'pilsetas', 'ciems', 'ciema'] },
  ],
};

// --------------------------------------------------------------------------- LT
const LT: LocalePatterns = {
  language: 'lt',
  stopNames: [],
  tierCues: [
    { depth: 0, words: ['country', 'salis'] },
    { depth: 1, words: ['apskritis', 'apskrities', 'county'] },
    { depth: 2, words: ['miestas', 'miesto', 'miestelis', 'miestelio', 'savivaldybe', 'savivaldybes'] },
  ],
};

// ------------------------------------------------------------------- merged view
export const LOCALE_PATTERNS: readonly LocalePatterns[] = [RO, HU, ET, NG, LV, LT];

export const STOP_NAMES: ReadonlySet<string> = new Set(LOCALE_PATTERNS.flatMap((l) => l.stopNames));

export const SUBDIVISIONS: readonly { re: RegExp; parentKey: string }[] = LOCALE_PATTERNS.flatMap(
  (l) => l.subdivisions ?? [],
);

/** Canonical keys of countries whose names are also ordinary words or given names
 *  (Jordan, Chad, Turkey...). A bare mention in prose is never trusted for these,
 *  even when `trustBareForeignCountry` is set; they need a structured field, a country
 *  cue or location shape. */
export const COMMON_WORD_COUNTRIES: ReadonlySet<string> = new Set(
  ['jordan', 'chad', 'turkey', 'georgia', 'chile', 'mali', 'peru', 'guinea', 'jersey', 'panama'].map(
    (name) => `location:depth0:${name}`,
  ),
);

/** language -> normalized cue word -> admin depth it selects (per locale: the same
 *  word can name different tiers in different countries). */
export const TIER_CUES: ReadonlyMap<SupportedLanguage, ReadonlyMap<string, number>> = new Map(
  LOCALE_PATTERNS.map((l) => [
    l.language,
    new Map((l.tierCues ?? []).flatMap(({ depth, words }) => words.map((w) => [w, depth] as const))),
  ]),
);

function phrasesByLength(phrases: string[]): ReadonlyMap<number, ReadonlySet<string>> {
  const byLength = new Map<number, Set<string>>();
  for (const phrase of phrases) {
    const n = phrase.split(' ').length;
    const set = byLength.get(n);
    if (set) set.add(phrase);
    else byLength.set(n, new Set([phrase]));
  }
  return byLength;
}

export const COUNTRY_PREPOSITIONS: ReadonlyMap<SupportedLanguage, { phrases: ReadonlyMap<number, ReadonlySet<string>>; negators: ReadonlySet<string> }> =
  new Map(
    LOCALE_PATTERNS.filter((l) => l.countryPrepositions).map((l) => [
      l.language,
      { phrases: phrasesByLength(l.countryPrepositions!.phrases), negators: new Set(l.countryPrepositions!.negators) },
    ]),
  );

/** language -> its opted-in specificity templates (per-locale, not merged flat —
 *  depth semantics differ by country, so a template must only apply to its own). */
export const SPECIFICITY_TEMPLATES: ReadonlyMap<SupportedLanguage, readonly SpecificityTemplate[]> = new Map(
  LOCALE_PATTERNS.map((l) => [l.language, l.specificityTemplates ?? []]),
);
