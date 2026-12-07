/**
 * Types owned by the gazetteer package. Structurally identical to the host app's
 * shared types (TS is structural), so values cross the boundary without adapters.
 * The gazetteer only ever deals with the `location` bucket and its own `gazetteer`
 * method, so those fields are narrowed to exactly what it produces/consumes.
 */
export type SupportedLanguage = 'ro' | 'en' | 'hu' | 'et' | 'lv' | 'lt' | 'ng' | 'global';
/** A clause of input text (the host app tokenizes; the gazetteer consumes). */
export interface Clause {
    text: string;
    source: string;
}
/** A single piece of evidence supporting a match. */
export interface MatchEvidence {
    clause: string;
    method: 'gazetteer';
    score: number;
}
/** A canonical location term the gazetteer can be seeded from (legacy JSON path). */
export interface DictionaryTerm {
    canonicalKey: string;
    bucket: 'location';
    termType: string;
    displayName: string;
    value: string;
    languageCode: SupportedLanguage;
    aliases: string[];
}
/** A resolved location term returned by the resolver. */
export interface ExtractedTerm {
    bucket: 'location';
    canonicalKey: string;
    displayName: string;
    termType: string;
    languageCode: SupportedLanguage;
    /** Best confidence in [0, 1] across all supporting evidence. */
    score: number;
    method: 'gazetteer';
    evidence: MatchEvidence[];
    /** Admin ancestors of a directly matched place, nearest first. Absent on entries
     *  added only by hierarchy expansion. */
    ancestors?: string[];
    /** Set only when neighbour expansion is requested: why this entry is present. */
    relation?: 'direct' | 'ancestor' | 'neighbour';
    /** Neighbour entries only: key of the matched (or lifted parent) place they border. */
    neighbourOf?: string;
}
export interface NeighbourOptions {
    /** Non-negative integer; 0 disables expansion. */
    hops: number;
    /** Also expand from a directly matched settlement through its parent unit. */
    liftFromSettlement?: boolean;
    /** `strong` anchors only on structured input or tier-cued mentions (body text). */
    anchors?: 'any' | 'strong';
}
export type ForeignPolicy = 'drop' | 'keep';
export interface ResolveOptions {
    neighbours?: NeighbourOptions;
    foreign?: ForeignPolicy;
    trustBareForeignCountry?: boolean;
}
