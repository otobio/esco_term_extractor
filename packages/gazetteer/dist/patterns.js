const DEPTH_PATTERN_RE = /^\{DEPTH_(\d+)\},\{DEPTH_(\d+)\}$/;
function specificityTemplate(name, pattern) {
    const m = DEPTH_PATTERN_RE.exec(pattern);
    if (!m)
        throw new Error(`specificityTemplate ${name}: pattern must look like "{DEPTH_2},{DEPTH_0}", got "${pattern}"`);
    return { name, pattern, descendantDepth: Number(m[1]), contextDepth: Number(m[2]) };
}
/** "{city}, {country}" — the near-universal job-listing convention. */
export const TEMPLATE_CITY_COUNTRY = specificityTemplate('city_country', '{DEPTH_2},{DEPTH_0}');
// --------------------------------------------------------------------------- RO
const RO = {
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
const HU = {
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
const ET = {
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
const NG = {
    language: 'ng',
    countryPrepositions: { phrases: ['based in', 'located in', 'location in', 'position in', 'work in', 'working in'], negators: ['not', 'no'] },
    tierCues: [
        { depth: 0, words: ['country'] },
        { depth: 1, words: ['state'] },
    ],
    stopNames: ['delta', 'plateau', 'niger'],
};
// --------------------------------------------------------------------------- LV
const LV = {
    language: 'lv',
    stopNames: [],
    tierCues: [
        { depth: 0, words: ['country', 'valsts'] },
        { depth: 1, words: ['county'] },
        { depth: 2, words: ['pilseta', 'pilsetas', 'ciems', 'ciema'] },
    ],
};
// --------------------------------------------------------------------------- LT
const LT = {
    language: 'lt',
    stopNames: [],
    tierCues: [
        { depth: 0, words: ['country', 'salis'] },
        { depth: 1, words: ['apskritis', 'apskrities', 'county'] },
        { depth: 2, words: ['miestas', 'miesto', 'miestelis', 'miestelio', 'savivaldybe', 'savivaldybes'] },
    ],
};
// ------------------------------------------------------------------- merged view
export const LOCALE_PATTERNS = [RO, HU, ET, NG, LV, LT];
export const STOP_NAMES = new Set(LOCALE_PATTERNS.flatMap((l) => l.stopNames));
export const SUBDIVISIONS = LOCALE_PATTERNS.flatMap((l) => l.subdivisions ?? []);
/** Canonical keys of countries whose names are also ordinary words or given names
 *  (Jordan, Chad, Turkey...). A bare mention in prose is never trusted for these,
 *  even when `trustBareForeignCountry` is set; they need a structured field, a country
 *  cue or location shape. */
export const COMMON_WORD_COUNTRIES = new Set(['jordan', 'chad', 'turkey', 'georgia', 'chile', 'mali', 'peru', 'guinea', 'jersey', 'panama'].map((name) => `location:depth0:${name}`));
/** language -> normalized cue word -> admin depth it selects (per locale: the same
 *  word can name different tiers in different countries). */
export const TIER_CUES = new Map(LOCALE_PATTERNS.map((l) => [
    l.language,
    new Map((l.tierCues ?? []).flatMap(({ depth, words }) => words.map((w) => [w, depth]))),
]));
function phrasesByLength(phrases) {
    const byLength = new Map();
    for (const phrase of phrases) {
        const n = phrase.split(' ').length;
        const set = byLength.get(n);
        if (set)
            set.add(phrase);
        else
            byLength.set(n, new Set([phrase]));
    }
    return byLength;
}
export const COUNTRY_PREPOSITIONS = new Map(LOCALE_PATTERNS.filter((l) => l.countryPrepositions).map((l) => [
    l.language,
    { phrases: phrasesByLength(l.countryPrepositions.phrases), negators: new Set(l.countryPrepositions.negators) },
]));
/** language -> its opted-in specificity templates (per-locale, not merged flat —
 *  depth semantics differ by country, so a template must only apply to its own). */
export const SPECIFICITY_TEMPLATES = new Map(LOCALE_PATTERNS.map((l) => [l.language, l.specificityTemplates ?? []]));
