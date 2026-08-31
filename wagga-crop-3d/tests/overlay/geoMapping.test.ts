/**
 * UV / pixel / scene-coordinate mapping round trips + proj4 EPSG:7855 checks.
 */

import { describe, expect, it } from 'vitest';
import proj4 from 'proj4';
import {
  AOI,
  AOI_SIZE_M,
  GRID_SIZE_PX,
  ORIGIN_E,
  ORIGIN_N,
  PIXEL_SIZE_M,
  enToLonLat,
  enToPixel,
  enToLocal,
  enToUv,
  isInsideAoi,
  localToEn,
  lonLatToEn,
  pixelToEn,
} from '../../src/layers/aoi';

describe('easting/northing <-> pixel round trip', () => {
  it('is exact in both directions (corner convention)', () => {
    const samples = [
      [AOI.west, AOI.north],
      [AOI.west + PIXEL_SIZE_M * 37, AOI.north - PIXEL_SIZE_M * 123],
      [541500, 6121500],
      [AOI.east - 5, AOI.south + 5],
    ] as const;
    for (const [e, n] of samples) {
      const { col, row } = enToPixel(e, n);
      const back = pixelToEn(col, row);
      expect(back.easting, `easting round trip at ${e}`).toBeCloseTo(e, 6);
      expect(back.northing, `northing round trip at ${n}`).toBeCloseTo(n, 6);
    }
  });

  it('maps the NW AOI corner to pixel (0, 0)', () => {
    const { col, row } = enToPixel(AOI.west, AOI.north);
    expect(col).toBe(0);
    expect(row).toBe(0);
  });

  it('uses 10 m cells: 25000 m / 10 = 2500 pixels across', () => {
    expect(PIXEL_SIZE_M).toBe(10);
    expect(AOI_SIZE_M / PIXEL_SIZE_M).toBe(GRID_SIZE_PX);
    const { col } = enToPixel(AOI.east, AOI.north);
    expect(col).toBe(GRID_SIZE_PX);
  });
});

describe('easting/northing <-> UV round trip', () => {
  it('follows the docs formula: u = (e-529000)/25000, v = 1-(6134000-n)/25000', () => {
    // Reference points from the doc, computed by hand.
    expect(enToUv(AOI.west, AOI.north)).toEqual({ u: 0, v: 1 }); // NW: top-left in UV space
    expect(enToUv(AOI.east, AOI.south)).toEqual({ u: 1, v: 0 }); // SE
    expect(enToUv(AOI.west, AOI.south).v).toBe(0); // south edge = v 0
    const mid = enToUv(541500, 6121500);
    expect(mid.u).toBeCloseTo(0.5, 10);
    expect(mid.v).toBeCloseTo(0.5, 10);
  });

  it('matches the pixel mapping (v = 1 - row/2500)', () => {
    const e = 533_210;
    const n = 6_121_990;
    const { col, row } = enToPixel(e, n);
    const { u, v } = enToUv(e, n);
    expect(u).toBeCloseTo(col / GRID_SIZE_PX, 10);
    expect(v).toBeCloseTo(1 - row / GRID_SIZE_PX, 10);
  });
});

describe('local scene space <-> easting/northing round trip', () => {
  it('applies localX = e - 541500, localZ = -(n - 6121500) and back', () => {
    const samples = [
      [ORIGIN_E, ORIGIN_N],
      [530_000, 6_110_000],
      [553_999, 6_133_999],
    ] as const;
    for (const [e, n] of samples) {
      const local = enToLocal(e, n);
      const back = localToEn(local.x, local.z);
      expect(back.easting).toBeCloseTo(e, 6);
      expect(back.northing).toBeCloseTo(n, 6);
    }
  });

  it('sends north to -Z (north-up convention)', () => {
    const northOfOrigin = enToLocal(ORIGIN_E, ORIGIN_N + 1000);
    expect(northOfOrigin.z).toBe(-1000);
    const southOfOrigin = enToLocal(ORIGIN_E, ORIGIN_N - 1000);
    expect(southOfOrigin.z).toBe(1000);
  });
});

describe('EPSG:7855 <-> WGS84 via proj4', () => {
  it('converts the AOI centre to Wagga Wagga lon/lat', () => {
    const { lon, lat } = enToLonLat(541_500, 6_121_500);
    // AOI centre is a few km from Wagga Wagga city (~147.36E, -35.12S).
    expect(lon).toBeGreaterThan(147.0);
    expect(lon).toBeLessThan(147.8);
    expect(lat).toBeGreaterThan(-35.6);
    expect(lat).toBeLessThan(-34.8);
  });

  it('round-trips easting/northing through lon/lat to sub-millimetre accuracy', () => {
    const samples = [
      [541_500, 6_121_500],
      [529_000, 6_109_000],
      [554_000, 6_134_000],
    ] as const;
    for (const [e, n] of samples) {
      const { lon, lat } = enToLonLat(e, n);
      const back = lonLatToEn(lon, lat);
      expect(back.easting).toBeCloseTo(e, 3); // 1e-3 m
      expect(back.northing).toBeCloseTo(n, 3);
    }
  });

  it('uses the official MGA zone 55 grid constants (lon0=147, k=0.9996, FE=500000, FN=10M)', () => {
    // On the central meridian (147E) easting must be exactly the false easting.
    const onCentralMeridian = proj4('EPSG:4326', 'EPSG:7855', [147, -35.1]) as [
      number,
      number,
    ];
    expect(onCentralMeridian[0]).toBeCloseTo(500_000, 4);
    // Northing reference from the GRS80 transverse-Mercator meridian-arc
    // series (pyproj-equivalent): 10,000,000 - 0.9996 * M(35.1°S).
    expect(onCentralMeridian[1]).toBeCloseTo(6_115_867.224, 0);
  });
});

describe('isInsideAoi', () => {
  it('bounds-checks the fixed AOI', () => {
    expect(isInsideAoi(541_500, 6_121_500)).toBe(true);
    expect(isInsideAoi(AOI.west, AOI.south)).toBe(true);
    expect(isInsideAoi(AOI.west - 1, 6_121_500)).toBe(false);
    expect(isInsideAoi(541_500, AOI.north + 1)).toBe(false);
  });
});
