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
import { normalizeText, words } from './normalize.js';
import type { SpecificityTemplate } from './patterns.js';
import { COMMON_WORD_COUNTRIES, COUNTRY_PREPOSITIONS, DISTRICT_ORDINAL, SPECIFICITY_TEMPLATES, STOP_NAMES, SUBDIVISIONS, TIER_CUES } from './patterns.js';
import type { Clause, ExtractedTerm, MatchEvidence, NeighbourOptions, ResolveOptions, SupportedLanguage } from './types.js';

export interface GazetteerConfig {
  maxPerBucket: number;
  fuzzyMinLen: number;
  enableFuzzy: boolean;
  enableHierarchyExpansion: boolean;
  neighbourHops: number;
  scores: { structured: number; exact: number; fuzzy: number; inferred: number; neighbour: number };
  stopNames: ReadonlySet<string>;
  subdivisions: readonly { re: RegExp; parentKey: string }[];
  specificityTemplates: ReadonlyMap<SupportedLanguage, readonly SpecificityTemplate[]>;
  tierCues: ReadonlyMap<SupportedLanguage, ReadonlyMap<string, number>>;
  commonWordCountries: ReadonlySet<string>;
  countryPrepositions: ReadonlyMap<SupportedLanguage, { phrases: ReadonlyMap<number, ReadonlySet<string>>; negators: ReadonlySet<string> }>;
}

export const GAZETTEER_CONFIG: GazetteerConfig = {
  maxPerBucket: 8,
  fuzzyMinLen: 5,
  enableFuzzy: false,
  enableHierarchyExpansion: true,
  neighbourHops: 0,
  scores: { structured: 0.99, exact: 0.95, fuzzy: 0.8, inferred: 0.75, neighbour: 0.6 },
  stopNames: STOP_NAMES,
  subdivisions: SUBDIVISIONS,
  specificityTemplates: SPECIFICITY_TEMPLATES,
  tierCues: TIER_CUES,
  commonWordCountries: COMMON_WORD_COUNTRIES,
  countryPrepositions: COUNTRY_PREPOSITIONS,
};

const MAX_NGRAM = 5;

function baseName(displayName: string): string {
  const comma = displayName.indexOf(',');
  return normalizeText(comma >= 0 ? displayName.slice(0, comma) : displayName);
}

interface Mention {
  idxs: number[];
  spanWords: number;
  fuzzy: boolean;
  source: 'structured' | 'text';
  text: string;
  cued?: boolean;
  cueInSpan?: boolean;
  locationShaped?: boolean;
  prepositionCued?: boolean;
}

interface Accepted {
  index: number;
  score: number;
  direct: boolean;
  evidence: MatchEvidence[];
  strong: boolean;
}

const BARE_ORDINAL = new RegExp(`^${DISTRICT_ORDINAL}$`, 'i');

function adjacentOrdinalJoin(clauses: Clause[], i: number): string | undefined {
  const next = clauses[i + 1];
  if (!next) return undefined;
  if (!BARE_ORDINAL.test(clauses[i].text)) return undefined;
  return `${clauses[i].text}. ${next.text}`;
}

const LOCATION_SHAPE_MAX_PRECEDING_WORDS = 3;

function isLocationShaped(span: string, clauses: Clause[], i: number): boolean {
  if (i === 0 || i !== clauses.length - 1) return false;
  const spansWholeClause = words(normalizeText(clauses[i].text)).join(' ') === span;
  const precedingWords = words(normalizeText(clauses[i - 1].text)).length;
  return spansWholeClause && precedingWords <= LOCATION_SHAPE_MAX_PRECEDING_WORDS;
}

const CUE_WORDS = new Set([...TIER_CUES.values()].flatMap((cues) => [...cues.keys()]));

export class GazetteerResolver {
  constructor(
    private readonly gaz: GazetteerReader,
    private readonly cfg: GazetteerConfig = GAZETTEER_CONFIG,
  ) {}

