/**
 * LRU payload cache with a byte budget (goal doc section 15 item 6).
 *
 * Caches the CPU-side MeshPayload arrays so a tile that scrolls out of view
 * and back can be re-meshed without a worker round trip. GPU buffers are NOT
 * cached here — they live (and die) with each THREE.BufferGeometry.
 *
 * Implementation: a Map keyed by tile key ("level/row:col"). Map iteration
 * order is insertion order; `get` re-inserts to mark the entry most recently
 * used, and eviction walks from the oldest end.
 */
import { meshPayloadBytes } from './TerrainBackend';
import type { MeshPayload } from './TerrainBackend';

export interface TerrainCacheStats {
  entries: number;
  bytes: number;
  budgetBytes: number;
  evictions: number;
}

export class TerrainCache {
  private readonly map = new Map<string, MeshPayload>();
  private readonly budget: number;
  private cachedBytes = 0;
  private evictionCount = 0;

  constructor(budgetBytes: number = 256 * 1024 * 1024) {
    if (!(budgetBytes > 0)) {
      throw new RangeError('TerrainCache budget must be positive');
    }
    this.budget = budgetBytes;
  }

  /** Most-recent-use lookup; returns undefined on miss. */
  get(key: string): MeshPayload | undefined {
    const payload = this.map.get(key);
    if (payload !== undefined) {
      // Refresh recency by re-inserting at the MRU end.
      this.map.delete(key);
      this.map.set(key, payload);
    }
    return payload;
  }

  /** Lookup without refreshing recency (e.g. stats/sampling heuristics). */
  peek(key: string): MeshPayload | undefined {
    return this.map.get(key);
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  /**
   * Inserts or replaces an entry, then evicts least-recently-used entries
   * until the total fits the budget. A single oversized entry is kept (it
   * alone may exceed the budget) once it is the only one left.
   */
  set(key: string, payload: MeshPayload): void {
    const previous = this.map.get(key);
    if (previous !== undefined) {
      this.cachedBytes -= meshPayloadBytes(previous);
      this.map.delete(key);
    }
    this.map.set(key, payload);
    this.cachedBytes += meshPayloadBytes(payload);
    this.evictToFit();
  }

  delete(key: string): boolean {
    const payload = this.map.get(key);
    if (payload === undefined) {
      return false;
    }
    this.cachedBytes -= meshPayloadBytes(payload);
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
    this.cachedBytes = 0;
  }

  get byteLength(): number {
    return this.cachedBytes;
  }

  get size(): number {
    return this.map.size;
  }

  get budgetLimit(): number {
    return this.budget;
  }

  stats(): TerrainCacheStats {
    return {
      entries: this.map.size,
      bytes: this.cachedBytes,
      budgetBytes: this.budget,
      evictions: this.evictionCount,
    };
  }

  /** Keys in LRU order (oldest first). */
  keys(): IterableIterator<string> {
    return this.map.keys();
  }

  private evictToFit(): void {
    while (this.cachedBytes > this.budget && this.map.size > 1) {
      const oldest = this.map.keys().next();
      if (oldest.done || oldest.value === undefined) {
        break;
      }
      this.delete(oldest.value);
      this.evictionCount += 1;
    }
  }
}
