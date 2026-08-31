/**
 * ClassPatch (task 9): bounded same-class flood fill for the hover cell
 * fallback — patch growth caps, exposed-edge outline, NoData rejection.
 */

import { describe, expect, it } from 'vitest';
import {
  floodFillClassPatch,
  mapToCell,
  PATCH_MAX_CELLS,
  PATCH_MAX_RADIUS_CELLS,
} from '../../src/picking/classPatch';
import { AOI } from '../../src/layers/aoi';
import type { ThematicImageData } from '../../src/types';

/** Builds a width×height RGBA raster with a class-id per cell (0 = NoData). */
function makeRaster(
  classes: number[][],
): ThematicImageData {
  const height = classes.length;
  const width = classes[0]?.length ?? 0;
  const data = new Uint8ClampedArray(width * height * 4);
  classes.forEach((row, r) => {
    row.forEach((cls, c) => {
      const i = (r * width + c) * 4;
      data[i] = cls; // R = display class
      data[i + 1] = cls > 0 ? 80 : 0; // G = confidence
      data[i + 3] = cls > 0 ? 1 : 0; // A = flags
    });
  });
  return { data, width, height };
}

describe('mapToCell', () => {
  it('maps map metres to raster cells (identity at native 2500 px)', () => {
    const image = makeRaster([new Array(10).fill(1)]);
    expect(image.width).toBe(10);
    // For a 10×10 raster each cell covers 2.5 km — just check the bounds and
    // proportionality with a small synthetic AOI-independent case:
    const cell = mapToCell(
      { data: new Uint8ClampedArray(2500 * 2500 * 4), width: 2500, height: 2500 },
      AOI.west + 35,
      AOI.north - 25,
    );
    expect(cell).toEqual({ col: 3, row: 2 });
    expect(mapToCell(image, AOI.west - 1, AOI.north)).toBeNull();
  });
});

describe('floodFillClassPatch', () => {
  it('grows a 4-connected same-class region and emits its closed outline', () => {
    // 6×6 raster, 2×2 blob of class 20 at (3,3)..(4,4); neighbours differ.
    const classes = Array.from({ length: 6 }, () => new Array(6).fill(5));
    classes[3][3] = 20;
    classes[3][4] = 20;
    classes[4][3] = 20;
    classes[4][4] = 20;
    classes[2][4] = 21; // adjacent different class — must NOT merge
    const image = makeRaster(classes);
    const patch = floodFillClassPatch(image, 3, 3);
    expect(patch).not.toBeNull();
    expect(patch?.cellCount).toBe(4);
    expect(patch?.truncated).toBe(false);
    // A 2×2 square has a perimeter of 8 cell edges.
    expect(patch?.edges).toHaveLength(8);
    // The blob's west edge sits at AOI.west + 3 cells × 10 m.
    const westEdges = patch?.edges.filter(([, , e1]) => e1 === AOI.west + 30);
    expect(westEdges?.length).toBe(2);
  });

  it('rejects NoData and out-of-raster starts', () => {
    const classes = Array.from({ length: 4 }, () => new Array(4).fill(0));
    classes[1][1] = 20;
    const image = makeRaster(classes);
    expect(floodFillClassPatch(image, 0, 0)).toBeNull(); // NoData
    expect(floodFillClassPatch(image, -1, 1)).toBeNull(); // outside
    expect(floodFillClassPatch(image, 1, 9)).toBeNull(); // outside
  });

  it('honours the cell-count cap and reports truncation', () => {
    // 10×10 block of class 10 (100 cells) vs default cap 500 — use a small cap.
    const classes = Array.from({ length: 10 }, () => new Array(10).fill(10));
    const image = makeRaster(classes);
    const patch = floodFillClassPatch(image, 4, 4, { maxCells: 10 });
    expect(patch?.cellCount).toBe(10);
    expect(patch?.truncated).toBe(true);
    expect(patch?.edges.length).toBeGreaterThan(0);
  });

  it('honours the radius cap (2 km default = 200 cells)', () => {
    const classes = Array.from({ length: 40 }, () => new Array(40).fill(10));
    const image = makeRaster(classes);
    const patch = floodFillClassPatch(image, 20, 20, { maxRadiusCells: 3 });
    // Everything within a 3-cell Euclidean radius of the start.
    expect(patch?.cellCount).toBeLessThanOrEqual(29); // π·3² ≈ 28.3
    expect(patch?.truncated).toBe(false);
    void PATCH_MAX_CELLS;
    void PATCH_MAX_RADIUS_CELLS;
  });

  it('a single isolated cell yields exactly its 4 boundary edges', () => {
    const classes = Array.from({ length: 5 }, () => new Array(5).fill(5));
    classes[2][2] = 23;
    const image = makeRaster(classes);
    const patch = floodFillClassPatch(image, 2, 2);
    expect(patch?.cellCount).toBe(1);
    expect(patch?.edges).toHaveLength(4);
    const [e0, n0, e1, n1] = patch?.edges[0] ?? [];
    // First emitted edge is the cell's top side (west→east at its north).
    expect(e0).toBe(AOI.west + 20);
    expect(e1).toBe(AOI.west + 30);
    expect(n0).toBe(AOI.north - 20);
    expect(n1).toBe(AOI.north - 20);
  });
});
