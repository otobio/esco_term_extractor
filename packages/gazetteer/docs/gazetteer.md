# Gazetteer Internals

This package owns location resolution for job text. It is intentionally narrow:
it resolves place names, place hierarchies, and a small set of administrative
variants. It does not try to model jobs, skills, salaries, or general semantic
matching.

## What The Package Owns

- A country-gated gazetteer for supported locales.
- A build pipeline that imports GeoNames data, enriches it into a JSONL dataset,
  and packs a runtime binary. MySQL is an optional side copy of the dataset.
- A resolver that works from exact surfaces and admin hierarchy, not embeddings.
- A compatibility JSON index for legacy callers.

The package is designed for precision. If a surface is not clearly a place, it
should be excluded or handled by the caller's inference layer.

## Source Of Truth

Two layers, in order:

1. **Build inputs** — GeoNames dumps in `data/geonames/` plus the code-owned
   enrichment in `src/location-store.ts` (language filters, alias overrides, thresholds)
   and the runtime tables in `src/patterns.ts` (stop-names, tier cues, subdivisions,
   specificity templates). Aliases belong in `location-store.ts`, not `patterns.ts`.
2. **Committed artifacts** — `data/location/location-dataset.jsonl` (+ `.meta.json`)
   and `data/gazetteer.gzb`, both tracked in git.

The JSONL is produced in memory by the importer and written straight to disk. It is
**never read back from MySQL**, so editing MySQL rows does not change the dataset or
the binary. MySQL (`location_search_engine`: `place`, `place_surface`, `build_run`)
is an optional write-only copy (`build:dataset -- --mysql`) for ad-hoc SQL inspection.

Durable data fixes therefore go into the importer/enrichment code, then a rebuild.
Do not hand-edit the JSONL or the `.gzb`, and do not rely on one-off DB edits.

## Build Flow

| Goal | Command | Needs |
|---|---|---|
| Use the gazetteer | nothing — `data/gazetteer.gzb` is committed | — |
| Re-pack the binary | `npm run pack` | `data/location/*.jsonl`, `data/boundaries/*.adjacency.json` |
| Rebuild neighbour adjacency | `npm run build:boundaries` | OSM extracts (see `docs/boundaries.md`) |
| Fetch GeoNames inputs | `bash scripts/download-geonames.sh` (also writes `data/geonames/SOURCES.json`) | network |
| Rebuild the dataset | `npm run build:dataset`, then `npm run pack` | `data/geonames/*` (no MySQL) |
| Prove the committed dataset is reproducible | `npm run check:dataset` | same inputs; exits 1 on checksum mismatch |
| Verify inputs are the recorded ones | `npm run inputs:verify` | `SOURCES.json` |
| Optional MySQL copy | `npm run build:dataset -- --mysql` (`MYSQL_*` env, `mysql2`) | MySQL; `npm run stats` reads it |

`alternateNamesV2.txt` must be named exactly that in `data/geonames/` (the script
default). Country nodes (all ISO countries) are generated from `countryInfo.txt` plus
`alternateNamesV2.txt`, merged under the code-owned override list
`DEFAULT_EUROPEAN_COUNTRIES`; the build prints shared-surface drops and country/place
collisions. Only `--mysql` and `stats` touch MySQL; `pack` and runtime never do.

Standard workflow for any data change: edit the enrichment code in
`src/location-store.ts` → `npm run build:dataset` → `npm run pack` → `npm test` →
`npm run check:dataset` (must report a match) → commit the JSONL, meta and `.gzb`
together. When GeoNames inputs are refreshed, commit the new `SOURCES.json` with them.

`ALT_LANGS_BY_COUNTRY` filters alternate names per language for RO/NG/HU/ET. LV and LT
are deliberately unfiltered: they keep the raw GeoNames alternates, and the tier-cue
tests (e.g. `Cesis county` → the Cēsu novads unit) depend on those surfaces. Filtering
them drops ~1,260 surfaces and fails those tests, so it needs a tier-cue redesign first.

Stages of `build:dataset`:

1. `src/location-store.ts` reads GeoNames inputs.
2. The importer enriches them into canonical place rows and surfaces.
3. The rows are exported as JSONL (and upserted into MySQL only with `--mysql`).
4. `src/gazetteer-bin.ts` packs the JSONL export into `data/gazetteer.gzb`.
5. Query-time code loads the binary or falls back to the legacy JSON index.

## Tree Model

The gazetteer is hierarchical.

- `country`
- `admin1`
- `admin2`
- `admin3`
- `settlement`

The runtime resolver uses the tree to distinguish trusted containers from
specific leaves. A place can also yield its ancestors when a leaf match is
accepted.

For HU, this matters because the admin spelling may change while the tree node
does not. The canonical place remains the same node; the surface can vary.

## Canonical Place Versus Surface

Each place has:

- a canonical key
- a canonical name
- zero or more alternate surfaces
- a parent place
- a country gate

The resolver should return the canonical place, not the surface that happened to
match. Surfaces are just lookup inputs.

