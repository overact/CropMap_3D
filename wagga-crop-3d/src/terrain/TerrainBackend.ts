/**
 * Terrain backend contract (goal doc section 15) plus the shared types that
 * flow between the main thread, the worker and the cache.
 *
 * Block identity: `id` is always `"<row>:<col>"`. `lod` is an index into
 * LEVEL_NAMES: 0 = overview40 (5 km block, 126x126 @ 40 m), 1 = lod20,
 * 2 = lod10, 3 = lod05 (1 km tiles, 51/101/201 vertices).
 */
import type * as THREE from 'three';

/** Manifest level names ordered coarse -> fine. Index == the `lod` argument. */
export const LEVEL_NAMES = ['overview40', 'lod20', 'lod10', 'lod05'] as const;
export type LevelName = (typeof LEVEL_NAMES)[number];

export function levelNameFor(lod: number): LevelName {
  const name = LEVEL_NAMES[lod];
  if (!name) {
    throw new RangeError(`lod index ${lod} is out of range [0, ${LEVEL_NAMES.length - 1}]`);
  }
  return name;
}

/** True for the 1 km child-tile levels (lod20 / lod10 / lod05). */
export function isChildLevel(level: LevelName): boolean {
  return level !== 'overview40';
}

/** Tile size and vertex count per manifest level name. */
export interface LevelGeometry {
  vertices: number;
  tileSizeM: number;
}

/**
 * Full mesh payload produced by the worker for one tile. All positions are
 * tile-local: vertex (i, j) sits at
 *   x = j * step, z = i * step (step = tileSizeM / (vertices - 1)),
 *   y = elevation - baseElevation,
 * and the receiving mesh is placed at scene offset (cornerX, 0, cornerZ).
 * UVs are global AOI UVs (docs/data-formats.md) so the 2500x2500 texture maps
 * seamlessly across tile borders.
 */
export interface MeshPayload {
  /** 3 floats per vertex, tile-local metres. */
  positions: Float32Array;
  /** 3 floats per vertex, analytic heightfield normals (skirt normals copied from their border source). */
  normals: Float32Array;
  /** 2 floats per vertex, global AOI UVs. */
  uvs: Float32Array;
  /** Triangle indices (surface + skirt); all current levels fit Uint16. */
  indices: Uint16Array;
  /** 1 byte per vertex: 1 = skirt duplicate, 0 = heightfield surface. */
  skirtFlags: Uint8Array;
  /** Index into the surface vertices for each skirt vertex (same order as skirtFlags==1). */
  skirtSources: Uint32Array;
  /** Skirt extrusion depth in metres (2% of tile size, min 3 m). */
  skirtDepth: number;
  /** Decoded heights in metres, row-major vertices x vertices (for sampleHeight). */
  heights: Float32Array;
  /** Scene-space X of the tile's NW corner (west - originE). */
  cornerX: number;
  /** Scene-space Z of the tile's NW corner (-(north - originN)). */
  cornerZ: number;
  /** Grid step in metres. */
  step: number;
  /** Vertices per axis. */
  vertices: number;
}

/** CPU byte footprint of a payload (for LRU accounting). */
export function meshPayloadBytes(payload: MeshPayload): number {
  return (
    payload.positions.byteLength +
    payload.normals.byteLength +
    payload.uvs.byteLength +
    payload.indices.byteLength +
    payload.skirtFlags.byteLength +
    payload.skirtSources.byteLength +
    payload.heights.byteLength
  );
}

/** The public terrain surface contract (goal doc section 15). */
export interface TerrainBackend {
  /** Loads (or fetches from cache) the block and returns a ready Object3D. */
  loadBlock(id: string, lod: number): Promise<THREE.Object3D>;
  /** Unloads every loaded level for the block id ("<row>:<col>") and frees memory. */
  unloadBlock(id: string): void;
  /**
   * Bilinear height sample in scene-local metres; the finest loaded LOD wins.
   * Undefined when no tile covering the point is loaded.
   */
  sampleHeight(localX: number, localZ: number): number | undefined;
}

// ---------------------------------------------------------------------------
// Worker protocol
// ---------------------------------------------------------------------------

export interface TerrainAoiMessage {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Main thread -> worker: build one tile mesh. */
export interface TerrainWorkerBuildRequest {
  type: 'build';
  jobId: number;
  level: LevelName;
  row: number;
  col: number;
  vertices: number;
  tileSizeM: number;
  /** EPSG:7855 west edge of the tile. */
  west: number;
  /** EPSG:7855 north edge of the tile (row 0 = northernmost). */
  north: number;
  originE: number;
  originN: number;
  baseElevation: number;
  aoi: TerrainAoiMessage;
  elevationScale: number;
  elevationOffset: number;
  /** Payload encoding (default raw little-endian uint16). */
  encoding?: 'raw' | 'delta-shuffle';
  /** zlib-compressed tile bytes (transferred). */
  buffer: ArrayBuffer;
}

export type TerrainWorkerRequest = TerrainWorkerBuildRequest;

/** Worker -> main thread: built mesh payload (arrays transferred). */
export interface TerrainWorkerDoneResponse {
  type: 'done';
  jobId: number;
  payload: MeshPayload;
}

export interface TerrainWorkerErrorResponse {
  type: 'error';
  jobId: number;
  message: string;
}

export type TerrainWorkerResponse = TerrainWorkerDoneResponse | TerrainWorkerErrorResponse;

/**
 * Minimal worker surface used by the manager. A real `Worker` satisfies it;
 * tests inject a fake. Message payloads follow the structured-clone rules.
 */
export interface WorkerLike {
  postMessage(message: TerrainWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<TerrainWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export type WorkerFactory = () => WorkerLike;

// ---------------------------------------------------------------------------
// Tunable thresholds (goal doc section 15 item 4; "start here, tune later")
// ---------------------------------------------------------------------------

export const TERRAIN_THRESHOLDS = {
  /** Request lod05 below this distance-to-tile (metres)... and below the altitude cap. */
  child5mDistanceM: 1200,
  /** ...and only when camera altitude is below this (metres). */
  child5mMaxAltitudeM: 1500,
  /** Request lod10 below this distance-to-tile (metres). */
  child10mDistanceM: 3500,
  /** Start loading the 25 children of a 5 km block below this distance (metres). */
  childrenLoadDistanceM: 4500,
  /** Unload children again above this distance (metres) — hysteresis band 4.5-5.5 km. */
  childrenUnloadDistanceM: 5500,
  /** Max tile requests in flight. */
  concurrency: 6,
  /** LRU cache budget (256 MB). */
  budgetBytes: 256 * 1024 * 1024,
} as const;
