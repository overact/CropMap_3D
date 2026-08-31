/**
 * Thematic RGBA decode + class LUT completeness tests (synthetic 4x4 raster).
 */

import { describe, expect, it } from 'vitest';
import {
  buildClassLutRgba,
  CROP_CLASS_IDS,
  decodeThematicPixel,
  decodeThematicRgba,
  hasTemporaryCropFlag,
  isCropClass,
  LUT_SIZE,
} from '../../src/layers/thematicDecode';
import type { ThematicImageData } from '../../src/types';

/** Synthetic 4x4 "PNG-like" RGBA buffer: pixel (col,row) encodes row*10+col. */
function syntheticThematic(): ThematicImageData {
  const width = 4;
  const height = 4;
  const data = new Uint8ClampedArray(width * height * 4);
  const plan: Array<[number, number, number, number]> = [
    // displayClass, confidence, worldCover, flags  (one entry per pixel, row-major)
    [0, 0, 0, 0],
    [3, 0, 10, 0],
    [20, 87, 40, 1],
    [23, 42, 40, 1],
    [10, 55, 40, 0],
    [21, 91, 40, 1],
    [22, 60, 40, 1],
    [5, 0, 30, 0],
    [1, 0, 80, 0],
    [2, 0, 50, 0],
    [7, 0, 90, 0],
    [6, 0, 60, 0],
    [4, 0, 20, 0],
    [255, 0, 255, 255],
    [24, 70, 40, 1],
    [30, 0, 10, 0],
  ];
  plan.forEach(([r, g, b, a], i) => {
    data[i * 4 + 0] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  });
  return { data, width, height };
}

describe('decodeThematicRgba', () => {
  it('decodes R/G/B/A into display class, confidence, worldcover and flags', () => {
    const data = new Uint8ClampedArray([20, 87, 40, 1, 0, 0, 0, 0]);
    const px = decodeThematicRgba(data, 0);
    expect(px.displayClass).toBe(20);
    expect(px.confidence).toBe(87);
    expect(px.worldCoverClass).toBe(40);
    expect(px.flags).toBe(1);
    expect(decodeThematicRgba(data, 4)).toEqual({
      displayClass: 0,
      confidence: 0,
      worldCoverClass: 0,
      flags: 0,
    });
  });

  it('clamps out-of-range reads to 0 (defensive)', () => {
    const px = decodeThematicRgba(new Uint8ClampedArray([5, 6, 7, 8]), 100);
    expect(px).toEqual({ displayClass: 0, confidence: 0, worldCoverClass: 0, flags: 0 });
  });
});

describe('decodeThematicPixel on a synthetic 4x4 raster', () => {
  it('reads the expected texel at each (col, row)', () => {
    const image = syntheticThematic();
    // Row-major layout: pixel (col, row) lives at (row * width + col) * 4.
    expect(decodeThematicPixel(image, 0, 0)?.displayClass).toBe(0);
    expect(decodeThematicPixel(image, 2, 0)?.displayClass).toBe(20);
    expect(decodeThematicPixel(image, 2, 0)?.confidence).toBe(87);
    expect(decodeThematicPixel(image, 0, 1)?.displayClass).toBe(10);
    expect(decodeThematicPixel(image, 1, 1)?.displayClass).toBe(21);
    expect(decodeThematicPixel(image, 3, 3)?.displayClass).toBe(30);
  });

  it('returns null outside the raster', () => {
    const image = syntheticThematic();
    expect(decodeThematicPixel(image, -1, 0)).toBeNull();
    expect(decodeThematicPixel(image, 4, 0)).toBeNull();
    expect(decodeThematicPixel(image, 0, 4)).toBeNull();
  });
});

describe('A-flag decoding', () => {
  it('extracts bit0 (raw temporary-crop detection)', () => {
    expect(hasTemporaryCropFlag(0b0000_0001)).toBe(true);
    expect(hasTemporaryCropFlag(0b0000_0011)).toBe(true);
    expect(hasTemporaryCropFlag(0b0000_0010)).toBe(false);
    expect(hasTemporaryCropFlag(0)).toBe(false);
  });
});

describe('class LUT completeness', () => {
  it('is 256 entries of RGBA', () => {
    const lut = buildClassLutRgba();
    expect(lut).toHaveLength(LUT_SIZE * 4);
  });

  it('gives distinct opaque colours to every live class id', () => {
    const lut = buildClassLutRgba();
    const liveIds = [1, 2, 3, 4, 5, 6, 7, 10, 20, 21, 22, 23];
    const seen = new Map<string, number>();
    for (const id of liveIds) {
      const r = lut[id * 4] as number;
      const g = lut[id * 4 + 1] as number;
      const b = lut[id * 4 + 2] as number;
      const a = lut[id * 4 + 3] as number;
      expect(a, `class ${id} must be opaque`).toBe(255);
      const key = `${r},${g},${b}`;
      expect(seen.has(key), `colour collision at id ${id}`).toBe(false);
      seen.set(key, id);
    }
    expect(seen.size).toBe(liveIds.length);
  });

  it('keeps NoData (0) fully transparent', () => {
    const lut = buildClassLutRgba();
    expect(lut[3]).toBe(0); // alpha of id 0
  });

  it('fills reserved ids 24 and 30+ (may appear in the LUT)', () => {
    const lut = buildClassLutRgba();
    for (const id of [24, 30, 31, 35, 39]) {
      expect(lut[id * 4 + 3], `reserved id ${id} should be opaque`).toBe(255);
    }
    // Reserved fine classes share a neutral grey.
    expect(lut[30 * 4]).toBe(lut[35 * 4]);
    expect(lut[30 * 4]).not.toBe(0);
  });

  it('leaves unassigned ids transparent', () => {
    const lut = buildClassLutRgba();
    for (const id of [8, 9, 11, 15, 40, 255]) {
      expect(lut[id * 4 + 3], `id ${id} should stay transparent`).toBe(0);
    }
  });
});

describe('cropland mask helper', () => {
  it('marks exactly the crop ids of this build', () => {
    for (const id of CROP_CLASS_IDS) {
      expect(isCropClass(id)).toBe(true);
    }
    expect(isCropClass(3)).toBe(false);
    expect(isCropClass(5)).toBe(false);
    expect(isCropClass(0)).toBe(false);
  });
});
