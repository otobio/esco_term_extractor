# Boundaries And Neighbours

Status: **build, runtime, public API and the tier-cue pass are done for admin-unit tiers (depth 1) in RO, HU, ET, LV, LT and NG, and for the depth-2 tier in RO, HU, ET, LV and LT. NG depth 2 is deliberately skipped for now.** This document is the
working record for the neighbour feature so the decisions and the pending work
survive between sessions.

## Where We Are

| Stage | RO | HU | ET | LV | LT | NG |
|---|---|---|---|---|---|---|
| Depth-1 adjacency (OSM shared ways) | done | done | done | done | done | done |
| Depth-1 tier cues | done | done | done | done | done | done |
| Depth-2 adjacency (unit tier + carrier join) | done (L8) | done (L8) | done (L7) | done (L5) | done (L5) | skipped |
| Depth-2 tier cues | done | done | done | done | done | n/a |
| Tests (fixtures: borders, apart, isolated, cued) | done | done | done | done | done | depth 1 only |

Delivered end to end: build (`build:boundaries`), pack (gzb v2 CSR), runtime (`neighbours(idx, hops)`), resolver pass (`neighbours: {hops, liftFromSettlement?, anchors?}`), title profile and ingest wiring, `match` CLI flags `--neighbours` and `--lift`.

Open work, in rough priority: `unitPopulation` keep rule (needs dataset regenerate), NG depth 2 (skipped by decision), RO open items, LV Varaklani without an OSM unit, ODbL question. Details in Pending and the depth-2 sections.

Regenerate and verify after any change: `npm run build:boundaries -- --country <cc> --pbf .cache/osm/<cc>.osm.pbf` (never the `-boundaries.osm.pbf` file), `npm run pack`, `npm run build`, then the gazetteer and root vitest suites.

## Goal

Return neighbours of a matched place: places that share a border, at the same
depth. A depth-2 match returns its depth-2 neighbours, a depth-1 match its depth-1
neighbours. Later, k-hop neighbours via BFS over the same graph.

## Decisions

- **Source: OpenStreetMap via Geofabrik.** GADM was rejected because its licence
  is non-commercial for our purposes. geoBoundaries was the licence-safe
  alternative but OSM gives exact topology and is current.
- **Method: shared-way adjacency.** OSM maps neighbouring admin units onto shared
  boundary ways. Two same-`admin_level` relations are neighbours exactly when they
  share a member way. No GIS library and no snapping tolerance. Extracts filter
  from hundreds of MB to a few MB with `osmium tags-filter r/boundary=administrative`.
- **Scope (Option 2): admin-unit tiers only.** Adjacency is built only where our
  places ARE the OSM units (RO counties, HU megye, EE maakond, NG states). GeoNames
  settlements (villages and towns) are points, not units, so settlement adjacency
  is deliberately not attempted. A settlement-level neighbour feature would need
  commune polygons and point-in-polygon, with its own semantics.
- **No geometry fallback.** A unit whose relation shares no way is reported as
  `isolated` and gets no neighbours. It is never guessed.
- **Precision stance.** The name join rejects ambiguous names and units claiming
  the same place. A miss is preferred over a wrong edge.
- **Only edges ship.** Polygons and extracts stay in `.cache/` (git-ignored).
  `data/boundaries/<country>.adjacency.json` holds place-key edges and the join
  report.

## Pipeline

```text
Geofabrik .osm.pbf (cached)
  -> osmium tags-filter r/boundary=administrative
  -> osmium cat -f opl
  -> parseBoundaryUnits           src/boundaries/osm.ts
  -> per configured level:
       unitsAt (admin_level + isoPrefix)
       buildAdjacency (shared ways)      src/boundaries/osm.ts
       joinUnitsToPlaces (by name)       src/boundaries/join.ts
       toPlaceEdges
  -> optional unitTier (depth 2):
       units at tier.osmAdminLevel, buildPolygons (rings)   src/boundaries/geometry.ts
       joinCarriers (point-in-polygon, one carrier/unit)    src/boundaries/communes.ts
       buildAdjacency -> toPlaceEdges on carriers only
  -> data/boundaries/<country>.adjacency.json + report
  -> npm run pack (gzb) -> npm run build (dist)
```

Run: `npm run build:boundaries -- --country ro [--pbf <extract>]`. Needs `osmium`
on PATH (`brew install osmium-tool`).

## Runtime

- `npm run pack` reads `data/boundaries/*.adjacency.json` and writes a symmetric CSR
  (`adjOff`, `adjacency`) into `gazetteer.gzb` (VERSION 2). Re-run it after any
  boundary rebuild or dataset rebuild.
