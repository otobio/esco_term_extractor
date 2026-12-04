/**
 * Location patterns, organized per locale so every supported language contributes
 * its own data and adding a locale is a single self-contained block. The gazetteer
 * consumes the MERGED views (`MAJOR_CITIES`, `STOP_NAMES`, `SUBDIVISIONS`) because
 * a posting in one language may still name a place in another.
 *
 * The structural resolver logic (corroboration, admin-level, county-seat,
 * abstention, hierarchy) is language-agnostic; these lists only add per-locale
 * precision/recall and are the place to extend as coverage grows.
 *
 * Only `subdivisions` runs against the production binary; `majorCities` and `exonyms`
 * are applied by the legacy `GazetteerIndex` alone. The HU `kerület` rule needs a district
 * identifier (Roman I–XXIII or dotted 1–23) at the start of the clause, so bare `kerület`
 * and "Miskolc 1. kerület" abstain; "Miskolc, 1. kerület" (comma-separated) is a known
 * ceiling. `splitLocationClauses` and the resolver keep `III.` attached to `kerület`.
 * `főváros` is a build-time Budapest alias in
 * `RECORD_ALIASES_BY_COUNTRY` (location-store.ts).
 */
import type { SupportedLanguage } from './types.js';

export interface LocalePatterns {
  language: SupportedLanguage;
  /** normalized city name -> the slug of the parent subdivision it sits under
   *  (matched against an ancestor's `location:<...>:<slug>`, e.g. its county/state). */
  majorCities: Record<string, string>;
  /** common words that collide with place names (single-token free-text is dropped). */
  stopNames: string[];
  /** city subdivisions ("Sector 2", "kerület") -> the parent place they resolve to. */
  subdivisions?: { re: RegExp; parentKey: string }[];
  /** foreign / alternate-language names -> the canonical key they denote
   *  ("bucharest" -> location:depth2:bucharest_bucuresti). Injected as extra exact surfaces so
   *  an exonym resolves to the same place as its native name. */
  exonyms?: Record<string, string>;
  /** Depth-shape rules this locale's listings commonly follow (see
   *  {@link SpecificityTemplate}); adding coverage for a new shape is a template
   *  reference here, not new resolver code. */
  specificityTemplates?: SpecificityTemplate[];
  /** Words that name an admin tier when written next to a place ("jud. Iasi",
   *  "Pest megye", "Lagos State"): normalized cue -> the depth it selects. Only words
   *  that cannot also be the place's own distinguishing name belong here (LV
   *  "novads" is excluded: state cities and municipalities share names). */
  tierCues?: { depth: number; words: string[] }[];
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
  tierCues: [
    { depth: 1, words: ['judet', 'judetul', 'judetului', 'jud', 'county'] },
    { depth: 2, words: ['comuna', 'comunei', 'oras', 'orasul', 'orasului', 'municipiul', 'municipiului'] },
  ],
  majorCities: {
    'cluj napoca': 'cluj',
    timisoara: 'timis',
    iasi: 'iasi',
    constanta: 'constanta',
    craiova: 'dolj',
    brasov: 'brasov',
    galati: 'galati',
    ploiesti: 'prahova',
    oradea: 'bihor',
    braila: 'braila',
    arad: 'arad',
    pitesti: 'arges',
    sibiu: 'sibiu',
    bacau: 'bacau',
    'targu mures': 'mures',
    'baia mare': 'maramures',
    buzau: 'buzau',
    botosani: 'botosani',
    'satu mare': 'satu_mare',
    'ramnicu valcea': 'valcea',
    suceava: 'suceava',
    'piatra neamt': 'neamt',
    'drobeta turnu severin': 'mehedinti',
    focsani: 'vrancea',
    targoviste: 'dambovita',
    resita: 'caras_severin',
    tulcea: 'tulcea',
    slatina: 'olt',
    calarasi: 'calarasi',
    'alba iulia': 'alba',
    giurgiu: 'giurgiu',
    deva: 'hunedoara',
    hunedoara: 'hunedoara',
    zalau: 'salaj',
    'sfantu gheorghe': 'covasna',
    bistrita: 'bistrita_nasaud',
    vaslui: 'vaslui',
    slobozia: 'ialomita',
    alexandria: 'teleorman',
    'miercurea ciuc': 'harghita',
    // Notable non-seat towns (trusted bare like the county seats). Ambiguous names
    // (turda, onesti also exist elsewhere) promote only under the parent named here.
    barlad: 'vaslui',
    mioveni: 'arges',
    turda: 'cluj',
    medias: 'sibiu',
    onesti: 'bacau',
    // Bucharest-ring towns (very common in RO tech postings).
    otopeni: 'ilfov',
    voluntari: 'ilfov',
    buftea: 'ilfov',
    chiajna: 'ilfov',
    'popesti leordeni': 'ilfov',
  },
  exonyms: { bucharest: 'location:depth2:bucharest_bucuresti' },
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
    { depth: 1, words: ['megye', 'megyei', 'megyeben', 'megyebe', 'megyenek', 'county'] },
    { depth: 2, words: ['varos', 'varosban', 'varosa', 'kozseg', 'kozsegben', 'telepules'] },
  ],
  majorCities: {
    budapest: 'budapest',
    debrecen: 'hajdu_bihar',
    szeged: 'csongrad_megye',
    miskolc: 'borsod_abauj_zemplen_county',
    pecs: 'baranya_county',
    gyor: 'gyor_moson_sopron_megye',
    nyiregyhaza: 'szabolcs_szatmar_bereg',
    kecskemet: 'bacs_kiskun_county',
    szekesfehervar: 'fejer_megye',
    szombathely: 'vas_megye',
    szolnok: 'jasz_nagykun_szolnok',
    tatabanya: 'komarom_esztergom',
    kaposvar: 'somogy_megye',
    bekescsaba: 'bekes_county',
    veszprem: 'veszprem_megye',
    zalaegerszeg: 'zala_megye',
    eger: 'heves_megye',
    szekszard: 'tolna_megye',
    salgotarjan: 'nograd_megye',
  },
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
    { depth: 1, words: ['maakond', 'maakonna', 'maakonnas', 'maakonnast', 'maakonda', 'maakonnale', 'county'] },
    { depth: 2, words: ['linn', 'linna', 'linnas', 'vald', 'valla', 'vallas'] },
  ],
  // Tallinn is stored bare; the other seats are stored as "<City> linn" depth-2
  // municipalities (already trusted containers), so their bare seat name is exposed
  // as an exonym rather than a (dead) major-city promotion.
  majorCities: { tallinn: 'harjumaa' },
  exonyms: {
    tartu: 'location:depth2:tartu_tartumaa',
    narva: 'location:depth2:narva_ida_virumaa',
    parnu: 'location:depth2:parnu_parnumaa',
    viljandi: 'location:depth2:viljandi_viljandimaa',
    voru: 'location:depth2:voru_vorumaa',
    'kohtla jarve': 'location:depth2:kohtla_jarve_ida_virumaa',
    rakvere: 'location:depth2:rakvere_laane_virumaa',
  },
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
  tierCues: [{ depth: 1, words: ['state'] }],
  majorCities: {
    ikeja: 'lagos_state',
    abuja: 'federal_capital_territory',
    'port harcourt': 'rivers_state',
    uyo: 'akwa_ibom_state',
    maiduguri: 'borno_state',
    numan: 'adamawa_state',
  },
  stopNames: ['delta', 'plateau', 'niger'],
};