  resolve(
    clauses: Clause[],
    structuredLocation?: string,
    countryCode?: string,
    options: ResolveOptions = {},
  ): ExtractedTerm[] {
    const neighbours = this.neighbourOptions(options);
    const mentions: Mention[] = [];
    if (structuredLocation) this.scanSpans(structuredLocation, 'structured', mentions, countryCode);
    for (const [i, c] of clauses.entries()) {
      const firstNew = mentions.length;
      this.scanSpans(c.text, 'text', mentions, countryCode);
      for (const m of mentions.slice(firstNew)) m.locationShaped = isLocationShaped(m.text, clauses, i);
      this.scanSubdivisions(c.text, mentions);
      const joined = adjacentOrdinalJoin(clauses, i);
      if (joined) this.scanSubdivisions(joined, mentions);
    }
    if (!mentions.length) return [];

    const keepsForeign = !countryCode || options.foreign === 'keep';
    const inScope = (idx: number): boolean => {
      const place = this.gaz.place(idx);
      return keepsForeign || place.languageCode === countryCode || place.depth === 0;
    };
    const scoped = mentions
      .map((m) => ({ ...m, idxs: m.idxs.filter(inScope) }))
      .filter((m) => m.idxs.length);
    if (!scoped.length) return [];

    const adminInText = new Set<number>();
    for (const m of scoped) {
      for (const idx of m.idxs) {
        if (!this.gaz.isLeaf(idx)) adminInText.add(idx);
      }
    }

    const accepted = new Map<string, Accepted>();
    for (const m of scoped) {
      const gated = m.idxs.filter(
        (idx) =>
          this.accept(idx, m, adminInText) &&
          this.trustsCountry(idx, m, countryCode, options) &&
          !this.vetoedByHome(idx, m, countryCode, adminInText),
      );
      if (!gated.length) continue;
      const chosen = this.disambiguate(this.preferHome(gated, countryCode), adminInText);
      const score =
        m.source === 'structured'
          ? this.cfg.scores.structured
          : m.fuzzy
            ? this.cfg.scores.fuzzy
            : this.cfg.scores.exact;
      const strong = m.source === 'structured' || !!m.cued || !!m.cueInSpan;
      for (const idx of chosen) {
        this.add(accepted, idx, score, { clause: m.text, method: 'gazetteer', score }, true, strong);
      }
    }

    if (this.cfg.enableHierarchyExpansion) {
      for (const a of [...accepted.values()]) {
        for (const parentIdx of this.gaz.parentsOf(a.index)) {
          this.add(accepted, parentIdx, this.cfg.scores.inferred, {
            clause: `inferred from ${this.gaz.place(a.index).displayName}`,
            method: 'gazetteer',
            score: this.cfg.scores.inferred,
          }, false);
        }
      }
    }

    const ranked = [...accepted.values()]
      .map((a) => this.toTerm(a))
      .sort((x, y) => y.score - x.score)
      .slice(0, this.cfg.maxPerBucket);
    if (neighbours.hops <= 0) return ranked;
    const tagged = ranked.map((t) => ({ ...t, relation: t.ancestors ? ('direct' as const) : ('ancestor' as const) }));
    return [...tagged, ...this.neighbourTerms(accepted, neighbours)];
  }

  private neighbourOptions(options: ResolveOptions): Required<NeighbourOptions> {
    const defaults = { liftFromSettlement: false, anchors: 'any' as const };
    const requested = options.neighbours;
    if (requested === undefined) return { ...defaults, hops: this.cfg.neighbourHops };
    if (!Number.isInteger(requested.hops) || requested.hops < 0) {
      throw new RangeError(`neighbours.hops must be a non-negative integer, got ${String(requested.hops)}`);
    }
    return { ...defaults, ...requested };
  }

  private neighbourTerms(accepted: Map<string, Accepted>, opts: Required<NeighbourOptions>): ExtractedTerm[] {
    if (!this.gaz.neighbours) return [];
    const found = new Map<string, Accepted>();
    const neighbourOf = new Map<string, string>();
    const anchors = [...accepted.values()].filter((x) => x.direct && (opts.anchors === 'any' || x.strong));
    for (const a of anchors) {
      const anchor = this.neighbourAnchor(a.index, opts.liftFromSettlement);
      if (anchor === undefined) continue;
      const anchorPlace = this.gaz.place(anchor);
      for (const nb of this.gaz.neighbours(anchor, opts.hops)) {
        const place = this.gaz.place(nb);
        if (place.depth !== anchorPlace.depth || accepted.has(place.canonicalKey)) continue;
        const lifted = anchor !== a.index;
        this.add(found, nb, this.cfg.scores.neighbour, {
          clause: `inferred from neighbour of ${anchorPlace.displayName}${lifted ? ` (via ${this.gaz.place(a.index).displayName})` : ''}`,
          method: 'gazetteer',
          score: this.cfg.scores.neighbour,
        }, false);
        if (!neighbourOf.has(place.canonicalKey)) neighbourOf.set(place.canonicalKey, anchorPlace.canonicalKey);
      }
    }
    return [...found.values()]
      .map((a) => this.toTerm(a))
      .map((t) => ({ ...t, relation: 'neighbour' as const, neighbourOf: neighbourOf.get(t.canonicalKey) }))
      .sort((x, y) => y.score - x.score || x.canonicalKey.localeCompare(y.canonicalKey));
  }

  private neighbourAnchor(index: number, liftFromSettlement: boolean): number | undefined {
    if (!liftFromSettlement || !this.gaz.isLeaf(index)) return index;
    return this.gaz.parentsOf(index)[0];
  }

