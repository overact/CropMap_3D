/**
 * Synthetic terrain fixtures for the unit tests: a manifest honouring
 * docs/data-formats.md, deterministic zlib-compressed tiles (node:zlib, the
 * same RFC 1950 container the browser's DecompressionStream('deflate')
 * decodes) and a fake worker so the whole manager pipeline runs in vitest
 * without a real Worker.
 *
 * Quantisation uses one FIXED scale/offset for every tile (heights span
 * ~130..270 m, so the uint16 range is used comfortably); the manifest carries
 * exactly the metadata the fetch path encodes with, keeping decode/encode
 * consistent without sampling millions of grid points at module load.
 */
import { deflateSync } from 'node:zlib';
import { buildTileMesh } from '../../src/terrain/meshBuilder';
import { decodeTile } from '../../src/terrain/tileDecode';
import type { MeshPayload, TerrainWorkerBuildRequest, TerrainWorkerResponse } from '../../src/terrain/TerrainBackend';
import type { TerrainManifest } from '../../src/terrain/manifest';

export const MANIFEST_URL = 'https://unit.test/data/wagga-2021/terrain/terrain_manifest.json';

/** Smooth, deterministic elevation field over the AOI (metres). */
export function syntheticElevation(easting: number, northing: number): number {
  return 200 + 40 * Math.sin(easting / 3000) + 30 * Math.cos(northing / 2500);
}

/** Fixed quantisation constants shared by the manifest and the tile bytes. */
export const FIXTURE_ELEVATION_OFFSET = 130;
export const FIXTURE_ELEVATION_SCALE = 140 / 65535;

/** Encodes heights with the shared fixed quantisation (like the python builder). */
export function encodeTile(heights: Float32Array): Uint8Array {
  const u16 = new Uint16Array(heights.length);
  for (let i = 0; i < heights.length; i += 1) {
    u16[i] = Math.round(((heights[i] ?? 0) - FIXTURE_ELEVATION_OFFSET) / FIXTURE_ELEVATION_SCALE);
  }
  return deflateSync(u16);
}

/** Height grid for one tile, row-major, vertex (i, j) = (west + j*step, north - i*step). */
export function tileHeightGrid(vertices: number, tileSizeM: number, row: number, col: number): Float32Array {
  const step = tileSizeM / (vertices - 1);
  const west = 529000 + col * tileSizeM;
  const north = 6134000 - row * tileSizeM;
  const heights = new Float32Array(vertices * vertices);
  for (let i = 0; i < vertices; i += 1) {
    for (let j = 0; j < vertices; j += 1) {
      heights[i * vertices + j] = syntheticElevation(west + j * step, north - i * step);
    }
  }
  return heights;
}

function metaRecord(prefix: 'block' | 'tile', count: number): Record<string, { elevationOffset: number; elevationScale: number }> {
  const record: Record<string, { elevationOffset: number; elevationScale: number }> = {};
  for (let r = 0; r < count; r += 1) {
    for (let c = 0; c < count; c += 1) {
      record[`${prefix}_${r}_${c}.bin.zlib`] = {
        elevationOffset: FIXTURE_ELEVATION_OFFSET,
        elevationScale: FIXTURE_ELEVATION_SCALE,
      };
    }
  }
  return record;
}

export const MANIFEST: TerrainManifest = {
  aoi: { west: 529000, south: 6109000, east: 554000, north: 6134000, crs: 'EPSG:7855' },
  origin: { easting: 541500, northing: 6121500 },
  baseElevation: 130,
  firstPercentileElevation: 131.2,
  levels: {
    overview40: { res: 40, vertices: 126, tiles: '5x5', tileSizeM: 5000 },
    lod20: { res: 20, vertices: 51, tiles: '25x25', tileSizeM: 1000 },
    lod10: { res: 10, vertices: 101, tiles: '25x25', tileSizeM: 1000 },
    lod05: { res: 5, vertices: 201, tiles: '25x25', tileSizeM: 1000 },
  },
  overview: metaRecord('block', 5),
  lodTiles: {
    lod20: metaRecord('tile', 25),
    lod10: metaRecord('tile', 25),
    lod05: metaRecord('tile', 25),
  },
};

/** Fetch implementation serving the manifest and synthetic zlib tiles. */
export function fixtureFetch(manifest: unknown = MANIFEST): typeof fetch {
  return (async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url === MANIFEST_URL) {
      return new Response(JSON.stringify(manifest));
    }
    const match =
      /\/(overview40|lod20|lod10|lod05)\/(block|tile)_(\d+)_(\d+)\.bin\.zlib$/.exec(url);
    if (match) {
      const level = match[1] ?? '';
      const row = Number(match[3] ?? 0);
      const col = Number(match[4] ?? 0);
      const levelInfo = MANIFEST.levels[level as keyof typeof MANIFEST.levels];
      const hasMeta =
        level === 'overview40'
          ? MANIFEST.overview[`block_${row}_${col}.bin.zlib`] !== undefined
          : MANIFEST.lodTiles[level]?.[`tile_${row}_${col}.bin.zlib`] !== undefined;
      if (levelInfo && hasMeta) {
        const bytes = encodeTile(tileHeightGrid(levelInfo.vertices, levelInfo.tileSizeM, row, col));
        return new Response(bytes);
      }
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
}

/**
 * Fake WorkerLike that performs the real decode+mesh pipeline (next tick)
 * using the same pure modules as src/workers/terrain.worker.ts.
 */
export class FakeTerrainWorker {
  terminated = false;
  handled = 0;
  onmessage: ((event: MessageEvent<TerrainWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  postMessage(request: TerrainWorkerBuildRequest): void {
    this.handled += 1;
    queueMicrotask(async () => {
      if (this.terminated) {
        return;
      }
      try {
        const heights = await decodeTile(request.buffer, {
          elevationScale: request.elevationScale,
          elevationOffset: request.elevationOffset,
        });
        const payload: MeshPayload = buildTileMesh({
          heights,
          vertices: request.vertices,
          tileSizeM: request.tileSizeM,
          west: request.west,
          north: request.north,
          originE: request.originE,
          originN: request.originN,
          baseElevation: request.baseElevation,
          aoi: request.aoi,
        });
        this.onmessage?.({
          data: { type: 'done', jobId: request.jobId, payload },
        } as MessageEvent<TerrainWorkerResponse>);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.onmessage?.({
          data: { type: 'error', jobId: request.jobId, message },
        } as MessageEvent<TerrainWorkerResponse>);
      }
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}