- `GazetteerBin.neighbours(idx, hops = 1)` is a BFS over that graph. It excludes
  the origin and never revisits a node.
- Resolver opt-in: set `neighbourHops` > 0 in `GazetteerConfig` (default 0, off).
  Each directly matched place also yields neighbours within that many hops, same
  depth only, as `inferred` evidence at `scores.neighbour` (0.6, below hierarchy
  expansion at 0.75). Neighbours are never direct and carry no `ancestors`.
- Neighbours sit outside `maxPerBucket` (a unit can border ten others), so the cap never drops them. A neighbour that is itself matched keeps its stronger term.
- A bare mention of a city that shares its name with the unit (Bucuresti, Iasi, Daugavpils) resolves to the settlement, so the unit is only inferred and gets no neighbours. Settlement neighbours are the deferred Option 2 item.
- Tests: `tests/neighbours.spec.ts` runs per-country fixtures from `tests/fixtures/neighbours.json` (depth 1) and `tests/fixtures/neighbours-depth2.json` (depth 2) (10+ exact border sets, 2-hop rings and graph invariants per country, against the shipped gzb). Add a country by adding a fixture block.
- Only the packed binary implements `neighbours`; the legacy JSON index skips it.

## Public API

`derive`, `deriveMany` and `analyzeJobListing` accept `neighbours: { hops, liftFromSettlement?, anchors? }`
(object only). `hops` must be a non-negative integer, otherwise a `RangeError` is thrown; 0 is off. A `deriveMany` request's own value wins over
the batch value. Off when omitted, and then the output is unchanged.

- Location matches gain `relation` (`direct` | `ancestor` | `neighbour`) and, on
  neighbours, `neighbourOf` (the matched unit, or the lifted parent unit). Neighbours
  carry confidence 0.6 and no `ancestors`.
- `liftFromSettlement`: a directly matched settlement expands through its parent unit
  (evidence reads "neighbour of X (via Y)"). Without it a bare settlement gets none.
- Body text (`analyzeJobListing`) uses `anchors: 'strong'`: only structured input or
  a tier-cued mention (`jud. Alba`, or a surface that contains the cue) expands, never
  a plain body mention. Per-call options are `ResolveOptions` on `GazetteerResolver.resolve`.
- Countries without edges are a silent no-op. The title profile takes the same option (`resolveTitle` deps, `derive` with `profile: 'title'`), forces `anchors: 'strong'` and splits clauses with `splitLocationClauses`.
- CLI: `npm run match -- analyze|--profile title ... --neighbours <n> [--lift]` (rows show `relation→neighbourOf`).
- Tests: `test/ingest-neighbours.spec.ts` (per country, through the public API) and
  "resolver per-call neighbour options" in `tests/gazetteer-bin.spec.ts`.

## Adding A Country

One entry in `src/boundaries/countries.ts`:

```ts
ro: country('ro', 'europe/romania', ['name:ro'], [{ osmAdminLevel: 4, depth: 1, isoPrefix: 'RO-' }]),
```

- `code` is the dataset country bucket (Estonia is `et`, not `ee`).
- `levels[].depth` must be the gazetteer depth whose places are the units.
- `isoPrefix` drops the border relations of neighbouring countries that the
  extract also contains. It is the ISO 3166-2 prefix (`EE-`, not `ET-`).
- Find the real `admin_level` empirically: it differs per country (a county is 4
  in RO but 6 in HU). Inspect the `ISO3166-2` and `admin_level` tags first.

Optional depth-2 tier, as the sixth `country()` argument (after `unitOverrides`):

```ts
et: country('et', 'europe/estonia', ['name:et'], [{ osmAdminLevel: 6, depth: 1, isoPrefix: 'EE-' }], {}, { osmAdminLevel: 7, depth: 2 }),
```

- Choose `osmAdminLevel` by measurement, not by name: for each candidate level count polygons, carriers, edges and isolated carriers (see the ET / LV / LT table). Depth-2 places are settlements or seat towns, so the tier is the municipality level that has about one place per unit and whose units touch each other. A level whose units are enclaves of another level (LV towns inside pagasts) gives almost no edges.
- No `isoPrefix` is needed: foreign units never get a carrier.
- Never pass `--pbf` pointing at `.cache/osm/<cc>-boundaries.osm.pbf`: the output overwrites the input, so the script now refuses it. Use the full `<cc>.osm.pbf`.

Full checklist for a country:

