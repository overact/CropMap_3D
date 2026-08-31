/**
 * Default TerrainBackend implementation: CPU mesh building inside a Vite
 * module Web Worker, ordinary THREE.BufferGeometry results, NO GPU
 * height-texture displacement.
 *
 * The heavy lifting (zlib inflate, uint16 -> metres, grid + skirt meshing)
 * happens in src/workers/terrain.worker.ts; this class owns the
 * TerrainTileManager (queue, cache, auto-LOD state machine), hands payloads
 * to THREE and implements the public TerrainBackend contract:
 *
 *   loadBlock(id, lod)  -> Promise<THREE.Object3D>   (id "row:col", lod 0..3)
 *   unloadBlock(id)     -> void                      (frees all levels of id)
 *   sampleHeight(x, z)  -> number | undefined        (bilinear, finest LOD)
 */
import * as THREE from 'three';
import { TerrainTileManager } from './TerrainTileManager';
import type { TerrainTileManagerOptions } from './TerrainTileManager';
import type { TerrainBackend, WorkerFactory } from './TerrainBackend';

export interface CpuMeshTerrainBackendOptions
  extends Omit<TerrainTileManagerOptions, 'workerFactory'> {
  /** Override the real module worker (tests inject fakes). */
  workerFactory?: WorkerFactory;
}

/** Real Vite worker factory: `new Worker(new URL(...), { type: 'module' })`. */
export function createTerrainWorker(): Worker {
  return new Worker(new URL('../workers/terrain.worker.ts', import.meta.url), {
    type: 'module',
  });
}

export class CpuMeshTerrainBackend implements TerrainBackend {
  readonly manager: TerrainTileManager;

  constructor(options: CpuMeshTerrainBackendOptions) {
    const { workerFactory, ...managerOptions } = options;
    this.manager = new TerrainTileManager({
      ...managerOptions,
      workerFactory: workerFactory ?? createTerrainWorker,
    });
  }

  /** Group holding every terrain mesh; add it to the scene once. */
  get object(): THREE.Object3D {
    return this.manager.root;
  }

  async loadBlock(id: string, lod: number): Promise<THREE.Object3D> {
    return this.manager.loadBlockMesh(id, lod);
  }

  unloadBlock(id: string): void {
    this.manager.unloadBlock(id);
  }

  sampleHeight(localX: number, localZ: number): number | undefined {
    return this.manager.sampleHeight(localX, localZ);
  }

  /** Per-frame auto-LOD orchestration (see TerrainTileManager.update). */
  update(camera: { position: THREE.Vector3 }, profile?: 'AUTO' | 'STANDARD' | 'LOW_POWER'): void {
    this.manager.update(camera, profile);
  }

  /** Convenience passthrough for status bars/tests. */
  stats(): ReturnType<TerrainTileManager['stats']> {
    return this.manager.stats();
  }

  dispose(): void {
    this.manager.dispose();
  }
}
