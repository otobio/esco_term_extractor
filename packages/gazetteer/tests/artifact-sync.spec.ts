/**
 * Guards the committed artifacts against drift: data/gazetteer.gzb must be exactly what
 * `pack` produces from the committed JSONL dataset + boundary adjacency files. A failure
 * means the dataset or boundaries changed without re-running `npm run pack` (or the
 * reverse). No GeoNames inputs needed.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATA_DIR, loadBoundaryEdges, pack } from '../src/gazetteer-bin.ts';
import { loadFile, loadHomeOwnedNames } from '../src/location-store.ts';

describe('committed artifacts are in sync', () => {
  it('data/gazetteer.gzb equals pack(location-dataset.jsonl, boundaries, home-owned-names.json)', async () => {
    const { records } = await loadFile(join(DATA_DIR, 'location'));
    const edges = await loadBoundaryEdges(join(DATA_DIR, 'boundaries'));
    const homeOwnedNames = await loadHomeOwnedNames(join(DATA_DIR, 'location'));
    const committed = await readFile(join(DATA_DIR, 'gazetteer.gzb'));
    expect(pack(records, edges, homeOwnedNames).equals(committed)).toBe(true);
  });

  it('dataset meta checksum matches the JSONL bytes', async () => {
    const { createHash } = await import('node:crypto');
    const jsonl = await readFile(join(DATA_DIR, 'location', 'location-dataset.jsonl'), 'utf8');
    const { meta } = await loadFile(join(DATA_DIR, 'location'));
    expect(createHash('sha256').update(jsonl).digest('hex')).toBe(meta.checksum);
  });
});