  displayTitleForKey(key: string): string | null {
    const idx = this.gaz.indexOfKey(key);
    return idx === undefined ? null : this.gaz.place(idx).displayName;
  }

  private scanSpans(text: string, source: Mention['source'], out: Mention[], countryCode: string | undefined): void {
    const toks = words(normalizeText(text));
    const fuzzyOn = source === 'structured' || this.cfg.enableFuzzy;
    let i = 0;
    while (i < toks.length) {
      let matched = false;
      for (let n = Math.min(MAX_NGRAM, toks.length - i); n >= 1; n--) {
        const span = toks.slice(i, i + n).join(' ');
        if (n === 1 && source === 'text' && this.cfg.stopNames.has(span)) continue;
        if (n === 1 && source === 'text' && this.isCueBesideMatch(toks, i)) continue;
        const idxs = this.gaz.exact(span);
        if (idxs.length) {
          const cued = source === 'text' ? this.cuedIdxs(idxs, toks[i - 1], toks[i + n], countryCode) : [];
          const cueInSpan = n > 1 && toks.slice(i, i + n).some((w) => CUE_WORDS.has(w));
          if (cued.length) out.push({ idxs: cued, spanWords: n, fuzzy: false, source, text: span, cued: true });
          else {
            const prepositionCued = source === 'text' && this.followsCountryPreposition(toks, i, countryCode);
            out.push({ idxs, spanWords: n, fuzzy: false, source, text: span, ...(cueInSpan && { cueInSpan }), ...(prepositionCued && { prepositionCued }) });
          }
          i += n;
          matched = true;
          break;
        }
      }
      if (!matched) {
        if (fuzzyOn && !(source === 'text' && this.cfg.stopNames.has(toks[i]))) {
          const fz = this.gaz.fuzzy(toks[i], this.cfg.fuzzyMinLen, countryCode);
          if (fz) out.push({ idxs: [fz.index], spanWords: 1, fuzzy: true, source, text: toks[i] });
        }
        i += 1;
      }
    }
  }

  private followsCountryPreposition(toks: string[], i: number, countryCode: string | undefined): boolean {
    const rule = countryCode === undefined ? undefined : this.cfg.countryPrepositions.get(countryCode as SupportedLanguage);
    if (!rule) return false;
    for (const [n, phrases] of rule.phrases) {
      if (i < n || !phrases.has(toks.slice(i - n, i).join(' '))) continue;
      const before = toks[i - n - 1];
      if (before === undefined || !rule.negators.has(before)) return true;
    }
    return false;
  }

  private isCueBesideMatch(toks: string[], i: number): boolean {
    if (!CUE_WORDS.has(toks[i])) return false;
    const neighbours = [toks[i - 1], toks[i + 1]];
    return neighbours.some((w) => w !== undefined && !CUE_WORDS.has(w) && this.gaz.exact(w).length > 0);
  }

  private cuedIdxs(idxs: number[], before: string | undefined, after: string | undefined, countryCode: string | undefined): number[] {
    const selections: Array<{ locale: string; depth: number }> = [];
    for (const [locale, cues] of this.cfg.tierCues) {
      for (const word of [before, after]) {
        const depth = word === undefined ? undefined : cues.get(word);
        if (depth === undefined) continue;
        if (depth === 0 && countryCode !== undefined && locale !== countryCode) continue;
        selections.push({ locale, depth });
      }
    }
    if (new Set(selections.map((s) => s.depth)).size !== 1) return [];
    return idxs.filter((idx) => {
      const place = this.gaz.place(idx);
      return selections.some((s) => place.depth === s.depth && (s.depth === 0 || place.languageCode === s.locale));
    });
  }

  private scanSubdivisions(text: string, out: Mention[]): void {
    for (const sub of this.cfg.subdivisions) {
      const parent = this.gaz.indexOfKey(sub.parentKey);
      if (parent === undefined) continue;
      for (const m of text.matchAll(sub.re)) {
        out.push({ idxs: [parent], spanWords: 2, fuzzy: false, source: 'text', text: m[0] });
      }
    }
  }

  private accept(idx: number, m: Mention, adminInText: Set<number>): boolean {
    if (m.source === 'structured') return true;
    if (m.cued) return true;
    if (m.spanWords >= 2) return true;
    if (this.gaz.isMajor(idx)) return true;
    if (this.isPrimarySeat(idx)) return true;
    return this.gaz.parentsOf(idx).some((p) => adminInText.has(p));
  }

