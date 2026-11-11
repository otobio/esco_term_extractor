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
    exonyms: { bucharest: 'location:depth2:bucuresti' },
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
    subdivisions: [{ re: /\bsector\s*([1-6])\b/gi, parentKey: 'location:depth2:bucuresti' }],
};
// --------------------------------------------------------------------------- HU
const HU = {
    language: 'hu',
    tierCues: [
        { depth: 1, words: ['megye', 'megyei', 'megyeben', 'megyebe', 'megyenek', 'county'] },
        { depth: 2, words: ['varos', 'varosban', 'varosa', 'kozseg', 'kozsegben', 'telepules'] },
    ],
    majorCities: {
        budapest: 'fovaros',
        debrecen: 'hajdu_bihar',
        szeged: 'csongrad_csanad',
        miskolc: 'borsod_abauj_zemplen',
        pecs: 'baranya',
        gyor: 'gyor_moson_sopron',
        nyiregyhaza: 'szabolcs_szatmar_bereg',
        kecskemet: 'bacs_kiskun',
        szekesfehervar: 'fejer',
        szombathely: 'vas',
        szolnok: 'jasz_nagykun_szolnok',
        tatabanya: 'komarom_esztergom',
        kaposvar: 'somogy',
        bekescsaba: 'bekes',
        veszprem: 'veszprem',
        zalaegerszeg: 'zala',
        eger: 'heves',
        szekszard: 'tolna',
        salgotarjan: 'nograd',
    },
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
    // "III. kerület" / "kerület" (Budapest districts).
    subdivisions: [{ re: /\bker[uü]let\b/gi, parentKey: 'location:depth2:fovaros' }],
};
// --------------------------------------------------------------------------- ET
const ET = {
    language: 'et',
    tierCues: [
        { depth: 1, words: ['maakond', 'maakonna', 'maakonnas', 'maakonnast', 'maakonda', 'maakonnale', 'county'] },
        { depth: 2, words: ['linn', 'linna', 'linnas', 'vald', 'valla', 'vallas'] },
    ],
    // Tallinn is stored bare; the other seats are stored as "<City> linn" depth-2
    // municipalities (already trusted containers), so their bare seat name is exposed
    // as an exonym rather than a (dead) major-city promotion.
    majorCities: { tallinn: 'harju_maakond' },
    exonyms: {
        tartu: 'location:depth2:tartu_linn_tartu_maakond',
        narva: 'location:depth2:narva_linn_ida_viru_maakond',
        parnu: 'location:depth2:parnu_linn_parnu_maakond',
        viljandi: 'location:depth2:viljandi_linn_viljandi_maakond',
        voru: 'location:depth2:voru_linn_voru_maakond',
        'kohtla jarve': 'location:depth2:kohtla_jarve_linn_ida_viru_maakond',
        rakvere: 'location:depth2:rakvere_linn_laane_viru_maakond',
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
const NG = {
    language: 'ng',
    tierCues: [{ depth: 1, words: ['state'] }],
    majorCities: {
        ikeja: 'lagos',
        abuja: 'federal_capital_territory',
        'port harcourt': 'rivers',
        uyo: 'akwa_ibom',
        maiduguri: 'borno',
        numan: 'adamawa',
    },
    stopNames: ['delta', 'plateau', 'niger'],
};
// --------------------------------------------------------------------------- LV
const LV = {
    language: 'lv',
    majorCities: {},
    stopNames: [],
    tierCues: [
        { depth: 1, words: ['county'] },
        { depth: 2, words: ['pilseta', 'pilsetas', 'ciems', 'ciema'] },
    ],
};
// --------------------------------------------------------------------------- LT
const LT = {
    language: 'lt',
    majorCities: {},
    stopNames: [],
    tierCues: [
        { depth: 1, words: ['apskritis', 'apskrities', 'county'] },
        { depth: 2, words: ['miestas', 'miesto', 'miestelis', 'miestelio', 'savivaldybe', 'savivaldybes'] },
    ],
};
// ------------------------------------------------------------------- merged view
export const LOCALE_PATTERNS = [RO, HU, ET, NG, LV, LT];
export const MAJOR_CITIES = new Map(LOCALE_PATTERNS.flatMap((l) => Object.entries(l.majorCities)));
export const STOP_NAMES = new Set(LOCALE_PATTERNS.flatMap((l) => l.stopNames));
export const SUBDIVISIONS = LOCALE_PATTERNS.flatMap((l) => l.subdivisions ?? []);
/** normalized exonym -> canonical key (merged across locales). */
export const EXONYMS = new Map(LOCALE_PATTERNS.flatMap((l) => Object.entries(l.exonyms ?? {})));
/** language -> normalized cue word -> admin depth it selects (per locale: the same
 *  word can name different tiers in different countries). */
export const TIER_CUES = new Map(LOCALE_PATTERNS.map((l) => [
    l.language,
    new Map((l.tierCues ?? []).flatMap(({ depth, words }) => words.map((w) => [w, depth]))),
]));
/** language -> its opted-in specificity templates (per-locale, not merged flat —
 *  depth semantics differ by country, so a template must only apply to its own). */
export const SPECIFICITY_TEMPLATES = new Map(LOCALE_PATTERNS.map((l) => [l.language, l.specificityTemplates ?? []]));