1. Add the `country()` entry (and `unitTier` for depth 2).
2. `npm run build:boundaries -- --country <cc> --pbf .cache/osm/<cc>.osm.pbf`, then read the report.
3. Add depth-1 and depth-2 `tierCues` words in `src/patterns.ts` (normalized, diacritics folded; a cue must not also be part of unit names, which is why LV `novads` is excluded).
4. `npm run pack`, then `npm run build` (the root CLI and tests read `dist`).
5. Add fixtures: `tests/fixtures/tier-cues.json` (10+ cued cases, `subject`, `depth2Subject`), `tests/fixtures/neighbours-depth2.json` (10+ borders, apart, isolated, 3+ cued), a `unitTier` row in `tests/boundaries.spec.ts`, and a case in `test/title-neighbours.spec.ts` and `test/ingest-neighbours.spec.ts`.
6. Run both vitest suites (gazetteer package and repo root).

Then run the build and read the report: `unmatched`, `ambiguous`, `isolated` and
`placesWithoutUnit` should all be empty or explained. Add a regression test only
if a new behavior was needed; the pipeline tests are country-agnostic.

## Tier Cues

`tierCues` in `src/patterns.ts` maps cue words to a depth per locale. Depth-2 cues: RO `comuna`, `comunei`, `oras`, `orasul`, `orasului`, `municipiul`, `municipiului`; HU `varos`, `varosban`, `varosa`, `kozseg`, `kozsegben`, `telepules`; ET `linn`, `linna`, `linnas`, `vald`, `valla`, `vallas`; LV `pilseta`, `pilsetas`, `ciems`, `ciema`; LT `miestas`, `miesto`, `miestelis`, `miestelio`, `savivaldybe`, `savivaldybes`. A depth-2 cue with no depth-2 candidate has no effect. Depth-1 cues: (`jud.`, `judet`, `judetul`,
`judetului` for RO, matched across diacritics, case, `jud.Iasi` and either side of the name; `megye` HU (also `megyében`, `megyébe`, `megyének`); `maakond` ET (also `maakonnas`, `maakonnast`, `maakonda`, `maakonnale`); `apskritis` LT; `state` NG; `county` everywhere).
A cue directly before or after a matched span restricts that mention to the
country's candidates at the cued depth, and cued mentions bypass corroboration.
No candidate at that depth means no effect. `jud. Iasi` resolves to the county;
bare `Iasi` still resolves to the settlement. LV `novads` is deliberately not a cue:
it is part of unit names and `Jelgava novads` stays the city. Tests:
`tests/tier-cues.spec.ts` (10+ cued cases per country) and the synthetic
`resolver tier cues` block in `tests/gazetteer-bin.spec.ts`.

## Join Exceptions

`unitOverrides` in `src/boundaries/countries.ts` pins an OSM unit `name` to a place
key when the official OSM name is not among the place surfaces (genitive or
type-suffixed forms). It lives in the config so every rebuild reproduces it. An
override whose place is absent at the depth is ignored and the unit is reported
unmatched.

## Join Report Fields

| Field | Meaning |
|---|---|
| `units` / `joined` | OSM units at the level / units joined to a place |
| `placesAtDepth` | dataset places at that country and depth |
| `isolated` | joined places with no neighbour (no shared way) |
| `unmatched` | units whose names match no place |
| `ambiguous` | units matching several places, or two units claiming one place |
| `placesWithoutUnit` | dataset places no unit joined to |

## Coverage

See the table in the final section of this file, kept current with each build.

## Depth 2 (Communes): Findings And Plan

Status: **built for RO and HU.** `unitTier` in `src/boundaries/countries.ts` (OSM level 8, depth 2) drives a second build step in `scripts/build-boundaries.ts`: `src/boundaries/geometry.ts` (ring assembly, point-in-polygon) and `src/boundaries/communes.ts` (carrier join). Its edges are appended to `<country>.adjacency.json` as a depth-2 level, so pack, runtime and API need no change. The keep-rule extension (`unitPopulation`) is NOT done: it changes the generated dataset and needs a regenerate.

### Facts

