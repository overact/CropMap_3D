/**
 * Pure tile-mesh construction from decoded height grids.
 *
 * Runs inside the terrain worker (no three.js dependency — the main thread
 * turns the payload into a THREE.BufferGeometry) and directly in unit tests.
 *
 * Layout (docs/data-formats.md):
 *   vertex (i, j) is the grid point at easting = tileWest + j*step,
 *   northing = tileNorth - i*step, row 0 = northernmost, col 0 = westernmost.
 *   In tile-local scene space: x = j*step, z = i*step (north = -Z globally,
 *   the tile corner (west, north) maps to (cornerX, cornerZ)).
 *
 * Skirts: every tile gets a downward-extruded border ring so cracks between
 * tiles at different LODs are never visible (neighbour LOD difference is NOT
 * enforced). Skirt depth = 2% of tile size, min 3 m. Each of the four edges
 * duplicates all N border vertices below the surface (4N skirt vertices) and
 * is wound to face outward from the tile.
 */
import type { MeshPayload, TerrainAoiMessage } from './TerrainBackend';

/** Skirt depth rule: 2% of the tile size, never shallower than 3 m. */
export function skirtDepthFor(tileSizeM: number): number {
  return Math.max(tileSizeM * 0.02, 3);
}

/** Number of skirt vertices per tile: all N vertices duplicated on each of the 4 edges. */
export function skirtVertexCount(vertices: number): number {
  return 4 * vertices;
}

/** Total index count: surface quads + skirt quads, 6 indices per quad. */
export function tileIndexCount(vertices: number): number {
  const surfaceQuads = (vertices - 1) * (vertices - 1);
  const skirtQuads = 4 * (vertices - 1);
  return 6 * (surfaceQuads + skirtQuads);
}

/**
 * Reusable index buffer per (vertices) size. Surface vertex count and skirt
 * vertex count are fixed per level, so the merged index array is IDENTICAL
 * for every tile of a level — build it once and copy per tile.
 * (The copy is required because each BufferGeometry must own its buffer.)
 */
const indexTemplates = new Map<number, Uint16Array>();
const INDEX_TEMPLATE_CACHE_MAX = 16;

export function getMergedIndexTemplate(vertices: number): Uint16Array {
  const cached = indexTemplates.get(vertices);
  if (cached) {
    return cached;
  }
  const n = vertices;
  const vertexCount = n * n + skirtVertexCount(n);
  if (vertexCount > 0xffff) {
    throw new RangeError(`tile vertex count ${vertexCount} exceeds Uint16 index capacity`);
  }
  const indices = new Uint16Array(tileIndexCount(n));
  let w = 0;

  // Surface: quad (i, j) -> triangles (a, c, b) and (b, c, d), CCW seen from +Y.
  for (let i = 0; i < n - 1; i += 1) {
    for (let j = 0; j < n - 1; j += 1) {
      const a = i * n + j;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      indices[w] = a; w += 1;
      indices[w] = c; w += 1;
      indices[w] = b; w += 1;
      indices[w] = b; w += 1;
      indices[w] = c; w += 1;
      indices[w] = d; w += 1;
    }
  }

  // Skirt strips. Surface vertices first, then skirt vertices in edge order:
  // north (i=0), south (i=n-1), west (j=0), east (j=n-1), each j or i = 0..n-1.
  const skirtBase = n * n;
  const edgeOffset = (edge: number, k: number): number => skirtBase + edge * n + k;
  // Winding per edge so skirts face outward (derived from edge orientation):
  // north (-Z) false, south (+Z) true, west (-X) true, east (+X) false.
  const edges: Array<{ source: (k: number) => number; flip: boolean }> = [
    { source: (k) => 0 * n + k, flip: false }, // north, outward -Z
    { source: (k) => (n - 1) * n + k, flip: true }, // south, outward +Z
    { source: (k) => k * n + 0, flip: true }, // west, outward -X
    { source: (k) => k * n + (n - 1), flip: false }, // east, outward +X
  ];
  for (let edge = 0; edge < 4; edge += 1) {
    const def = edges[edge];
    if (!def) continue;
    for (let k = 0; k < n - 1; k += 1) {
      const a = def.source(k);
      const b = def.source(k + 1);
      const ap = edgeOffset(edge, k);
      const bp = edgeOffset(edge, k + 1);
      if (!def.flip) {
        indices[w] = a; w += 1;
        indices[w] = b; w += 1;
        indices[w] = ap; w += 1;
        indices[w] = b; w += 1;
        indices[w] = bp; w += 1;
        indices[w] = ap; w += 1;
      } else {
        indices[w] = a; w += 1;
        indices[w] = ap; w += 1;
        indices[w] = b; w += 1;
        indices[w] = ap; w += 1;
        indices[w] = bp; w += 1;
        indices[w] = b; w += 1;
      }
    }
  }

  if (indexTemplates.size < INDEX_TEMPLATE_CACHE_MAX) {
    indexTemplates.set(vertices, indices);
  }
  return indices;
}

/** GPU buffers the payload owns (for the worker's transfer list). */
export function payloadTransferables(payload: MeshPayload): ArrayBuffer[] {
  return [
    payload.positions.buffer as ArrayBuffer,
    payload.normals.buffer as ArrayBuffer,
    payload.uvs.buffer as ArrayBuffer,
    payload.indices.buffer as ArrayBuffer,
    payload.skirtFlags.buffer as ArrayBuffer,
    payload.skirtSources.buffer as ArrayBuffer,
    payload.heights.buffer as ArrayBuffer,
  ];
}

export interface BuildTileMeshInput {
  /** Decoded heights in metres, row-major vertices x vertices. */
  heights: Float32Array;
  vertices: number;
  tileSizeM: number;
  /** EPSG:7855 west edge of the tile. */
  west: number;
  /** EPSG:7855 north edge of the tile. */
  north: number;
  originE: number;
  originN: number;
  baseElevation: number;
  aoi: TerrainAoiMessage;
}

