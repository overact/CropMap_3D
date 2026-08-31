/**
 * Pure (DOM-free) decode helpers for the packed thematic RGBA8 raster and the
 * 256-entry class colour LUT. No three.js / DOM imports so this module is
 * unit-testable on Node and reusable from workers.
 *
 * Thematic contract (docs/data-formats.md):
 *   R = display crop class id
 *   G = WorldCereal confidence 0-100 (0 where no crop info)
 *   B = WorldCover 2021 class id
 *   A = flags (bit0 = raw temporary-crop detection)
 */

import type { ThematicImageData, ThematicPixel } from '../types';
import { CLASS_TABLE, FINE_CLASS_ID_START, getClassColor } from './aoi';

/** Crop classes present in this build (binary cropland view). */
export const CROP_CLASS_IDS: readonly number[] = [10, 20, 21, 22, 23];

/** Reserved-but-possible crop id (spring cereals) kept out of the mask. */
export const RESERVED_CROP_CLASS_ID = 24;

/** True when a display class id counts as cropland for the binary view. */
export function isCropClass(id: number): boolean {
  return CROP_CLASS_IDS.includes(id);
}

/** Decode one RGBA8 texel at byte index `i`. */
export function decodeThematicRgba(data: Uint8ClampedArray | Uint8Array, i: number): ThematicPixel {
  return {
    displayClass: data[i] ?? 0,
    confidence: data[i + 1] ?? 0,
    worldCoverClass: data[i + 2] ?? 0,
    flags: data[i + 3] ?? 0,
  };
}

/** Thematic A flags bit0: raw temporary-crop detection. */
export function hasTemporaryCropFlag(flags: number): boolean {
  return (flags & 0b1) !== 0;
}

/**
 * Decode the pixel at (col, row) of a decoded thematic image. Returns null
 * when the coordinate falls outside the raster.
 */
export function decodeThematicPixel(
  image: ThematicImageData,
  col: number,
  row: number,
): ThematicPixel | null {
  if (col < 0 || row < 0 || col >= image.width || row >= image.height) {
    return null;
  }
  return decodeThematicRgba(image.data, (row * image.width + col) * 4);
}

/* ------------------------------------------------------------------------ */
/* Class colour LUT                                                          */
/* ------------------------------------------------------------------------ */

export const LUT_SIZE = 256;

/** Nearest display class id <= 29 that shares this reserved fine id's slot. */
function reservedFineBaseColor(id: number): number {
  return getClassColor(id);
}

/**
 * Flat RGBA8 LUT (256 * 4 bytes). Index = display class id.
 * - id 0 (NoData): fully transparent so the overlay skips it,
 * - ids 1..24: table colours, opaque,
 * - ids 30..39 (reserved fine classes): opaque neutral grey,
 * - everything else: transparent.
 */
export function buildClassLutRgba(): Uint8Array {
  const lut = new Uint8Array(LUT_SIZE * 4);
  for (const info of CLASS_TABLE) {
    lut[info.id * 4 + 0] = (info.color >> 16) & 0xff;
    lut[info.id * 4 + 1] = (info.color >> 8) & 0xff;
    lut[info.id * 4 + 2] = info.color & 0xff;
    lut[info.id * 4 + 3] = info.id === 0 ? 0 : 255;
  }
  for (let id = FINE_CLASS_ID_START; id < FINE_CLASS_ID_START + 10; id += 1) {
    const c = reservedFineBaseColor(id);
    lut[id * 4 + 0] = (c >> 16) & 0xff;
    lut[id * 4 + 1] = (c >> 8) & 0xff;
    lut[id * 4 + 2] = c & 0xff;
    lut[id * 4 + 3] = 255;
  }
  return lut;
}

/** CSS colour for a display id (used by the legend / fallback compositor). */
export function classIdToCssColor(id: number): string {
  const c = getClassColor(id);
  return `#${c.toString(16).padStart(6, '0')}`;
}
