/**
 * Pure LOD-selection and distance helpers (goal doc section 15 item 4).
 *
 * Thresholds are the documented starting points and are deliberately pure
 * functions of (distance, altitude, lowPower) so they can be table-tested
 * and tuned in one place (TERRAIN_THRESHOLDS in TerrainBackend.ts).
 */
import { TERRAIN_THRESHOLDS } from './TerrainBackend';
import type { LevelName } from './TerrainBackend';

export interface LodSelectionInput {
  /** Distance from the camera to the tile's AABB in metres (2D XZ). */
  distanceToTileM: number;
  /** Camera altitude in scene metres (localY above base elevation). */
  cameraAltitudeM: number;
  /** LOW_POWER profile never requests lod05 tiles. */
  lowPower: boolean;
}

/**
 * Child-tile LOD selection:
 *   lod05 when distance < 1.2 km AND altitude < 1.5 km,
 *   lod10 when distance < 3.5 km,
 *   else lod20.
 * LOW_POWER clamps lod05 up to lod10.
 */
export function selectChildLod(input: LodSelectionInput): LevelName {
  const { distanceToTileM, cameraAltitudeM, lowPower } = input;
  const t = TERRAIN_THRESHOLDS;
  let level: LevelName;
  if (distanceToTileM < t.child5mDistanceM && cameraAltitudeM < t.child5mMaxAltitudeM) {
    level = 'lod05';
  } else if (distanceToTileM < t.child10mDistanceM) {
    level = 'lod10';
  } else {
    level = 'lod20';
  }
  if (level === 'lod05' && lowPower) {
    return 'lod10';
  }
  return level;
}

/**
 * Hysteresis: children start loading below 4.5 km (strict), i.e. a block that
 * is not yet in "children" mode activates here.
 */
export function shouldRequestChildren(distanceToBlockM: number): boolean {
  return distanceToBlockM < TERRAIN_THRESHOLDS.childrenLoadDistanceM;
}

/** Hysteresis: active children are only released above 5.5 km (strict). */
export function shouldUnloadChildren(distanceToBlockM: number): boolean {
  return distanceToBlockM > TERRAIN_THRESHOLDS.childrenUnloadDistanceM;
}

export interface Box2D {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Distance from a point to an axis-aligned box on the XZ plane (metres).
 * 0 when the point is inside the box footprint. Terrain relief (<= ~400 m)
 * is ignored on purpose: thresholds are horizontal distances.
 */
export function distanceToBox2D(
  px: number,
  pz: number,
  box: Box2D,
): number {
  const dx = Math.max(box.minX - px, 0, px - box.maxX);
  const dz = Math.max(box.minZ - pz, 0, pz - box.maxZ);
  return Math.hypot(dx, dz);
}

/** Tile footprint box in scene-local metres from its NW corner + size. */
export function tileBox2D(
  cornerX: number,
  cornerZ: number,
  tileSizeM: number,
): Box2D {
  return {
    minX: cornerX,
    maxX: cornerX + tileSizeM,
    minZ: cornerZ,
    maxZ: cornerZ + tileSizeM,
  };
}
