/**
 * Coordinate conversion for the Wagga AOI (docs/data-formats.md, binding).
 *
 * AOI: west=529000, south=6109000, east=554000, north=6134000 (EPSG:7855,
 * GDA2020 / MGA Zone 55, metres) — 25 km x 25 km.
 *
 * Scene coordinates:
 *   localX = easting  - ORIGIN_E
 *   localZ = -(northing - ORIGIN_N)   // north -> -Z (camera south looks north)
 *   localY = elevation - baseElevation (baseElevation comes from the manifest)
 *
 * All functions are pure so they can be unit-tested without DOM/three.
 */

export const ORIGIN_E = 541500;
export const ORIGIN_N = 6121500;

/** Fixed AOI bounds in EPSG:7855 metres (see docs/data-formats.md). */
export interface AoiBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

export const DEFAULT_AOI: Readonly<AoiBounds> = Object.freeze({
  west: 529000,
  south: 6109000,
  east: 554000,
  north: 6134000,
});

/** AOI extent in metres (25000 for the Wagga AOI). */
export function aoiWidth(aoi: Readonly<AoiBounds> = DEFAULT_AOI): number {
  return aoi.east - aoi.west;
}

/** AOI extent in metres (25000 for the Wagga AOI). */
export function aoiHeight(aoi: Readonly<AoiBounds> = DEFAULT_AOI): number {
  return aoi.north - aoi.south;
}

/** Scene-space X/Z bounds implied by the AOI (x in [-12500, 12500], z likewise). */
export function aoiLocalBounds(aoi: Readonly<AoiBounds> = DEFAULT_AOI): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
} {
  return {
    minX: aoi.west - ORIGIN_E,
    maxX: aoi.east - ORIGIN_E,
    minZ: -(aoi.north - ORIGIN_N),
    maxZ: -(aoi.south - ORIGIN_N),
  };
}

export interface LocalXZ {
  x: number;
  z: number;
}

export interface EastNorth {
  easting: number;
  northing: number;
}

/** EPSG:7855 easting/northing -> local scene X/Z (metres). */
export function eastNorthToLocal(
  easting: number,
  northing: number,
  originE: number = ORIGIN_E,
  originN: number = ORIGIN_N,
): LocalXZ {
  return { x: easting - originE, z: -(northing - originN) };
}

/** Local scene X/Z (metres) -> EPSG:7855 easting/northing. */
export function localToEastNorth(
  x: number,
  z: number,
  originE: number = ORIGIN_E,
  originN: number = ORIGIN_N,
): EastNorth {
  return { easting: x + originE, northing: -z + originN };
}

/**
 * Global AOI UV for the seamless 2500x2500 texture (one pixel = 10 m,
 * north-up, pixel (0,0) at the NW corner). Three.js v grows upward from the
 * south edge:
 *   u = (easting - aoi.west) / width
 *   v = 1 - (aoi.north - northing) / height
 */
export function aoiUv(
  easting: number,
  northing: number,
  aoi: Readonly<AoiBounds> = DEFAULT_AOI,
): { u: number; v: number } {
  return {
    u: (easting - aoi.west) / aoiWidth(aoi),
    v: 1 - (aoi.north - northing) / aoiHeight(aoi),
  };
}

/** Inverse of {@link aoiUv} (useful for tests and picking). */
export function uvToEastNorth(
  u: number,
  v: number,
  aoi: Readonly<AoiBounds> = DEFAULT_AOI,
): EastNorth {
  return {
    easting: aoi.west + u * aoiWidth(aoi),
    northing: aoi.north - (1 - v) * aoiHeight(aoi),
  };
}
