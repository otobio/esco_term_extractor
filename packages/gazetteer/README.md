# @term-extractor/gazetteer

Standalone, Jobs-focused **location** gazetteer: resolve place names in job titles /
descriptions (and structured location fields) to canonical location terms. Pure
string + admin-hierarchy logic — **no embeddings, no OpenSearch at query time**. Owns
its whole lifecycle (import → enrich → store → pack → resolve) and imports nothing
from the host app.

Deliberately **not** modeling POIs, streets, neighborhoods, or physical features.
Markets: **Romania `ro`, Nigeria `ng`, Hungary `hu`, Estonia `et`, Latvia `lv`, Lithuania `lt`**.
Locale ≈ country code; the resolver gates matches to one country.

---

## Docs

- [`docs/gazetteer.md`](docs/gazetteer.md) — how the gazetteer works, from DB to
  runtime binary.
- [`docs/coding-guide.md`](docs/coding-guide.md) — how to think about future code
  changes in this package.

---

## Package layout

```
packages/gazetteer/
├── package.json  tsconfig.json  vitest.config.ts
├── src/
│   ├── index.ts          # public API (barrel)
│   ├── resolver.ts       # the engine (reads a GazetteerReader)
│   ├── gazetteer-index.ts# legacy JSON index + GazetteerReader interface
│   ├── gazetteer-bin.ts  # runtime binary: pack() + GazetteerBin + openGazetteer[Sync] + DATA_DIR
│   ├── location-store.ts # build-time: GeoNames import + enrichment + MySQL/JSONL store
│   ├── patterns.ts       # per-locale runtime config: stop-names, tier cues, subdivisions, specificity templates
│   ├── place.ts          # GazetteerPlace + depth model
│   ├── normalize.ts  tokenizer.ts  types.ts   # package-owned primitives (self-contained)
├── tests/  gazetteer.spec.ts  gazetteer-bin.spec.ts  artifact-sync.spec.ts  patterns-artifact.spec.ts  …
├── scripts/  resolve-location.ts  download-geonames.sh  build-boundaries.ts
└── data/
    ├── gazetteer.gzb          # shipped runtime artifact (packed)
    ├── gazetteer.json         # legacy JSON index
    ├── location/*.jsonl       # enriched dataset (from build:dataset) — committed, input to pack
    └── geonames/              # build inputs (country dumps + countryInfo.txt + alternateNamesV2.txt, gitignored)
```

`normalize` / `tokenizer` / `types` are small copies so the package is fully
self-contained; TS structural typing bridges them to the host's identical types.

---

## The pipeline

```
BUILD TIME (offline, re-runnable)                                  │  RUNTIME
 data/geonames/*.txt + countryInfo.txt + alternateNamesV2.txt   (hashes: SOURCES.json)│
   + code-owned enrichment (src/location-store.ts)                  │
        │  npm run build:dataset                                    │
        ▼                                                           │
 data/location/location-dataset.jsonl  (committed)                  │
 data/boundaries/*.adjacency.json      (committed)                  │
        │  npm run pack                                             │
        ▼                                                           │
 data/gazetteer.gzb  (committed, ~536 KB) ──────────────────────────┼─▶ GazetteerBin.load
                                                                    │        ▼
   optional write-only copy: build:dataset -- --mysql               │  GazetteerResolver
                                                                    │   ├─ free-text (titles/descriptions)
                                                                    │   └─ structured location field
```

- **The committed JSONL dataset is what `pack` reads.** MySQL is an optional
  write-only copy; it is not read back and is not needed to pack or run.
- **`data/gazetteer.gzb` is the shipped runtime artifact** — memory-lean, zero-parse.
- The engine reads a `GazetteerReader`, satisfied by both the binary and the JSON index.

---

## The resolver engine

Precision-first: **route when there's evidence, abstain when there isn't.**

- **Leaf vs container** (country-agnostic): a place is a *leaf* at its country's
  deepest tier; coarser tiers are *containers*, trusted bare. A bare leaf needs
  **corroboration** (an ancestor container in the text) unless it's a capital, a
  first-order seat, or **dominant** (clearly the biggest of its same-name group).
- **Disambiguation & abstention**: several same-named places → prefer major →
  corroborated → seat → coarser; if none is distinguished, **return nothing**.
- **Stop-names**: common-word place names (e.g. NG `delta`/`plateau`/`niger`) are
  dropped at scan.
- **Hierarchy expansion**: a match also yields its ancestor containers (inferred).
- **Fuzzy**: off for free text, on for the structured field (typo tolerance).

---

## The runtime binary — `GZB1`

