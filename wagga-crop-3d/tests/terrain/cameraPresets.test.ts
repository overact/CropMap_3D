import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  CameraPresetManager,
  DEFAULT_PRESETS,
  DEFAULT_PRESET_DURATION_MS,
  easeInOutCubic,
  presetToScene,
} from '../../src/terrain/CameraPresetManager';

function makeRig(): {
  camera: THREE.PerspectiveCamera;
  controls: { target: THREE.Vector3; updates: number };
} {
  const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 30000);
  camera.position.set(0, 480, 820);
  camera.up.set(0, 1, 0);
  const controls = { target: new THREE.Vector3(0, 0, 0), updates: 0, update(): void { this.updates += 1; } };
  return { camera, controls };
}

describe('default presets', () => {
  it('exposes the five goal-doc presets', () => {
    const names = DEFAULT_PRESETS.map((p) => p.name);
    expect(names).toEqual([
      'regional-overview',
      'city-farmland',
      'crop-diversity',
      'field-level',
      'top-down-qa',
    ]);
  });

  it('preset 1 sits south of the AOI looking slightly north of centre', () => {
    const regional = DEFAULT_PRESETS[0];
    expect(regional).toBeDefined();
    const pose = presetToScene(regional!);
    // South = +Z, well below the 14 km altitude.
    expect(pose.cameraPosition.z).toBeGreaterThan(15000);
    expect(pose.cameraPosition.y).toBeCloseTo(14000, 6);
    // Target is slightly north of the AOI centre (negative Z).
    expect(pose.targetPosition.z).toBeLessThan(0);
    expect(pose.targetPosition.z).toBeGreaterThan(-2500);
    // Both roughly centred in X so the urban SW corner lands lower-left.
    expect(pose.cameraPosition.x).toBeCloseTo(0, 6);
  });

  it('preset altitudes match the overview-to-field viewing roles', () => {
    const [p1, p2, p3, p4, p5] = DEFAULT_PRESETS;
    expect(p1?.altitude).toBeCloseTo(14000, -2);
    expect(p2?.altitude).toBeGreaterThanOrEqual(4000);
    expect(p2?.altitude).toBeLessThanOrEqual(6000);
    expect(p3?.altitude).toBeGreaterThanOrEqual(2000);
    expect(p3?.altitude).toBeLessThanOrEqual(3000);
    expect(p4?.altitude).toBeGreaterThanOrEqual(100);
    expect(p4?.altitude).toBeLessThanOrEqual(300);
    expect(p4?.cameraAboveGround).toBeGreaterThanOrEqual(400);
    expect(p5?.altitude).toBeGreaterThan(10000);
  });

  it('crop focus and field view target the generated 2 × 2 km crop-model focus area', () => {
    for (const preset of [DEFAULT_PRESETS[2]!, DEFAULT_PRESETS[3]!]) {
      expect(preset.targetEasting).toBeGreaterThanOrEqual(545000);
      expect(preset.targetEasting).toBeLessThanOrEqual(547000);
      expect(preset.targetNorthing).toBeGreaterThanOrEqual(6126000);
      expect(preset.targetNorthing).toBeLessThanOrEqual(6128000);
    }
  });

  it('preset 5 is a straight-down, north-up QA view over the centre', () => {
    const qa = DEFAULT_PRESETS[4]!;
    const pose = presetToScene(qa);
    expect(pose.cameraPosition.x).toBeCloseTo(0, 6);
    expect(Math.abs(pose.cameraPosition.z)).toBeLessThan(20);
    expect(pose.targetPosition.x).toBeCloseTo(0, 6);
    expect(pose.targetPosition.z).toBeCloseTo(0, 6);
    expect(pose.up.toArray()).toEqual([0, 1, 0]);
  });

  it('presetToScene converts EPSG:7855 to local X/Z per docs', () => {
    const city = DEFAULT_PRESETS[1]!;
    const pose = presetToScene(city);
    expect(pose.cameraPosition.x).toBeCloseTo(city.cameraEasting - 541500, 6);
    expect(pose.cameraPosition.z).toBeCloseTo(-(city.cameraNorthing - 6121500), 6);
    expect(pose.targetPosition.x).toBeCloseTo(city.targetEasting - 541500, 6);
    expect(pose.targetPosition.z).toBeCloseTo(-(city.targetNorthing - 6121500), 6);
  });
});