/**
 * Builds the full mesh payload for one tile. Pure: allocates fresh arrays
 * (safe to transfer to the main thread) and never mutates the input.
 */
export function buildTileMesh(input: BuildTileMeshInput): MeshPayload {
  const { heights, vertices, tileSizeM, west, north, originE, originN, baseElevation, aoi } = input;
  const n = vertices;
  if (heights.length !== n * n) {
    throw new Error(
      `heights length ${heights.length} does not match ${n}x${n} = ${n * n} vertices`,
    );
  }
  const step = tileSizeM / (n - 1);
  const skirtDepth = skirtDepthFor(tileSizeM);
  const aoiW = aoi.east - aoi.west;
  const aoiH = aoi.north - aoi.south;

  const surfaceCount = n * n;
  const skirtCount = skirtVertexCount(n);
  const vertexCount = surfaceCount + skirtCount;

  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const skirtFlags = new Uint8Array(vertexCount);
  const skirtSources = new Uint32Array(skirtCount);

  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      const idx = i * n + j;
      const h = heights[idx] ?? 0;
      const x = j * step;
      const z = i * step;

      positions[idx * 3] = x;
      // decoded tile heights are ALREADY local (producer stores elev - base);
      // do not subtract baseElevation again (see docs/data-formats.md)
      positions[idx * 3 + 1] = h;
      positions[idx * 3 + 2] = z;

      // Global AOI UVs so the 2500x2500 texture is seamless across tiles.
      const easting = west + j * step;
      const northing = north - i * step;
      uvs[idx * 2] = (easting - aoi.west) / aoiW;
      uvs[idx * 2 + 1] = 1 - (aoi.north - northing) / aoiH;

      // Analytic heightfield normal: normal ∝ (-dh/dx, 1, -dh/dz) with
      // central differences in the interior and one-sided at the borders.
      const jL = j > 0 ? j - 1 : j;
      const jR = j < n - 1 ? j + 1 : j;
      const iT = i > 0 ? i - 1 : i;
      const iB = i < n - 1 ? i + 1 : i;
      const dx = Math.max(1, jR - jL) * step;
      const dz = Math.max(1, iB - iT) * step;
      const dhdx = ((heights[i * n + jR] ?? h) - (heights[i * n + jL] ?? h)) / dx;
      const dhdz = ((heights[iB * n + j] ?? h) - (heights[iT * n + j] ?? h)) / dz;
      const nx = -dhdx;
      const ny = 1;
      const nz = -dhdz;
      const len = Math.hypot(nx, ny, nz);
      normals[idx * 3] = nx / len;
      normals[idx * 3 + 1] = ny / len;
      normals[idx * 3 + 2] = nz / len;
    }
  }

  // Skirt duplicates: same XZ/UV/normal as the border source, pushed down.
  let s = 0;
  for (let edge = 0; edge < 4; edge += 1) {
    for (let k = 0; k < n; k += 1) {
      let src: number;
      if (edge === 0) src = 0 * n + k; // north (i = 0)
      else if (edge === 1) src = (n - 1) * n + k; // south (i = n-1)
      else if (edge === 2) src = k * n + 0; // west (j = 0)
      else src = k * n + (n - 1); // east (j = n-1)
      const dst = surfaceCount + s;
      skirtSources[s] = src;
      positions[dst * 3] = positions[src * 3] ?? 0;
      positions[dst * 3 + 1] = (positions[src * 3 + 1] ?? 0) - skirtDepth;
      positions[dst * 3 + 2] = positions[src * 3 + 2] ?? 0;
      uvs[dst * 2] = uvs[src * 2] ?? 0;
      uvs[dst * 2 + 1] = uvs[src * 2 + 1] ?? 0;
      normals[dst * 3] = normals[src * 3] ?? 0;
      normals[dst * 3 + 1] = normals[src * 3 + 1] ?? 0;
      normals[dst * 3 + 2] = normals[src * 3 + 2] ?? 0;
      skirtFlags[dst] = 1;
      s += 1;
    }
  }

  const indices = getMergedIndexTemplate(n).slice();

  return {
    positions,
    normals,
    uvs,
    indices,
    skirtFlags,
    skirtSources,
    skirtDepth,
    heights,
    cornerX: west - originE,
    cornerZ: -(north - originN),
    step,
    vertices: n,
  };
}

/**
 * Bilinear height sample on a tile's local grid. `fx`/`fz` are metres from
 * the tile's NW corner (0 .. (vertices-1)*step); clamped to the grid.
 */
export function sampleHeightGrid(
  heights: Float32Array,
  vertices: number,
  step: number,
  fx: number,
  fz: number,
): number {
  const n = vertices;
  const maxPos = (n - 1) * step;
  const gx = Math.min(Math.max(fx, 0), maxPos) / step;
  const gz = Math.min(Math.max(fz, 0), maxPos) / step;
  const j0 = Math.min(Math.floor(gx), n - 2);
  const i0 = Math.min(Math.floor(gz), n - 2);
  const tj = Math.min(Math.max(gx - j0, 0), 1);
  const ti = Math.min(Math.max(gz - i0, 0), 1);
  const h00 = heights[i0 * n + j0] ?? 0;
  const h10 = heights[i0 * n + j0 + 1] ?? 0;
  const h01 = heights[(i0 + 1) * n + j0] ?? 0;
  const h11 = heights[(i0 + 1) * n + j0 + 1] ?? 0;
  const top = h00 + (h10 - h00) * tj;
  const bottom = h01 + (h11 - h01) * tj;
  return top + (bottom - top) * ti;
}