// --------------------------------------------------------------------------- LV
const LV: LocalePatterns = {
  language: 'lv',
  majorCities: {},
  stopNames: [],
  tierCues: [
    { depth: 1, words: ['county'] },
    { depth: 2, words: ['pilseta', 'pilsetas', 'ciems', 'ciema'] },
  ],
};

// --------------------------------------------------------------------------- LT
const LT: LocalePatterns = {
  language: 'lt',
  majorCities: {},
  stopNames: [],
  tierCues: [
    { depth: 1, words: ['apskritis', 'apskrities', 'county'] },
    { depth: 2, words: ['miestas', 'miesto', 'miestelis', 'miestelio', 'savivaldybe', 'savivaldybes'] },
  ],
};

// ------------------------------------------------------------------- merged view
export const LOCALE_PATTERNS: readonly LocalePatterns[] = [RO, HU, ET, NG, LV, LT];

export const MAJOR_CITIES: ReadonlyMap<string, string> = new Map(
  LOCALE_PATTERNS.flatMap((l) => Object.entries(l.majorCities)),
);

export const STOP_NAMES: ReadonlySet<string> = new Set(LOCALE_PATTERNS.flatMap((l) => l.stopNames));

export const SUBDIVISIONS: readonly { re: RegExp; parentKey: string }[] = LOCALE_PATTERNS.flatMap(
  (l) => l.subdivisions ?? [],
);

/** normalized exonym -> canonical key (merged across locales). */
export const EXONYMS: ReadonlyMap<string, string> = new Map(
  LOCALE_PATTERNS.flatMap((l) => Object.entries(l.exonyms ?? {})),
);

/** language -> normalized cue word -> admin depth it selects (per locale: the same
 *  word can name different tiers in different countries). */
export const TIER_CUES: ReadonlyMap<SupportedLanguage, ReadonlyMap<string, number>> = new Map(
  LOCALE_PATTERNS.map((l) => [
    l.language,
    new Map((l.tierCues ?? []).flatMap(({ depth, words }) => words.map((w) => [w, depth] as const))),
  ]),
);

/** language -> its opted-in specificity templates (per-locale, not merged flat —
 *  depth semantics differ by country, so a template must only apply to its own). */
export const SPECIFICITY_TEMPLATES: ReadonlyMap<SupportedLanguage, readonly SpecificityTemplate[]> = new Map(
  LOCALE_PATTERNS.map((l) => [l.language, l.specificityTemplates ?? []]),
);