  private trustsCountry(idx: number, m: Mention, countryCode: string | undefined, options: ResolveOptions): boolean {
    if (!countryCode || m.source === 'structured' || m.cued) return true;
    const place = this.gaz.place(idx);
    const foreignCountry = place.depth === 0 && place.languageCode !== countryCode;
    if (!foreignCountry) return true;
    if (m.locationShaped) return true;
    const trustsBareMentions = options.trustBareForeignCountry === true;
    const isCommonWordCountry = this.cfg.commonWordCountries.has(place.canonicalKey);
    if (m.prepositionCued && !isCommonWordCountry) return true;
    return trustsBareMentions && !isCommonWordCountry;
  }

  private vetoedByHome(idx: number, m: Mention, countryCode: string | undefined, adminInText: Set<number>): boolean {
    if (!countryCode || m.cued || m.fuzzy) return false;
    const place = this.gaz.place(idx);
    if (place.depth === 0 || place.languageCode === countryCode) return false;
    if (this.corroborated(idx, adminInText)) return false;
    return this.gaz.prunedIn?.(countryCode, m.text) === true;
  }

  private isPrimarySeat(idx: number): boolean {
    const name = baseName(this.gaz.place(idx).displayName);
    for (const pi of this.gaz.parentsOf(idx)) {
      if (this.gaz.isLeaf(pi)) continue;
      const parent = baseName(this.gaz.place(pi).displayName);
      if (parent === name || parent.startsWith(`${name} `)) return true;
    }
    return false;
  }

  private corroborated(idx: number, adminInText: Set<number>): boolean {
    return this.gaz.parentsOf(idx).some((q) => adminInText.has(q));
  }

  private preferHome(gated: number[], countryCode: string | undefined): number[] {
    if (!countryCode) return gated;
    const home = gated.filter((idx) => this.gaz.place(idx).languageCode === countryCode);
    return home.some((idx) => this.isHomeAnchor(idx)) ? home : gated;
  }

  private isHomeAnchor(idx: number): boolean {
    return !this.gaz.isLeaf(idx) || this.isPrimarySeat(idx);
  }

  private disambiguate(gated: number[], adminInText: Set<number>): number[] {
    if (gated.length === 1) return gated;

    const lang = this.gaz.place(gated[0]).languageCode;
    for (const tpl of this.cfg.specificityTemplates.get(lang) ?? []) {
      const descendant = gated.find((idx) => this.gaz.place(idx).depth === tpl.descendantDepth);
      if (!descendant) continue;
      const hasAncestorInGated = gated.some((a) => a !== descendant && this.gaz.parentsOf(descendant).includes(a));
      if (!hasAncestorInGated) continue;
      const contextPresent = [...adminInText].some((idx) => this.gaz.place(idx).depth === tpl.contextDepth);
      if (contextPresent) return [descendant];
    }

    const score = (idx: number): number => {
      const p = this.gaz.place(idx);
      const major = this.gaz.isMajor(idx) ? 1 : 0;
      const corr = this.corroborated(idx, adminInText) ? 1 : 0;
      const seat = this.isPrimarySeat(idx) ? 1 : 0;
      return major * 1000 + corr * 100 + seat * 50 + (10 - p.depth);
    };
    const best = [...gated].sort((a, b) => {
      const d = score(b) - score(a);
      return d !== 0 ? d : this.gaz.place(a).canonicalKey < this.gaz.place(b).canonicalKey ? -1 : 1;
    })[0];
    const distinguished = this.gaz.isMajor(best) || this.corroborated(best, adminInText) || this.isPrimarySeat(best);
    return distinguished ? [best] : [];
  }

  private add(
    map: Map<string, Accepted>,
    index: number,
    score: number,
    evidence: MatchEvidence,
    direct: boolean,
    strong = false,
  ): void {
    const key = this.gaz.place(index).canonicalKey;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { index, score, direct, evidence: [evidence], strong });
      return;
    }
    existing.evidence.push(evidence);
    existing.direct ||= direct;
    existing.strong ||= strong;
    if (score > existing.score) existing.score = score;
  }

  private toTerm(a: Accepted): ExtractedTerm {
    const p = this.gaz.place(a.index);
    const evidence = a.evidence.sort((x, y) => y.score - x.score).slice(0, 5);
    const literal = evidence[0] && !evidence[0].clause.startsWith('inferred from ') ? evidence[0].clause : undefined;
    return {
      bucket: 'location',
      canonicalKey: p.canonicalKey,
      displayName: literal ? titleCase(literal) : p.displayName,
      termType: `depth${p.depth}`,
      languageCode: p.languageCode,
      score: Math.round(a.score * 1000) / 1000,
      method: 'gazetteer',
      evidence,
      ...(a.direct && { ancestors: this.gaz.parentsOf(a.index).map((i) => this.gaz.place(i).canonicalKey) }),
    };
  }
}

function titleCase(span: string): string {
  return span
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}