- The loader (`readGeonames`) keeps only ADM1 and GeoNames class P. ADM2+ rows are dropped. `enrich` then prunes settlements below the per-country floor (`DEFAULT_MIN_POPULATION_BY_COUNTRY`, 3000 when a country has no entry) unless they are containers, the capital, a seat (`isSeat`), or a lower seat (PPLAn) with unknown population.
- So depth 2 is not uniform. RO depth 2 is effectively one point per commune seat (names equal a GeoNames ADM2 commune for 1718/1834, 1610/1615 PPLA2 seats). NG is partial (340/926, LGA seats named differently, e.g. Aba North). HU, EE, LV, LT hold towns or municipality seats.
- RO OSM level 8 has 3,386 units including foreign border units. The own tag `place:ro` filters to 3,180 communes; 3,179 assemble into polygons (one ring unclosed). Adjacency exists for all 3,179.
- Name join is wrong for this tier: commune names repeat across counties. Geometry join (place point inside commune polygon) resolves it, including diacritic variants a regex missed (Oraş and others).
- A greedy ring stitcher over way node lists works for RO. It fails for two HU counties (Bács-Kiskun, Csongrád-Csanád) with no missing ways, so a proper ring assembler with inner rings and enclaves is required before HU.

### Decisions (RO)

- **Merge only, no new place rows.** New keys would collide with existing keys and add noise. Unit data may only enrich existing places.
- **Separate `unitPopulation` field** (summed GeoNames P population inside the commune), used only for the keep decision. `population` is untouched because it drives prominence and dominance.
- **Keep rule extension:** keep or rescue the commune seat when `unitPopulation` >= 3000. Measured effect: about 642 places added, which lifts communes that crossed 3k recently. 3000 stays the default floor.
- **Carrier of a commune:** the same-name place, else the largest place in the polygon.
- **Graph projection:** project the commune border graph onto carrier places. Communes without a carrier remain transit nodes so hops count communes.

### Build Results (depth 2)

| Country | Communes (L8 in extract) | Places at depth 2 | Carriers | Edges | Isolated carriers | Uncarried places | Unclosed units |
|---|---|---|---|---|---|---|---|
| ro | 3,386 | 1,834 | 1,741 | 3,315 | 23 | 85 | 193 (almost all foreign) |
| hu | 3,448 | 597 | 475 | 617 | 63 | 121 | 263 (almost all foreign) |

- Depth 1 edges are unchanged (RO 102, HU 41).
- Edges link only communes that both have a carrier, so a depth-2 neighbour set is the bordering communes that are known gazetteer places. Communes without a place are invisible, and 2-hop walks are a lower bound. Raising place coverage (keep rule) is what densifies this; isolated carriers (e.g. Ciucea, Barcs, Balatonfüred) have all neighbours placeless.
- No ownership mask is needed: a unit without a dataset place inside it never gets a carrier, so foreign units never produce edges. HU's two unclosed counties therefore no longer matter, and only about 2 genuinely Hungarian communes stay unclosed (Ásotthalom, Kelebia, the open OSM relation near 19.65E 46.18N); Ásotthalom's place is reported in `placesWithoutUnit`.
- Outside any polygon: RO București and its sectors (not L8 communes), HU Ásotthalom.
- `uncarried` places share a commune with a larger or same-name carrier and get no edges (villages inside a commune).
- Tests: `tests/communes.spec.ts` (synthetic OPL), `tests/neighbours.spec.ts` depth-2 block with `tests/fixtures/neighbours-depth2.json` (borders, non-borders, isolated), `test/title-neighbours.spec.ts`.
- Behaviour change: a bare depth-2 match (`Iasi`) now expands to its commune neighbours under `neighbours` with default anchors; with `anchors: 'strong'` (text, title) only a cued mention expands.

### Open Items (RO)

0. Implement `unitPopulation` in the dataset build (`enrich`) so communes crossing 3,000 keep their seat; regenerate, rebuild boundaries, pack.
1. Seat coverage of the 642 promotable communes (PPLA2 2,988 vs ADM2 3,181).
2. Inner rings are ignored (enclaves resolve by smallest bbox); RO has one unclosed commune ring.
3. Review of the 94 seat/commune name conflicts.
4. New-key collision rule, only if rows are ever added.

### HU Findings

- Depth 2 already approximates the municipality tier at >= 3000: 422 units by summed population vs 421 existing places. Only `zomba` would be promoted, so no keep-rule change.
- No own tag exists. Build a national mask from L5/L6 units whose `ISO3166-2` starts `HU-`; the L2 country polygon did not assemble. Level 8 units outside the mask are foreign.
- A proper ring assembler is not needed: a backtracking assembler closes exactly the same units as the simple stitcher. The two counties are open in the OSM extract itself (two way endpoints about 3 km apart, no missing members).
- Budapest resolves as one depth-2 carrier (`budapest_budapest`) bordering its agglomeration communes. Miskolc sub-part (PPLX) policy and the `ujszeged_hungary` depth-1 quirk are left alone.
### ET / LV / LT Findings

