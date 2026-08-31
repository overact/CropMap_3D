/**
 * Terrain layer wiring (integration entry point).
 *
 * ```ts
 * const terrain = await createTerrainLayer(
 *   scene,
 *   './data/wagga-2021/terrain/terrain_manifest.json',
 *   { budgetBytes: 256 * 1024 * 1024 },
 * );
 * // per frame:
 * terrain.update(camera, renderProfile);
 * // teardown:
 * terrain.dispose();
 * ```
 */
import * as THREE from 'three';
import { CpuMeshTerrainBackend } from './CpuMeshTerrainBackend';
import type { CpuMeshTerrainBackendOptions } from './CpuMeshTerrainBackend';
import { parseTerrainManifest } from './manifest';
import type { TerrainManifest } from './manifest';
import type { TerrainBackend } from './TerrainBackend';
import type { RenderProfile } from '../types';

export interface TerrainLayerOptions
  extends Omit<CpuMeshTerrainBackendOptions, 'manifest' | 'manifestUrl'> {
  /** Fetch implementation override (unit tests mock this). */
  fetchImpl?: typeof fetch;
  /** Worker factory override (unit tests inject a synchronous fake). */
  workerFactory?: CpuMeshTerrainBackendOptions['workerFactory'];
  /** Error sink; defaults to console.error. */
  onLoadError?: (error: Error) => void;
}

export interface TerrainLayer {
  /** The TerrainBackend (loadBlock/unloadBlock/sampleHeight). */
  backend: CpuMeshTerrainBackend;
  /** Direct access to the parsed manifest. */
  manifest: TerrainManifest;
  /** Object3D holding every terrain mesh (already added to the scene). */
  object: THREE.Object3D;
  /** Per-frame auto-LOD orchestration; call from the render loop. */
  update(camera: { position: THREE.Vector3 }, profile?: RenderProfile): void;
  /** Height pick helper, mirrors backend.sampleHeight. */
  sampleHeight(localX: number, localZ: number): number | undefined;
  /** Removes the layer from the scene and frees everything. */
  dispose(): void;
}

/**
 * Loads + zod-validates terrain_manifest.json, wires the worker, the tile
 * manager and the LOD state machine, and adds a terrain root group to the
 * scene. Tile binaries are fetched relative to the manifest URL directory.
 */
export async function createTerrainLayer(
  scene: THREE.Object3D,
  manifestUrl: string,
  options: TerrainLayerOptions = {},
): Promise<TerrainLayer> {
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const response = await fetchImpl(manifestUrl);
  if (!response.ok) {
    throw new Error(`terrain manifest fetch failed (${response.status}) for ${manifestUrl}`);
  }
  const manifest = parseTerrainManifest(await response.json());

  const onLoadError = options.onLoadError ?? ((error: Error) => console.error('[terrain]', error));
  const backend = new CpuMeshTerrainBackend({
    ...options,
    manifest,
    manifestUrl,
    onLoadError,
  });

  scene.add(backend.object);

  return {
    backend,
    manifest,
    object: backend.object,
    update: (camera, profile) => backend.update(camera, profile),
    sampleHeight: (localX, localZ) => backend.sampleHeight(localX, localZ),
    dispose: () => {
      scene.remove(backend.object);
      backend.dispose();
    },
  };
}

export type { TerrainBackend };
export { CpuMeshTerrainBackend, createTerrainWorker } from './CpuMeshTerrainBackend';
export { TerrainTileManager, parseBlockId } from './TerrainTileManager';
export type {
  TerrainTileManagerOptions,
  TerrainManagerStats,
  BlockStateSnapshot,
} from './TerrainTileManager';
export { TerrainCache } from './TerrainCache';
export { CameraPresetManager, DEFAULT_PRESETS, presetToScene, easeInOutCubic } from './CameraPresetManager';
export type { CameraPresetDefinition, MapControlsLike, ApplyPresetOptions } from './CameraPresetManager';
export { LEVEL_NAMES, TERRAIN_THRESHOLDS, levelNameFor, meshPayloadBytes } from './TerrainBackend';
export type { LevelName, MeshPayload, TerrainWorkerRequest, TerrainWorkerResponse, WorkerLike } from './TerrainBackend';
export {
  ORIGIN_E,
  ORIGIN_N,
  DEFAULT_AOI,
  eastNorthToLocal,
  localToEastNorth,
  aoiUv,
  uvToEastNorth,
} from './coordinates';
export { parseTerrainManifest } from './manifest';
export type { TerrainManifest, TerrainLevel, TileQuantisation } from './manifest';
export { decodeTile } from './tileDecode';
export {
  buildTileMesh,
  sampleHeightGrid,
  skirtDepthFor,
  skirtVertexCount,
  tileIndexCount,
  getMergedIndexTemplate,
} from './meshBuilder';
export type { BuildTileMeshInput } from './meshBuilder';
export {
  selectChildLod,
  shouldRequestChildren,
  shouldUnloadChildren,
  distanceToBox2D,
  tileBox2D,
} from './lod';
