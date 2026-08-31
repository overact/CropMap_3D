import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  CROP_HEIGHTS_M,
  CROP_CLASS_REGISTRY,
  buildCropModels,
  type CropGroup,
} from '../../src/crops/CropGeometryFactory';

const NEAR_HEIGHTS: Record<CropGroup, number> = {
  cereal: 0.9,
  maize: 2.2,
  broadleaf: 0.75,
  grass: 0.25,
};

const ALL_GROUPS = Object.keys(CROP_CLASS_REGISTRY) as CropGroup[];

function footprint(geometry: THREE.BufferGeometry): number {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  return Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
}

describe('procedural crop models', () => {
  it('builds recognisable volumetric clusters at the fixed visual preset heights', () => {
    const models = buildCropModels(false);
    for (const [group, height] of Object.entries(NEAR_HEIGHTS) as Array<[CropGroup, number]>) {
      const geometry = models.near.get(group)!;
      geometry.computeBoundingBox();
      const box = geometry.boundingBox!;
      expect(box.min.y).toBeGreaterThanOrEqual(-1e-6);
      expect(box.max.y).toBeCloseTo(height, 1);
      expect(Math.max(box.max.x - box.min.x, box.max.z - box.min.z)).toBeGreaterThan(0.24);
      expect(geometry.getAttribute('color')).toBeDefined();
    }
    expect(models.near.get('maize')!.getAttribute('position').count).toBeGreaterThan(250);
    expect(models.near.get('cereal')!.getAttribute('position').count).toBeGreaterThan(300);
    // Amendment 2025-08: catalogue also styles tree / canola / pulses.
    for (const group of ['tree', 'canola', 'pulses'] as CropGroup[]) {
      expect(models.near.get(group)!).toBeDefined();
      expect(models.near.get(group)!.getAttribute('color')).toBeDefined();
    }
    models.dispose();
  });

  it('gives every map class a distinct, height-normalised stand silhouette within budget', () => {
    const standard = buildCropModels(false, false);
    for (const group of ALL_GROUPS) {
      const stand = standard.stand.get(group)!;
      const marker = standard.marker.get(group)!;
      expect(stand.getAttribute('color')).toBeDefined();
      expect(marker.getAttribute('color')).toBeDefined();
      stand.computeBoundingBox();
      marker.computeBoundingBox();
      const height = stand.boundingBox!.max.y - stand.boundingBox!.min.y;
      expect(height).toBeCloseTo(CROP_HEIGHTS_M[group], 1);
      expect(marker.boundingBox!.max.y - marker.boundingBox!.min.y).toBeCloseTo(
        CROP_HEIGHTS_M[group],
        1,
      );
      // Triangle budget for instancing (goal §20): stands generous but bounded,
      // far markers deliberately cheap so the AOI-wide baseline stays dense.
      expect(stand.getAttribute('position')!.count).toBeLessThanOrEqual(500);
      expect(marker.getAttribute('position')!.count).toBeLessThanOrEqual(200);
      expect(marker.getAttribute('position')!.count).toBeLessThanOrEqual(
        stand.getAttribute('position')!.count,
      );
      expect(footprint(stand)).toBeGreaterThan(0.02);
      expect(footprint(marker)).toBeGreaterThan(0.02);
    }
    // Distinct silhouettes: a wide rosette vs a thin grass tuft must differ
    // measurably in footprint-to-height aspect.
    const aspect = (group: CropGroup): number =>
      footprint(standard.stand.get(group)!) / CROP_HEIGHTS_M[group];
    expect(aspect('broadleaf') / aspect('grass')).toBeGreaterThan(1.8);
    expect(standard.stand.get('tree')!.getAttribute('position')!.count).toBeGreaterThan(0);
    standard.dispose();
  });

  it('uses cheaper low-power catalogue models', () => {
    const standard = buildCropModels(false);
    const low = buildCropModels(true);
    expect(low.near.get('maize')!.getAttribute('position').count).toBeLessThan(
      standard.near.get('maize')!.getAttribute('position').count,
    );
    for (const group of ALL_GROUPS) {
      expect(
        low.stand.get(group)!.getAttribute('position')!.count,
      ).toBeLessThanOrEqual(standard.stand.get(group)!.getAttribute('position')!.count);
    }
    standard.dispose();
    low.dispose();
  });
});