One little-endian buffer of **columnar typed-array sections + UTF-8 blobs**, loaded as
`ArrayBuffer` views (no JSON parse, no per-place objects). `flags` precompute
`isLeaf`/`isMajor` (`isMajor = container | capital | seat | dominant`), so the
population tiebreak is realized *in data* and the runtime needs no `patterns.ts`.
`exact()` = byte-compare binary search; fuzzy trigrams build lazily.

Current artifact: 3,793 places, 4,533 border edges, **536 KB**. Load-time and memory
figures vs the JSON index (**~0.7 ms** load, **~33 KB** resident, ~1 µs/lookup) were
measured on an earlier 3,017-place build and have not been re-measured.

---

## Runtime integration

The host calls `openGazetteer()` / `openGazetteerSync()` (no args → the package's own
`DATA_DIR`, i.e. `packages/gazetteer/data`; `GAZETTEER_DIR` env overrides). Both wire
the binary's `stopSurfaces()` into the resolver's `stopNames` and fall back to the JSON
index if the binary is absent. One resolver backs both free-text and structured
location resolution.

---

## Commands (run inside the package, or from repo root)

```bash
# rebuild the dataset from GeoNames → JSONL export
bash scripts/download-geonames.sh   # fetch inputs + write data/geonames/SOURCES.json
npm run build:dataset          # no MySQL needed; add `-- --mysql` for the optional copy
npm run check:dataset          # rebuild in memory, must match the committed checksum
npm run inputs:verify          # inputs still match SOURCES.json
npm run stats                  # inspect the stored dataset

# pack the shipped runtime binary from the committed JSONL — no MySQL needed
npm run pack                   # → data/gazetteer.gzb

# quick manual resolve (also available from repo root: `npm run resolve:location -- …`)
npm run resolve:location -- "Cluj-Napoca" --locale ro
npm run resolve:location -- "Cluj Napca" --structured --locale ro   # structured + fuzzy
npm run resolve:location -- "delta" --locale ng --debug             # gating flags

npm test                       # package tests (standalone)
```

**Offline rebuild**: build inputs live in `data/geonames/`. The ~742 MB
`alternateNamesV2.txt` is git-ignored (present on disk for offline use); re-fetch the
whole set with `bash scripts/download-geonames.sh`.

---

## Tests

- `tests/gazetteer.spec.ts` — the engine, standardized (synthetic countries + injected
  patterns) + a data-integrity block over the real patterns.
- `tests/gazetteer-bin.spec.ts` — lossless binary round-trip + the real resolver driven
  over it.
- `tests/artifact-sync.spec.ts` — the committed `gazetteer.gzb` must byte-equal
  `pack(JSONL, boundaries)`, and the dataset meta checksum must match the JSONL. Fails if
  the dataset or boundaries changed without re-running `npm run pack`.
- `tests/patterns-artifact.spec.ts` — every intended alias in `tests/fixtures/aliases.json`
  (exonyms, `főváros`, the HU district rule) must resolve from the committed `gazetteer.gzb`.
  A failing alias is missing from the dataset: add it to `RECORD_ALIASES_BY_COUNTRY` in
  `src/location-store.ts`, then `npm run build:dataset && npm run pack`.

(The extractor↔location dispatch test lives in the **host** repo — `test/extractor-location.spec.ts` — since it exercises `TermExtractor`.)

---

## Known caveats / roadmap

- **Runtime contract of `patterns.ts`.** The shipped package is `gazetteer.gzb`; production
  reads only `stopNames`, `tierCues`, `subdivisions` and `specificityTemplates` from
  `patterns.ts`. The `.gzb` precomputes `isMajor` (container | capital | seat | dominant), and
  aliases are dataset surfaces (`RECORD_ALIASES_BY_COUNTRY` in `src/location-store.ts`, applied
  at `build:dataset`). The legacy `GazetteerIndex` takes `majorCities`/`exonyms` only by
  injection.
- **HU districts.** `kerület` resolves to Budapest only after a district identifier (Roman
  I–XXIII or dotted 1–23) at the start of the clause; `splitLocationClauses` and the resolver
  keep the ordinal attached across clause splitting. Ceilings: comma-separated
  "Miskolc, 1. kerület" still yields Budapest, and the generic splitter drops one-character
  clauses, so single-character ordinals are only recognised via `splitLocationClauses`.
- **Same-name recall**: where GeoNames population is sparse (parts of NG/ET) there's no
  dominant winner, so the resolver abstains.
- **NG alternates are English-only** (no Yoruba `Eko` etc.); add languages to
  `ALT_LANGS_BY_COUNTRY.ng` if needed.
- **Stop-names are a seed list** — derive from a per-locale frequency list to scale.
- Adding a market = add a GeoNames country + its `ALT_LANGS`/type-words, rebuild. No
  engine change.
