import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { uint16LeToHeights, decodeTile } from '../../src/terrain/tileDecode';
import {
  encodeTile,
  FIXTURE_ELEVATION_OFFSET,
  FIXTURE_ELEVATION_SCALE,
} from './fixtures';

describe('tile decode (zlib + uint16 LE -> metres)', () => {
  it('decodes a synthetic zlib tile produced with node:zlib', async () => {
    // Raw uint16 pattern: quantised heights 0..65535.
    const u16 = new Uint16Array([0, 1, 255, 256, 12345, 65535, 32768, 7]);
    const compressed = deflateSync(u16);
    const heights = await decodeTile(compressed, { elevationScale: 0.5, elevationOffset: 100 });
    expect(heights).toBeInstanceOf(Float32Array);
    expect(heights.length).toBe(u16.length);
    expect(heights[0]).toBeCloseTo(100, 6);
    expect(heights[1]).toBeCloseTo(100.5, 6);
    expect(heights[4]).toBeCloseTo(12345 * 0.5 + 100, 4);
    expect(heights[5]).toBeCloseTo(65535 * 0.5 + 100, 4);
    expect(heights[7]).toBeCloseTo(103.5, 6);
  });

  it('honours little-endian byte order', async () => {
    // 258 = 0x0102 -> LE bytes [0x02, 0x01]; a big-endian read would give 513.
    const compressed = deflateSync(new Uint16Array([258]));
    const heights = await decodeTile(compressed, { elevationScale: 1, elevationOffset: 0 });
    expect(heights[0]).toBe(258);
  });

  it('round trips the quantisation end to end', async () => {
    // Fixture heights stay inside the fixed quantisation window [130, 270].
    const heights = new Float32Array(126 * 126);
    for (let i = 0; i < heights.length; i += 1) {
      heights[i] = 200 + 70 * Math.sin(i / 500);
    }
    const compressed = encodeTile(heights);
    const decoded = await decodeTile(compressed, {
      elevationScale: FIXTURE_ELEVATION_SCALE,
      elevationOffset: FIXTURE_ELEVATION_OFFSET,
    });
    expect(decoded.length).toBe(heights.length);
    let maxError = 0;
    for (let i = 0; i < heights.length; i += 1) {
      maxError = Math.max(maxError, Math.abs((decoded[i] ?? 0) - (heights[i] ?? 0)));
    }
    // Quantisation error is bounded by scale/2 (fixture heights stay inside
    // the fixed quantisation window by construction).
    expect(maxError).toBeLessThanOrEqual(FIXTURE_ELEVATION_SCALE / 2 + 1e-9);
  });

  it('uint16LeToHeights ignores trailing odd bytes', () => {
    const bytes = new Uint8Array([1, 0, 2, 0, 0xff]); // 2 full u16 + 1 stray
    const heights = uint16LeToHeights(bytes, 1, 0);
    expect(heights.length).toBe(2);
    expect(heights[0]).toBe(1);
    expect(heights[1]).toBe(2);
  });

  it('rejects on corrupt (non-zlib) payloads', async () => {
    const garbage = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await expect(
      decodeTile(garbage, { elevationScale: 1, elevationOffset: 0 }),
    ).rejects.toThrow();
  });

  it('decodes delta-shuffle tiles (producer v2 encoding)', async () => {
    // 2x2 quantised grid [10,20; 30,40] -> row deltas [10,20,20,20]
    // -> low bytes then high bytes.
    const lows = new Uint8Array([10, 20, 20, 20]);
    const highs = new Uint8Array([0, 0, 0, 0]);
    const packed = new Uint8Array([...lows, ...highs]);
    const compressed = deflateSync(packed);
    const heights = await decodeTile(compressed, {
      elevationScale: 0.5,
      elevationOffset: 100,
      encoding: 'delta-shuffle',
      vertices: 2,
    });
    expect(Array.from(heights)).toEqual([105, 110, 115, 120]);
  });
});
