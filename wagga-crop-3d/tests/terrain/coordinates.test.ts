import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AOI,
  ORIGIN_E,
  ORIGIN_N,
  aoiLocalBounds,
  aoiUv,
  eastNorthToLocal,
  localToEastNorth,
  uvToEastNorth,
} from '../../src/terrain/coordinates';

describe('coordinate conversion (docs/data-formats.md)', () => {
  it('round trips easting/northing <-> localX/Z across the AOI', () => {
    for (let e = DEFAULT_AOI.west; e <= DEFAULT_AOI.east; e += 1000) {
      for (let n = DEFAULT_AOI.south; n <= DEFAULT_AOI.north; n += 1000) {
        const { x, z } = eastNorthToLocal(e, n);
        const back = localToEastNorth(x, z);
        expect(back.easting).toBeCloseTo(e, 6);
        expect(back.northing).toBeCloseTo(n, 6);
      }
    }
  });

  it('uses the documented origin (541500, 6121500)', () => {
    expect(ORIGIN_E).toBe(541500);
    expect(ORIGIN_N).toBe(6121500);
    const origin = eastNorthToLocal(ORIGIN_E, ORIGIN_N);
    expect(origin.x).toBeCloseTo(0, 9);
    expect(origin.z).toBeCloseTo(0, 9);
  });

  it('maps north to -Z (camera south of AOI looks north)', () => {
    const northEdge = eastNorthToLocal(541500, DEFAULT_AOI.north);
    const southEdge = eastNorthToLocal(541500, DEFAULT_AOI.south);
    expect(northEdge.z).toBe(-12500); // north = -Z
    expect(southEdge.z).toBe(12500); // south = +Z
    expect(northEdge.z).toBeLessThan(southEdge.z);
  });

  it('maps east to +X', () => {
    const westEdge = eastNorthToLocal(DEFAULT_AOI.west, 6121500);
    const eastEdge = eastNorthToLocal(DEFAULT_AOI.east, 6121500);
    expect(westEdge.x).toBe(-12500);
    expect(eastEdge.x).toBe(12500);
  });

  it('exposes the local AOI bounds', () => {
    expect(aoiLocalBounds()).toEqual({ minX: -12500, maxX: 12500, minZ: -12500, maxZ: 12500 });
  });

  it('computes global AOI UVs per the documented formula', () => {
    // SW corner -> (0, 0); NE corner -> (1, 1); centre -> (0.5, 0.5).
    expect(aoiUv(DEFAULT_AOI.west, DEFAULT_AOI.south)).toEqual({ u: 0, v: 0 });
    expect(aoiUv(DEFAULT_AOI.east, DEFAULT_AOI.north)).toEqual({ u: 1, v: 1 });
    expect(aoiUv(541500, 6121500)).toEqual({ u: 0.5, v: 0.5 });
  });

  it('inverts UVs back to easting/northing', () => {
    const uv = aoiUv(533250, 6128750);
    const back = uvToEastNorth(uv.u, uv.v);
    expect(back.easting).toBeCloseTo(533250, 6);
    expect(back.northing).toBeCloseTo(6128750, 6);
  });
});
