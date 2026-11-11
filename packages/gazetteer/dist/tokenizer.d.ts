import type { Clause } from './types.js';
/** Split a block of text into trimmed, non-empty clauses. */
export declare function splitClauses(text: string, source: string): Clause[];
export declare function splitLocationClauses(text: string, source: string): Clause[];
