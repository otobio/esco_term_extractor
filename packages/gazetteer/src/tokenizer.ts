/**
 * Clause tokenizer owned by the package (mirrors the host app's) so the package can
 * go raw text → clauses → locations standalone (used by the resolve-location CLI).
 * The resolver itself takes pre-split clauses; the host tokenizes in production.
 *
 * Splits on line breaks, common punctuation/bullets/slashes, and the "and"/"or"
 * conjunctions across en/ro/hu/et (whole words only). `splitLocationClauses` first
 * keeps a tier-cue word's period or colon ("jud. Alba", "Județ: Alba") from splitting the cue off its name.
 */
import { normalizeText } from './normalize.js';
import { DISTRICT_ORDINAL, TIER_CUES } from './patterns.js';
import type { Clause } from './types.js';

const CLAUSE_SPLIT = /[\r\n\t.,;:•·▪‣◦•|/]+|\s+(?:and|or|și|si|sau|és|es|vagy|ja|või|voi)\s+/giu;

/** Split a block of text into trimmed, non-empty clauses. */
export function splitClauses(text: string, source: string): Clause[] {
  if (!text) return [];
  const out: Clause[] = [];
  for (const raw of text.split(CLAUSE_SPLIT)) {
    const clause = raw.trim();
    if (clause.length < 2) continue;
    out.push({ text: clause.length > 160 ? clause.slice(0, 160) : clause, source });
  }
  return out;
}

const CUE_WORDS = new Set([...TIER_CUES.values()].flatMap((cues) => [...cues.keys()]));
const CUE_PUNCTUATION = /(\p{L}+)[.:]+(\s*)(?=\p{L})/gu;

const ORDINAL_DOT = '\u2024';
const DISTRICT_PUNCTUATION = new RegExp(`(?<![\\p{L}\\d])(${DISTRICT_ORDINAL})\\.(\\s*)(?=ker[uü]let)`, 'giu');

export function splitLocationClauses(text: string, source: string): Clause[] {
  const joined = text
    .replace(CUE_PUNCTUATION, (m, word: string, gap: string) =>
      CUE_WORDS.has(normalizeText(word)) ? `${word}${gap || ' '}` : m,
    )
    .replace(DISTRICT_PUNCTUATION, `$1${ORDINAL_DOT}$2`);
  return splitClauses(joined, source).map((c) => ({ ...c, text: c.text.replaceAll(ORDINAL_DOT, '.') }));
}
