# Gazetteer Coding Guide

This guide is for changes inside `packages/gazetteer`. The package is a
precision-first place matcher, so the right fix is usually the one that improves
the place tree or the surface set without widening the matcher itself.

## How To Think About A Change

Before editing code, classify the problem:

- wrong canonical place
- missing alternate surface
- bad tree shape
- bad country gate
- false positive from a common word
- stale generated artifact
- incorrect build input

Then change the layer that owns that problem. Do not push an import-data issue into the
resolver, and do not push a resolver issue into generated data.

## Preferred Change Order

1. Check whether the canonical node already exists.
2. Check whether the missing behavior is just a surface.
3. Fix the importer/enrichment code if the dataset is wrong.
4. Rebuild the dataset and runtime binary.
5. Add regression tests.

If the same node is already present, prefer adding a surface to that node over
creating a duplicate node.

## Importer-First Rule

The importer and enrichment code are the durable edit point. The JSONL dataset and
the packed binary are generated outputs, not the place to encode the business
decision. MySQL is a write-only copy and is never read back, so editing it does not
persist anything.

Change the importer/enrichment code when:

- a new surface must be persisted
- a canonical node needs enrichment
- a locale-specific spelling variant must survive rebuilds

Use a source edit in the build logic only when the build logic itself is wrong.

`Magyarország` belongs on the Hungary node. `Külföld` does not belong in the
location tree at all.

Past one-off DB migration scripts are not part of the repo. Do not reintroduce
them: a DB edit never reaches the dataset.

## Build And Verify

For data changes, the normal loop is:

1. Change the importer/enrichment code.
2. Rebuild the dataset export (`npm run build:dataset`).
3. Repack the runtime binary (`npm run pack`).
4. Run the focused tests.
5. Inspect the generated diff only after the source change is known.

If the dataset diff is larger than the change you intended, treat that as a smell
unless the change is intentionally in build logic.

## Test Strategy

Write tests for the decision, not just the code path.

Add:

- a positive test for the intended canonical place
- a negative test for the nearest false positive
- a data-integrity test when the stored surfaces matter
- a rebuild/pack test if the runtime binary is part of the change

Prefer the smallest focused test file that exercises the affected layer.

## Common Mistakes

- adding a new node when a surface would do
- moving a type word into the tree
- fixing the runtime artifact without fixing the importer
- widening fuzzy matching to cover a single missing alias
- letting workplace or inference terms masquerade as locations
- forgetting to rebuild the packed binary after the dataset changes

## Review Checklist

Before merging, confirm:

- the canonical node already existed or was added intentionally
- the surface set is minimal and correct
- the tree shape did not regress
- the locale gate still works
- the JSONL dataset and packed runtime artifact agree
- the tests cover both the new match and the nearest false positive

## Files You Will Usually Touch

- [`src/location-store.ts`](../src/location-store.ts)
- [`src/resolver.ts`](../src/resolver.ts)
- [`src/gazetteer-bin.ts`](../src/gazetteer-bin.ts)
- [`tests/gazetteer.spec.ts`](../tests/gazetteer.spec.ts)
- [`tests/location-store.spec.ts`](../tests/location-store.spec.ts)

