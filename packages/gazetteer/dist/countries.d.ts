import type { CountryDef } from './location-store.js';
export interface CountryInfoRow {
    iso: string;
    name: string;
    geonameId: string;
    languages: string[];
}
export interface DroppedSurface {
    surface: string;
    isos: string[];
}
export interface MergeReport {
    dropped: DroppedSurface[];
}
export declare const EXCLUDED_SURFACES: ReadonlySet<string>;
export declare function parseCountryInfo(text: string): CountryInfoRow[];
export declare function loadCountryAltNames(altNamesPath: string, info: CountryInfoRow[]): Promise<Map<string, string[]>>;
export declare function mergeCountries(info: CountryInfoRow[], altNames: Map<string, string[]>, overrides: CountryDef[], excluded?: ReadonlySet<string>): {
    countries: CountryDef[];
    report: MergeReport;
};
export declare function reportCollisions(countries: CountryDef[], existing: Map<string, string[]>): string[];
