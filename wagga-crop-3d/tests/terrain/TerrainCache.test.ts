import { describe, expect, it } from 'vitest';
import { TerrainCache } from '../../src/terrain/TerrainCache';
import { meshPayloadBytes } from '../../src/terrain/TerrainBackend';
import type { MeshPayload } from '../../src/terrain/TerrainBackend';

function payloadOf(floats: number, indices: number): MeshPayload {
  return {
    positions: new Float32Array(floats * 3),
    normals: new Float32Array(floats * 3),
    uvs: new Float32Array(floats * 2),
    indices: new Uint32Array(indices),
    skirtFlags: new Uint8Array(floats),
    skirtSources: new Uint32Array(0),
    skirtDepth: 20,
    heights: new Float32Array(floats),
    cornerX: 0,
    cornerZ: 0,
    step: 20,
    vertices: Math.round(Math.sqrt(floats)),
  };
}

/** 100-byte payload (one Uint32Array(25)). */
function payload100(): MeshPayload {
  return {
    positions: new Float32Array(0),
    normals: new Float32Array(0),
    uvs: new Float32Array(0),
    indices: new Uint32Array(25),
    skirtFlags: new Uint8Array(0),
    skirtSources: new Uint32Array(0),
    skirtDepth: 0,
    heights: new Float32Array(0),
    cornerX: 0,
    cornerZ: 0,
    step: 0,
    vertices: 0,
  };
}

describe('TerrainCache (LRU byte budget)', () => {
  it('stores, refreshes and deletes payloads', () => {
    const cache = new TerrainCache(1024);
    const a = payloadOf(4, 6);
    cache.set('lod20/0:0', a);
    expect(cache.has('lod20/0:0')).toBe(true);
    expect(cache.get('lod20/0:0')).toBe(a);
    expect(cache.byteLength).toBe(meshPayloadBytes(a));
    expect(cache.delete('lod20/0:0')).toBe(true);
    expect(cache.get('lod20/0:0')).toBeUndefined();
    expect(cache.byteLength).toBe(0);
    expect(cache.delete('lod20/0:0')).toBe(false);
  });

  it('evicts least-recently-used entries to respect the byte budget', () => {
    // Budget fits exactly 2 entries of 100 bytes.
    const cache = new TerrainCache(250);
    cache.set('a', payload100());
    cache.set('b', payload100());
    cache.set('c', payload100()); // 'a' evicted (oldest, untouched)
    expect(cache.byteLength).toBe(200);
    expect([...cache.keys()]).toEqual(['b', 'c']);

    cache.set('d', payload100()); // 'b' evicted
    expect([...cache.keys()]).toEqual(['c', 'd']);

    // get() refreshes recency: inserting 'e' evicts 'd', not 'c'.
    cache.get('c');
    cache.set('e', payload100());
    expect([...cache.keys()]).toEqual(['c', 'e']);
    expect(cache.stats().evictions).toBe(3);
    expect(cache.stats().bytes).toBe(200);
  });

  it('replaces an existing key without double counting', () => {
    const cache = new TerrainCache(1000);
    const first = payloadOf(10, 10);
    const second = payloadOf(20, 20);
    cache.set('k', first);
    cache.set('k', second);
    expect(cache.size).toBe(1);
    expect(cache.byteLength).toBe(meshPayloadBytes(second));
    expect(cache.get('k')).toBe(second);
  });

  it('keeps a single oversized entry (an entry cannot evict itself)', () => {
    const cache = new TerrainCache(10);
    const big = payloadOf(10, 10); // > 10 bytes
    cache.set('big', big);
    expect(cache.size).toBe(1);
    expect(cache.get('big')).toBe(big);
  });

  it('clear() resets everything', () => {
    const cache = new TerrainCache(10_000);
    cache.set('x', payloadOf(8, 8));
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.byteLength).toBe(0);
    expect(cache.stats().entries).toBe(0);
  });

  it('rejects non-positive budgets', () => {
    expect(() => new TerrainCache(0)).toThrow(RangeError);
  });
});