Depth-2 places in these countries are towns and municipality seats (EE 58, LV 77, LT 90), so the unit tier is the municipality, not a commune. The OSM level that works was chosen by measuring carriers, edges and isolated carriers per level:

| Country | Tier chosen | Why | Rejected |
|---|---|---|---|
| et | L7 (vald/linn) | 78 of 80 polygons close; 42 carriers, 42 edges, 6 isolated | L6 is depth 1 (maakond); L9 villages have 56 carriers but only 20 edges |
| lv | L5 (novads / state city) | 39 carriers, 75 edges, 3 isolated; the carrier is each novads' seat town | L7+L8 (towns plus pagasts): 11 edges, 43 isolated, because towns are enclaves inside pagasts that have no place |
| lt | L5 (savivaldybe) | 56 carriers, 119 edges, 2 isolated; the carrier is the seat town | L8 seniunija: 4 edges |

- LV and LT depth 1 and depth 2 share or sit next to the same OSM polygons, but they are independent graphs: depth 1 joins by name, depth 2 by position.
- Depth-1 edges are unchanged (ET 28, LV 90, LT 18).
- Carrier-to-carrier only, as for RO/HU: places in a municipality that already has a seat carrier get no edges (ET Voru and Viljandi have no neighbours because the neighbouring valds have no place; ET Voru linn is its own polygon, enclosed by Voru vald). Multi-hop is a lower bound.
- `geometry.ts` `boundingBox` was rewritten as a loop. The spread form overflowed the stack on large EE polygons.
- Tests: depth-2 cues in `tests/fixtures/tier-cues.json`, borders, apart, isolated and cued cases in `tests/fixtures/neighbours-depth2.json`, plus ET/LV/LT cases in `test/title-neighbours.spec.ts` and `test/ingest-neighbours.spec.ts`.
- NG depth 2 (LGA seats, names differ from the unit names) is still undecided: unit tier vs distance-based `nearby`.

## Pending

1. **LV Varakļānu novads** has no OSM relation, so it has no neighbours. Revisit when OSM adds it.
2. **Settlement-level neighbours.** RO plan and HU findings are in Depth 2 above.
3. **NG depth 2** is skipped by decision for now; the options are between a unit tier (LGA polygons, 690 PPLA2 seats whose names differ from LGA names) and a distance-based relation. EE, LV and LT are built (see ET / LV / LT Findings).
4. **Isolated units**, if the reports show many, would need a geometry-touch
   fallback. Explicitly not wanted yet.
5. **Licence note.** OSM data is ODbL. Whether a derived adjacency graph triggers
   share-alike is a legal question that has not been answered.

## Build Results

Last run: 2026-11-11 against Geofabrik `-latest` extracts. RO, HU, EE and NG joined all units with zero unmatched, ambiguous or isolated. LV and LT are fully joined except one LV place with no OSM relation.

| Country | Tier | OSM `admin_level` | Units | Places at depth | Edges | Notes |
|---|---|---|---|---|---|---|
| ro | depth 1 counties | 4 | 42 | 42 | 102 | București touches only Ilfov |
| hu | depth 1 megye | 6 | 20 | 21 | 41 | `ujszeged_hungary` is a settlement stored at depth 1 (dataset quirk), correctly left unjoined |
| et | depth 1 maakond | 6 | 15 | 15 | 28 | Islands link to neighbours through maritime boundary ways |
| ng | depth 1 states | 4 | 37 | 37 | 86 | Lagos touches only Ogun |
| lv | depth 1 novadi + state cities | 5 | 42 | 43 | 90 | `Valmieras novads` pinned by `unitOverrides`. `varaklanu_novads` has no OSM municipality relation in the extract, left without a unit |
| lt | depth 1 counties | 4 | 10 | 10 | 18 | `Panevėžio apskritis` pinned by `unitOverrides` |
| et | depth 2 vald/linn | 7 | 80 | 58 | 42 | 42 carriers, 6 isolated, 16 uncarried |
| lv | depth 2 novads seat towns | 5 | 53 | 77 | 75 | 39 carriers, 3 isolated, 38 uncarried; foreign units in extract have no carrier |
| lt | depth 2 savivaldybe seat towns | 5 | 68 | 90 | 119 | 56 carriers, 2 isolated, 34 uncarried |

Depth 2 is covered for RO and HU (see Depth 2 above). Elsewhere it holds GeoNames settlements, not admin units. NG LGAs exist in OSM at `admin_level=6` but have no nodes in our dataset.

Sanity checks to repeat when a country is added: a capital or enclave has few
neighbours (București has one), border units do not list foreign units, and the
edge count is plausible for the country's unit count.
