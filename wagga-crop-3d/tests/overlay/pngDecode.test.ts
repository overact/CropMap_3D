/**
 * Lossless PNG decode (canvas-premultiplication fix): RGBA pixels with
 * alpha = 0 must keep their RGB bytes — the thematic rasters store the raw
 * temporary-crop FLAG in the alpha byte, so A = 0 is a valid value covering
 * most of the AOI. Fixtures are hand-built PNGs exercising all five scanline
 * filters plus an RGB (no alpha) payload.
 */

import { describe, expect, it } from 'vitest';
import { decodePngBytes, isPng } from '../../src/layers/pngDecode';

const PNG1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAANklEQVR4nGP4z8DwHwwZ/v9PjvBlYGRkYmZgZgbj/8w8ooxMP3/+/P/n96//lRXljPsCRP4DALoCE6au5D1vAAAAAElFTkSuQmCC';
const PNG2 =
  'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAHklEQVR4nGPmEpFjUNbQ/W9kbtPIwsrK+h+IGUE0AD32BQ3El3msAAAAAElFTkSuQmCC';
const PNG3 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNgZGL+9fsPAAYDAvhOlq22AAAAAElFTkSuQmCC';

function bytes(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

describe('isPng', () => {
  it('detects the signature', () => {
    expect(isPng(bytes(PNG1))).toBe(true);
    expect(isPng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBe(false);
    expect(isPng(new Uint8Array())).toBe(false);
  });
});

describe('decodePngBytes', () => {
  it('decodes RGBA with filters 0/1/2 byte-exactly (A=0 keeps RGB)', async () => {
    const png = await decodePngBytes(bytes(PNG1));
    expect(png.width).toBe(4);
    expect(png.height).toBe(3);
    expect(Array.from(png.data)).toEqual([
      // row 0 (filter 0 None)
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 99, 88, 77, 0,
      // row 1 (filter 1 Sub)
      1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 255, 10, 20, 30, 0,
      // row 2 (filter 2 Up)
      250, 251, 252, 255, 0, 0, 0, 255, 128, 128, 128, 0, 200, 100, 50, 255,
    ]);
  });

  it('decodes RGBA with filters 3 (Average) and 4 (Paeth) byte-exactly', async () => {
    const png = await decodePngBytes(bytes(PNG2));
    expect(png.width).toBe(3);
    expect(png.height).toBe(2);
    expect(Array.from(png.data)).toEqual([
      10, 20, 30, 0, 40, 50, 60, 255, 70, 80, 90, 0,
      15, 25, 35, 255, 45, 55, 65, 0, 75, 85, 95, 255,
    ]);
  });

  it('expands RGB (colour type 2) to opaque RGBA', async () => {
    const png = await decodePngBytes(bytes(PNG3));
    expect(png.width).toBe(2);
    expect(png.height).toBe(1);
    expect(Array.from(png.data)).toEqual([1, 2, 3, 255, 250, 251, 252, 255]);
  });

  it('rejects non-PNG bytes loudly', async () => {
    await expect(decodePngBytes(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).rejects.toThrow(
      /not a PNG/,
    );
  });
});
