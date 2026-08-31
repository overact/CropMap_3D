import { describe, expect, it } from 'vitest';
import {
  distanceToBox2D,
  selectChildLod,
  shouldRequestChildren,
  shouldUnloadChildren,
  tileBox2D,
} from '../../src/terrain/lod';

describe('selectChildLod (pure, table-tested)', () => {
  const cases: Array<{
    distance: number;
    altitude: number;
    lowPower: boolean;
    expected: 'lod20' | 'lod10' | 'lod05';
    note: string;
  }> = [
    { distance: 0, altitude: 800, lowPower: false, expected: 'lod05', note: 'very close, low' },
    { distance: 1199.9, altitude: 1499.9, lowPower: false, expected: 'lod05', note: 'just inside both caps' },
    { distance: 1200, altitude: 800, lowPower: false, expected: 'lod10', note: 'distance cap is strict <' },
    { distance: 800, altitude: 1500, lowPower: false, expected: 'lod10', note: 'altitude cap is strict <' },
    { distance: 3499.9, altitude: 5000, lowPower: false, expected: 'lod10', note: 'inside 3.5 km regardless of altitude' },
    { distance: 3500, altitude: 800, lowPower: false, expected: 'lod20', note: '10 m cap is strict <' },
    { distance: 9000, altitude: 14000, lowPower: false, expected: 'lod20', note: 'far away' },
    { distance: 10, altitude: 10, lowPower: true, expected: 'lod10', note: 'LOW_POWER never requests lod05' },
    { distance: 0, altitude: 0, lowPower: true, expected: 'lod10', note: 'LOW_POWER clamps at any distance' },
  ];

  for (const c of cases) {
    it(`${c.note} (d=${c.distance}, alt=${c.altitude}, lowPower=${c.lowPower}) -> ${c.expected}`, () => {
      expect(selectChildLod({ distanceToTileM: c.distance, cameraAltitudeM: c.altitude, lowPower: c.lowPower })).toBe(
        c.expected,
      );
    });
  }
});

describe('children hysteresis (4.5 km load / 5.5 km unload)', () => {
  it('requests children strictly below 4.5 km', () => {
    expect(shouldRequestChildren(0)).toBe(true);
    expect(shouldRequestChildren(4499.9)).toBe(true);
    expect(shouldRequestChildren(4500)).toBe(false);
    expect(shouldRequestChildren(20000)).toBe(false);
  });

  it('unloads children strictly above 5.5 km', () => {
    expect(shouldUnloadChildren(5500)).toBe(false);
    expect(shouldUnloadChildren(5500.1)).toBe(true);
    expect(shouldUnloadChildren(20000)).toBe(true);
  });

  it('keeps the hysteresis band idle (4.5-5.5 km: no state change)', () => {
    for (const d of [4500, 4800, 5000, 5200, 5500]) {
      expect(shouldRequestChildren(d)).toBe(false);
      expect(shouldUnloadChildren(d)).toBe(false);
    }
  });
});

describe('distanceToBox2D', () => {
  const box = tileBox2D(-12500, -12500, 1000); // 1 km tile

  it('is zero inside the footprint', () => {
    expect(distanceToBox2D(-12500, -12500, box)).toBe(0);
    expect(distanceToBox2D(-12000, -11500, box)).toBe(0);
    expect(distanceToBox2D(-11501, -11501, box)).toBeCloseTo(0, 9);
  });

  it('measures axis distances outside the box', () => {
    // Box spans x/z in [-12500, -11500] (1 km tile).
    expect(distanceToBox2D(-11000, -12000, box)).toBeCloseTo(500, 9); // east of maxX
    expect(distanceToBox2D(-12000, -10800, box)).toBeCloseTo(700, 9); // south of maxZ
    expect(distanceToBox2D(-13500, -12000, box)).toBeCloseTo(1000, 9); // west of minX
  });

  it('measures corner distance diagonally', () => {
    // (-10900, -10900) is 600 m past maxX and 600 m past maxZ.
    expect(distanceToBox2D(-10900, -10900, box)).toBeCloseTo(Math.hypot(600, 600), 9);
  });
});
