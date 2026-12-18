/**
 * Terrain geometry worker (default CpuMeshTerrainBackend path).
 *
 * Receives { tile bytes + metadata } per docs/data-formats.md, inflates the
 * zlib payload with DecompressionStream('deflate'), converts the quantised
 * uint16 heights to metres and builds the tile mesh payload (positions,
 * analytic normals, global AOI UVs, indices with skirt ring, skirt flags).
 * All typed arrays are transferred back (zero-copy).
 *
 * No three.js code runs here: the main thread turns the payload into a
 * THREE.BufferGeometry.
 */
import { buildTileMesh, payloadTransferables } from '../terrain/meshBuilder';
import { decodeTile } from '../terrain/tileDecode';
import type {
  MeshPayload,
  TerrainWorkerBuildRequest,
  TerrainWorkerResponse,
} from '../terrain/TerrainBackend';

interface WorkerScope {
  onmessage: ((event: MessageEvent<TerrainWorkerBuildRequest>) => void) | null;
  postMessage(message: TerrainWorkerResponse, transfer?: Transferable[]): void;
}

const ctx = self as unknown as WorkerScope;

ctx.onmessage = async (event: MessageEvent<TerrainWorkerBuildRequest>): Promise<void> => {
  const request = event.data;
  if (!request || request.type !== 'build') {
    return;
  }
  try {
    const heights = await decodeTile(request.buffer, {
      elevationScale: request.elevationScale,
      elevationOffset: request.elevationOffset,
      encoding: request.encoding,
      vertices: request.vertices,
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
    ctx.postMessage({ type: 'done', jobId: request.jobId, payload }, payloadTransferables(payload));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.postMessage({ type: 'error', jobId: request.jobId, message });
  }
};