Examples:

- `Hungary` is the canonical country.
- `Magyarország` is a surface for that same country.
- `Csongrád-Csanád megye` is a surface for the existing county node.
- `Külföld` is not a location node and should stay out of the gazetteer tree.

## Hungarian Handling

The HU updates should preserve the existing tree and add surfaces only where they
support better resolution.

Important conventions:

- `Budapest` is a direct child of `Hungary`.
- Counties stay on the same canonical county nodes.
- `megye` and `county` are type words, not standalone places.
- `Magyarország` should resolve to `Hungary`.
- `Külföld` belongs to workplace/inference handling, not the location tree.

If a term is a type label or a generic geopolitical word, prefer attaching it as
a surface only when it helps identify an existing canonical node. Do not create a
new node for the label itself.

## Matching Pipeline

The resolver should behave like a hierarchy-aware place matcher:

- exact surfaces first
- structured location fields with controlled fuzziness
- container corroboration for weak leaves
- abstention when the place cannot be distinguished safely

This package is not a semantic search engine. It should not guess place names
from vector similarity.

## Country Handling

Country nodes and names are generated from GeoNames `countryInfo.txt` plus
`alternateNamesV2`, merged under the code-owned `DEFAULT_EUROPEAN_COUNTRIES`
overrides. A surface owned by two countries is dropped unless an override claims
it; collisions are reported at build time.

`countryCode` is always the home country. Resolver options:

| Option | Default | Effect |
|---|---|---|
| `foreign` | `'drop'` | `'drop'` removes places outside the home country; `'keep'` returns them |
| `trustBareForeignCountry` | `false` | accept a bare foreign country name found in free text |
| `neighbours` | none | neighbouring country codes allowed through the home-country gate |

Trust ladder for a foreign country: structured field and location-shaped text
("in X", "X, ...") are always accepted; a bare mention elsewhere is accepted only
when `trustBareForeignCountry` is true (title and description profiles set it).

Countries whose names are ordinary words or given names (`COMMON_WORD_COUNTRIES` in
`patterns.ts`: Jordan, Chad, Turkey, Georgia, Chile, Mali, Peru, Guinea, Jersey,
Panama) are never trusted as bare prose mentions, even with `trustBareForeignCountry`;
they need a structured field, a country cue or location shape.

Priority for one mention: country cue, then a major home-country place, then the
country, then the usual scoring. Without `countryCode` the country wins.

Country cues are depth-0 entries in each locale's `tierCues` (`country` plus the
local word: `tara`, `orszag`, `riik`, `valsts`, `salis`), so one mechanism serves
every tier. With a `countryCode` only the home locale's depth-0 cues apply; without
one, all locales' cues apply. A depth-0 cue selects any country, since countries
are not locale-owned. If the words around a span cue different depths, no cue applies.

## Precision Rules

Use these rules when extending coverage:

- Prefer exact alias additions over generic fuzzy rules.
- Add surfaces for canonical nodes rather than new nodes for spelling variants.
- Keep type words out of the tree.
- Keep country gating intact.
- Abstain instead of inventing a confident answer for ambiguous short names.
- Add parent/admin evidence when a leaf is too weak on its own.

## Build Inputs

The normal input path is GeoNames, plus controlled enrichment for known local
variants.

Typical input classes:

- country names
- admin subdivision names
- settlement names
- administrative type words where they help a canonical node

Do not treat arbitrary text as an input source. Free text is only a query signal,
not a source of truth.

## Adding Coverage

When adding a new location or locale variant:

1. Check whether the canonical place already exists.
2. Add a surface to the existing node if possible.
3. Encode the surface in the importer/enrichment code so it survives rebuilds.
4. Rebuild the exported dataset (`npm run build:dataset`).
5. Repack the runtime binary (`npm run pack`).
6. Add a resolver test that proves the intended match.
7. Add a negative test for the nearest false positive.

If the requested text is really a workplace or inference clue, do not force it
into the gazetteer.

## Debugging Checklist

When a location fails to resolve:

- Check the row in `data/location/location-dataset.jsonl`.
- Confirm the surface exists on the intended canonical node.
- Confirm the country gate matches the locale.
- Confirm the packed binary was regenerated from the updated export.
- Confirm the resolver test uses the same normalization path as runtime.

When a location resolves too broadly:

- Check whether a type word was accidentally promoted to a node.
- Check whether a common word was left in the tree.
- Check whether a leaf should require parent corroboration.

## Files To Read First

- [`src/location-store.ts`](../src/location-store.ts)
- [`src/resolver.ts`](../src/resolver.ts)
- [`src/gazetteer-bin.ts`](../src/gazetteer-bin.ts)
- [`src/gazetteer-index.ts`](../src/gazetteer-index.ts)
- [`docs/boundaries.md`](boundaries.md) — neighbour/adjacency build, status and pending work
- [`tests/gazetteer.spec.ts`](../tests/gazetteer.spec.ts)
- [`tests/location-store.spec.ts`](../tests/location-store.spec.ts)

