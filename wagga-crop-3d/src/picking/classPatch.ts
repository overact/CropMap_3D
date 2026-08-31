/**
 * ClassPatch: bounded flood fill over the 10 m thematic raster for the hover
 * cell fallback (task 9). A single 10 m highlight box is meaningless at
 * overview zoom, so instead the cursor's cell grows a connected region of
 * SAME-display-class cells (4-connectivity) capped at ~500 cells / 2 km
 * radius, and the region's exposed cell edges become the terrain-hugging
 * highlight outline.
 *
 * Performance: plain iterative stack over a Set of visited indices — bounded
 * by maxCells, so every hover costs at most a few hundred Set operations
 * (sub-millisecond). The data layer additionally caches per (col,row,class).
 *
 * Resolution note: the mask IS 10 m/pixel raster data (ESA sensor resolution)
 * — pixel-level stairsteps along patch edges are the data's native
 * resolution, not a rendering bug. The outline deliberately follows the
 * raster cell edges 1:1.
 */

import type { ThematicImageData } from '../types';
import { AOI, AOI_SIZE_M, PIXEL_SIZE_M } from '../layers/aoi';

/** Default growth caps: ~500 cells or a 2 km radius (200 cells at 10 m). */
export const PATCH_MAX_CELLS = 500;
export const PATCH_MAX_RADIUS_CELLS = 200; // 200 × 10 m = 2 km

export interface PatchLimits {
  maxCells?: number;
  maxRadiusCells?: number;
}

export interface ClassPatchResult {
  /** Number of cells in the (possibly truncated) patch. */
  cellCount: number;
  /** True when a cap stopped the fill before the region was exhausted. */
  truncated: boolean;
  /**
   * Exposed cell edges in map metres: [e0, n0, e1, n1] per edge, wound along
   * the cell boundary. Together they trace the patch outline 1:1 with the
   * 10 m raster steps.
   */
  edges: Array<[number, number, number, number]>;
}

/**
 * Grows a 4-connected same-display-class region from (startCol, startRow) and
 * returns its exposed boundary edges. Returns null when the start cell is
 * outside the raster or is NoData (0) — the caller then falls back.
 */
export function floodFillClassPatch(
  image: ThematicImageData,
  startCol: number,
  startRow: number,
  limits: PatchLimits = {},
): ClassPatchResult | null {
  const maxCells = limits.maxCells ?? PATCH_MAX_CELLS;
  const maxRadius = limits.maxRadiusCells ?? PATCH_MAX_RADIUS_CELLS;
  const { width, height, data } = image;
  if (startCol < 0 || startRow < 0 || startCol >= width || startRow >= height) {
    return null;
  }
  const startIndex = startRow * width + startCol;
  const startClass = data[startIndex * 4] ?? 0;
  if (startClass === 0) {
    return null; // NoData — nothing to grow
  }

  const maxRadiusSq = maxRadius * maxRadius;
  const patch = new Set<number>([startIndex]);
  const stack: number[] = [startIndex];
  let truncated = false;

  while (stack.length > 0) {
    if (patch.size >= maxCells) {
      truncated = true;
      break;
    }
    const index = stack.pop() as number;
    const col = index % width;
    const row = (index - col) / width;
    // 4-neighbourhood, same class only, inside the radius circle.
    const neighbours: Array<[number, number]> = [
      [col - 1, row],
      [col + 1, row],
      [col, row - 1],
      [col, row + 1],
    ];
    for (const [nc, nr] of neighbours) {
      if (nc < 0 || nr < 0 || nc >= width || nr >= height) continue;
      const nIndex = nr * width + nc;
      if (patch.has(nIndex)) continue;
      if ((data[nIndex * 4] ?? 0) !== startClass) continue;
      const dc = nc - startCol;
      const dr = nr - startRow;
      if (dc * dc + dr * dr > maxRadiusSq) continue;
      patch.add(nIndex);
      if (patch.size >= maxCells) {
        truncated = true;
        break;
      }
      stack.push(nIndex);
    }
    if (truncated) break;
  }

  // Exposed edges: a cell edge is on the outline when the neighbour across it
  // is not part of the patch (out of raster, different class, or unfilled).
  const edges: Array<[number, number, number, number]> = [];
  const cellWest = AOI.west;
  const cellNorth = AOI.north;
  for (const index of patch) {
    const col = index % width;
    const row = (index - col) / width;
    // Cell corners in map metres (NW corner origin, 10 m cells).
    const west = cellWest + col * PIXEL_SIZE_M;
    const east = cellWest + (col + 1) * PIXEL_SIZE_M;
    const north = cellNorth - row * PIXEL_SIZE_M;
    const south = cellNorth - (row + 1) * PIXEL_SIZE_M;
    const exposed = (nc: number, nr: number): boolean => {
      if (nc < 0 || nr < 0 || nc >= width || nr >= height) return true;
      return !patch.has(nr * width + nc);
    };
    if (exposed(col, row - 1)) edges.push([west, north, east, north]); // top
    if (exposed(col + 1, row)) edges.push([east, north, east, south]); // right
    if (exposed(col, row + 1)) edges.push([west, south, east, south]); // bottom
    if (exposed(col - 1, row)) edges.push([west, north, west, south]); // left
  }

  return { cellCount: patch.size, truncated, edges };
}

/**
 * Convenience: converts AOI map metres to raster cell coordinates using the
 * same proportional mapping as DataInspector (identity at the native
 * 2500 px). Returns null outside the raster.
 */
export function mapToCell(
  image: ThematicImageData,
  easting: number,
  northing: number,
): { col: number; row: number } | null {
  const col = Math.floor(((easting - AOI.west) / AOI_SIZE_M) * image.width);
  const row = Math.floor(((AOI.north - northing) / AOI_SIZE_M) * image.height);
  if (col < 0 || row < 0 || col >= image.width || row >= image.height) {
    return null;
  }
  return { col, row };
}