describe('easeInOutCubic', () => {
  it('is a smooth 0..1 ease in-out', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5, 9);
    expect(easeInOutCubic(-1)).toBe(0);
    expect(easeInOutCubic(2)).toBe(1);
    let previous = -1;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const v = easeInOutCubic(t);
      expect(v).toBeGreaterThanOrEqual(previous);
      previous = v;
    }
  });
});

describe('CameraPresetManager', () => {
  it('applies a preset immediately when asked', async () => {
    const { camera, controls } = makeRig();
    const manager = new CameraPresetManager(camera, controls);
    await manager.applyPreset('regional-overview', { immediate: true });
    const pose = presetToScene(DEFAULT_PRESETS[0]!);
    expect(camera.position.distanceTo(pose.cameraPosition)).toBeLessThan(1e-6);
    expect(controls.target.distanceTo(pose.targetPosition)).toBeLessThan(1e-6);
    expect(manager.isAnimating()).toBe(false);
    expect(manager.getActivePresetName()).toBe('regional-overview');
  });

  it('keeps +Y as camera up for oblique presets so map panning stays horizontal', async () => {
    const { camera, controls } = makeRig();
    const manager = new CameraPresetManager(camera, controls);
    await manager.applyPreset('regional-overview', { immediate: true });
    expect(camera.up.toArray()).toEqual([0, 1, 0]);
    await manager.applyPreset('top-down-qa', { immediate: true });
    expect(camera.up.toArray()).toEqual([0, 1, 0]);
  });

  it('animates over the requested duration with eased progress', async () => {
    const { camera, controls } = makeRig();
    const manager = new CameraPresetManager(camera, controls);
    const startPos = camera.position.clone();
    const pending = manager.applyPreset('top-down-qa', { durationMs: 1000 });
    expect(manager.isAnimating()).toBe(true);

    manager.update(0.25); // 25% of the way
    expect(manager.isAnimating()).toBe(true);
    const quarter = camera.position.clone();
    const endPose = presetToScene(DEFAULT_PRESETS[4]!);
    // Moved towards the target, but not all the way, and eased (slow start).
    expect(quarter.y).toBeGreaterThan(startPos.y);
    expect(quarter.y).toBeLessThan(endPose.cameraPosition.y);
    const linearQuarter = startPos.y + (endPose.cameraPosition.y - startPos.y) * 0.25;
    expect(quarter.y).toBeLessThan(linearQuarter); // ease-in starts slower

    manager.update(0.75); // past the end -> snaps to the final pose
    await pending;
    expect(manager.isAnimating()).toBe(false);
    expect(camera.position.distanceTo(endPose.cameraPosition)).toBeLessThan(1e-6);
    expect(controls.target.distanceTo(endPose.targetPosition)).toBeLessThan(1e-6);
    expect(camera.up.toArray()).toEqual([0, 1, 0]);
  });

  it('uses the ~1.5 s default duration', async () => {
    const { camera } = makeRig();
    const manager = new CameraPresetManager(camera, { target: new THREE.Vector3() });
    const pending = manager.applyPreset('city-farmland');
    expect(manager.isAnimating()).toBe(true);
    manager.update(0.5); // 500 ms of 1500 ms
    expect(manager.isAnimating()).toBe(true);
    manager.update(1.0); // completes
    await pending;
    expect(manager.isAnimating()).toBe(false);
    expect(DEFAULT_PRESET_DURATION_MS).toBe(1500);
  });

  it('resolves the promise when cancelled mid-flight', async () => {
    const { camera } = makeRig();
    const manager = new CameraPresetManager(camera, { target: new THREE.Vector3() });
    const pending = manager.applyPreset('crop-diversity');
    manager.update(0.3);
    manager.cancelAnimation();
    await expect(pending).resolves.toBeUndefined();
    expect(manager.isAnimating()).toBe(false);
  });

  it('supports get/set of preset definitions', async () => {
    const { camera } = makeRig();
    const manager = new CameraPresetManager(camera, { target: new THREE.Vector3() });
    expect(manager.getPreset('regional-overview')).toBeDefined();
    manager.setPreset({
      name: 'qa-custom',
      label: 'QA custom',
      description: 'test preset',
      targetEasting: 541500,
      targetNorthing: 6121500,
      cameraEasting: 542500,
      cameraNorthing: 6120500,
      altitude: 3000,
    });
    expect(manager.getPreset('qa-custom')).toBeDefined();
    expect(manager.getPresets().length).toBe(DEFAULT_PRESETS.length + 1);
    await manager.applyPreset('qa-custom', { immediate: true });
    expect(camera.position.x).toBeCloseTo(1000, 6);
    expect(camera.position.y).toBeCloseTo(3000, 6);
    expect(manager.removePreset('qa-custom')).toBe(true);
    expect(manager.getPreset('qa-custom')).toBeUndefined();
  });

  it('rejects unknown presets', async () => {
    const { camera } = makeRig();
    const manager = new CameraPresetManager(camera, { target: new THREE.Vector3() });
    await expect(manager.applyPreset('does-not-exist')).rejects.toThrow(/unknown camera preset/);
  });
});

describe('terrain-aware preset trajectories', () => {
  const groundAt = (x: number, z: number): number =>
    400 + 120 * Math.sin(x * 0.002) + 80 * Math.cos(z * 0.003);

  it('resolves field-level altitude above local ground', async () => {
    const { camera, controls } = makeRig();
    const manager = new CameraPresetManager(camera, controls, DEFAULT_PRESETS, { groundAt });
    await manager.applyPreset('field-level', { immediate: true });
    const preset = manager.getPreset('field-level')!;
    const pose = presetToScene(preset);
    expect(camera.position.y).toBeGreaterThanOrEqual(
      groundAt(pose.cameraPosition.x, pose.cameraPosition.z) + 179.9,
    );
    expect(controls.target.y).toBeGreaterThanOrEqual(
      groundAt(pose.targetPosition.x, pose.targetPosition.z) + 1.4,
    );
  });

  it('keeps the whole transition clear of terrain and ridges without per-frame clamping', async () => {
    const { camera, controls } = makeRig();
    const manager = new CameraPresetManager(camera, controls, DEFAULT_PRESETS, { groundAt });
    manager.setPreset({
      name: 'crop-closeup',
      label: 'Crop close-up',
      description: 'test',
      targetEasting: 545825,
      targetNorthing: 6126325,
      cameraEasting: 545825,
      cameraNorthing: 6126235,
      altitude: 16,
      cameraAboveGround: 8.5,
      targetAboveGround: 2.4,
    });
    for (const name of ['field-level', 'crop-closeup', 'top-down-qa', 'regional-overview']) {
      const pending = manager.applyPreset(name, { durationMs: 1000 });
      for (let i = 0; i < 70; i += 1) {
        manager.update(1 / 60);
        const cam = camera.position;
        const target = controls.target;
        expect(cam.y).toBeGreaterThanOrEqual(groundAt(cam.x, cam.z) + 8.4);
        expect(target.y).toBeGreaterThanOrEqual(groundAt(target.x, target.z) + 1.4);
        for (let s = 1; s < 8; s += 1) {
          const t = s / 8;
          const x = cam.x + (target.x - cam.x) * t;
          const z = cam.z + (target.z - cam.z) * t;
          const rayY = cam.y + (target.y - cam.y) * t;
          expect(rayY).toBeGreaterThanOrEqual(groundAt(x, z) + 1.5);
        }
      }
      await pending;
    }
  });
});
