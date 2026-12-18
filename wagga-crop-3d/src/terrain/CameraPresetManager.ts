/**
 * CameraPresetManager: five named camera presets over the Wagga AOI with
 * smooth animated transitions (smoothstep ease, ~1.5 s default) designed for
 * MapControls (three/examples/jsm/controls/MapControls.js).
 *
 * Presets are authored in EPSG:7855 easting/northing + an altitude above the
 * base elevation and converted to scene-local X/Z per docs/data-formats.md:
 *   localX = easting - 541500, localZ = -(northing - 6121500), localY = alt.
 *
 * Scene orientation reminder: north = -Z. Preset 1 ("regional-overview") is
 * the intended initial camera: it sits south of the AOI looking slightly
 * north of centre, so the frame's bottom-left is the AOI's south-west —
 * putting the Wagga urban area lower-left of the opening screen.
 */
import * as THREE from 'three';
import { eastNorthToLocal, ORIGIN_E, ORIGIN_N } from './coordinates';

/** Minimal control surface satisfied by three's MapControls (testable in Node). */
export interface MapControlsLike {
  /** Orbit/pan target in scene space. */
  target: THREE.Vector3;
  /** Called after the target/camera moved so damping can settle. */
  update?: () => unknown;
}

export interface CameraPresetDefinition {
  /** Stable machine name (used with applyPreset/getPreset). */
  name: string;
  /** UI label. */
  label: string;
  /** One-line description for tooltips. */
  description: string;
  /** Look-at point, EPSG:7855 easting. */
  targetEasting: number;
  /** Look-at point, EPSG:7855 northing. */
  targetNorthing: number;
  /** Camera position, EPSG:7855 easting. */
  cameraEasting: number;
  /** Camera position, EPSG:7855 northing. */
  cameraNorthing: number;
  /** Camera altitude above the manifest base elevation, metres. */
  altitude: number;
  /**
   * Camera up hint in scene space (x, y, z). Defaults to +Y; the top-down QA
   * preset uses (0, 0, -1) so north is screen-up when looking straight down.
   */
  up?: readonly [number, number, number];
  /**
   * Optional camera altitude above the local scaled terrain instead of the
   * base elevation. Used by low-level views (field pass, crop close-up) so
   * they stay clear of hills without being clamped to the surface each frame.
   */
  cameraAboveGround?: number;
  /** Optional look-at target altitude above local scaled terrain. */
  targetAboveGround?: number;
}

/** Terrain-clearance hooks supplied by the app when presets are terrain-aware. */
export interface CameraTerrainOptions {
  /** Scaled terrain height (scene Y) at local X/Z, or undefined outside AOI. */
  groundAt?: (x: number, z: number) => number | undefined;
  /** Minimum camera clearance above terrain along a transition. */
  cameraClearance?: number;
  /** Minimum look-at target clearance above terrain. */
  targetClearance?: number;
  /** Minimum clearance between the view ray and sampled terrain. */
  ridgeClearance?: number;
}

/** AOI centre in EPSG:7855. */
export const AOI_CENTRE_E = ORIGIN_E;
export const AOI_CENTRE_N = ORIGIN_N;

export const DEFAULT_PRESET_DURATION_MS = 1500;

/**
 * The five goal-doc presets. Coordinates are indicative starting points and
 * intentionally plain data — tune the numbers, not the code.
 */
export const DEFAULT_PRESETS: readonly CameraPresetDefinition[] = [
  {
    name: 'regional-overview',
    label: '1 · Regional overview',
    description:
      'Whole 25 km AOI from ~14 km altitude, south of centre looking slightly north of centre — Wagga urban area lower-left.',
    targetEasting: 541500,
    targetNorthing: 6123000, // slightly north of the AOI centre
    cameraEasting: 541500,
    cameraNorthing: 6100500, // south of the AOI's south edge
    altitude: 14000,
  },
  {
    name: 'city-farmland',
    label: '2 · City–farmland transition',
    description:
      'SW quadrant where the Wagga urban area meets farmland, oblique from the south-east at ~5.2 km altitude.',
    targetEasting: 535500,
    targetNorthing: 6119000,
    cameraEasting: 539500,
    cameraNorthing: 6112500,
    altitude: 5200,
  },
  {
    name: 'crop-diversity',
    label: '3 · Crop-diversity focus',
    description:
      'Auto-selected 2 × 2 km crop-diversity focus (instance manifest) from ~2.4 km altitude, with surrounding farmland context.',
    targetEasting: 546000,
    targetNorthing: 6127000,
    cameraEasting: 546000,
    cameraNorthing: 6124400,
    altitude: 2400,
  },
  {
    name: 'field-level',
    label: '4 · Low-level field view',
    description:
      'Elevated ~520-unit oblique pass from the south-west across the crop-diversity focus, looking north-east over modelled crop clusters.',
    targetEasting: 546000,
    targetNorthing: 6127000,
    cameraEasting: 544800,
    cameraNorthing: 6125700,
    altitude: 180,
    cameraAboveGround: 520,
    targetAboveGround: 1.5,
  },
  {
    name: 'top-down-qa',
    label: '5 · Top-down QA',
    description:
      'Near-vertical QA view over the AOI centre with north up; slight tilt keeps map controls stable.',
    targetEasting: 541500,
    targetNorthing: 6121500,
    cameraEasting: 541500,
    cameraNorthing: 6121510,
    altitude: 15000,
    up: [0, 1, 0],
  },
] as const;

/** Scene-space (local) camera pose derived from a preset definition. */
export interface CameraPresetPose {
  cameraPosition: THREE.Vector3;
  targetPosition: THREE.Vector3;
  up: THREE.Vector3;
}

/** Pure EPSG:7855 preset -> scene-local pose conversion (unit-tested). */
export function presetToScene(
  preset: CameraPresetDefinition,
  originE: number = ORIGIN_E,
  originN: number = ORIGIN_N,
): CameraPresetPose {
  const camera = eastNorthToLocal(preset.cameraEasting, preset.cameraNorthing, originE, originN);
  const target = eastNorthToLocal(preset.targetEasting, preset.targetNorthing, originE, originN);
  const upDef = preset.up ?? [0, 1, 0];
  return {
    cameraPosition: new THREE.Vector3(camera.x, preset.altitude, camera.z),
    targetPosition: new THREE.Vector3(target.x, 0, target.z),
    up: new THREE.Vector3(upDef[0] ?? 0, upDef[1] ?? 1, upDef[2] ?? 0).normalize(),
  };
}

/** Cubic smoothstep ease in-out (0..1 -> 0..1). */
export function easeInOutCubic(t: number): number {
  const clamped = Math.min(Math.max(t, 0), 1);
  return clamped * clamped * (3 - 2 * clamped);
}

export interface ApplyPresetOptions {
  durationMs?: number;
  /** Jump straight to the pose (no animation) — used for the initial camera. */
  immediate?: boolean;
}

interface AnimationState {
  startCamera: THREE.Vector3;
  endCamera: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  startUp: THREE.Vector3;
  endUp: THREE.Vector3;
  /** Cubic-Bezier Y controls (undefined = linear interpolation). */
  cameraControlY?: number;
  targetControlY?: number;
  elapsedMs: number;
  durationMs: number;
  resolvers: Array<() => void>;
}

const DEFAULT_CAMERA_CLEARANCE = 8.5;
const DEFAULT_TARGET_CLEARANCE = 1.5;
const DEFAULT_RIDGE_CLEARANCE = 1.5;
const ARC_SAMPLES = 192;
const ARC_RAY_SAMPLES = 10;
/** Extra safety margin (scene units) so sampled arcs stay clear between samples. */
const ARC_MARGIN = 2;

function bezierY(start: number, control: number, end: number, t: number): number {
  const oneMinus = 1 - t;
  return (
    oneMinus * oneMinus * oneMinus * start +
    3 * t * oneMinus * control +
    t * t * t * end
  );
}

export class CameraPresetManager {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: MapControlsLike;
  private readonly presets = new Map<string, CameraPresetDefinition>();
  private readonly terrain: CameraTerrainOptions;
  private animation: AnimationState | null = null;
  private activePresetName: string | null = null;

  constructor(
    camera: THREE.PerspectiveCamera,
    controls: MapControlsLike,
    presets: readonly CameraPresetDefinition[] = DEFAULT_PRESETS,
    terrain: CameraTerrainOptions = {},
  ) {
    this.camera = camera;
    this.controls = controls;
    this.terrain = terrain;
    for (const preset of presets) {
      this.presets.set(preset.name, preset);
    }
  }

  /** All registered presets in registration order. */
  getPresets(): readonly CameraPresetDefinition[] {
    return [...this.presets.values()];
  }

  getPreset(name: string): CameraPresetDefinition | undefined {
    return this.presets.get(name);
  }

  /** Registers or replaces a preset definition (set). */
  setPreset(preset: CameraPresetDefinition): void {
    this.presets.set(preset.name, preset);
  }

  /** Removes a preset; returns true when it existed. */
  removePreset(name: string): boolean {
    return this.presets.delete(name);
  }

  /** Name of the preset most recently applied (still set during animation). */
  getActivePresetName(): string | null {
    return this.activePresetName;
  }

  isAnimating(): boolean {
    return this.animation !== null;
  }

  /** Current camera/target/up snapshot (clones; safe to mutate). */
  getSnapshot(): CameraPresetPose {
    return {
      cameraPosition: this.camera.position.clone(),
      targetPosition: this.controls.target.clone(),
      up: this.camera.up.clone(),
    };
  }

  /**
   * Starts the animated transition to a preset (or applies it immediately)
   * and resolves when the camera arrives. Returns false for unknown presets.
   */
  applyPreset(name: string, options: ApplyPresetOptions = {}): Promise<void> {
    const preset = this.presets.get(name);
    if (!preset) {
      return Promise.reject(new Error(`unknown camera preset "${name}"`));
    }
    const pose = presetToScene(preset);
    this.activePresetName = name;
    const endPose = this.resolveSafePose(pose, preset);

    if (options.immediate) {
      this.finishAnimation();
      this.applyPose(endPose);
      return Promise.resolve();
    }

    this.finishAnimation();
    const durationMs = options.durationMs ?? DEFAULT_PRESET_DURATION_MS;
    const startSafe = this.resolveSafePose({
      cameraPosition: this.camera.position.clone(),
      targetPosition: this.controls.target.clone(),
      up: this.camera.up.clone(),
    });
    const startCamera = startSafe.cameraPosition;
    const startTarget = startSafe.targetPosition;
    let cameraControlY: number | undefined;
    let targetControlY: number | undefined;
    if (this.terrain.groundAt) {
      const arc = this.buildTerrainArc(
        startCamera,
        startTarget,
        endPose.cameraPosition,
        endPose.targetPosition,
      );
      cameraControlY = arc.cameraControlY;
      targetControlY = arc.targetControlY;
    }
    const state: AnimationState = {
      startCamera,
      endCamera: endPose.cameraPosition.clone(),
      startTarget,
      endTarget: endPose.targetPosition.clone(),
      startUp: this.camera.up.clone(),
      endUp: endPose.up.clone(),
      cameraControlY,
      targetControlY,
      elapsedMs: 0,
      durationMs: Math.max(durationMs, 1),
      resolvers: [],
    };
    this.animation = state;
    return new Promise<void>((resolve) => {
      state.resolvers.push(resolve);
    });
  }

  /** Advances the active animation; call once per frame with dt in seconds. */
  update(deltaSeconds: number): void {
    const state = this.animation;
    if (!state) {
      return;
    }
    state.elapsedMs += Math.max(deltaSeconds, 0) * 1000;
    const t = Math.min(state.elapsedMs / state.durationMs, 1);
    const k = easeInOutCubic(t);

    const cameraPos = state.startCamera.clone().lerp(state.endCamera, k);
    if (state.cameraControlY !== undefined) {
      cameraPos.y = bezierY(state.startCamera.y, state.cameraControlY, state.endCamera.y, k);
    }
    const target = state.startTarget.clone().lerp(state.endTarget, k);
    if (state.targetControlY !== undefined) {
      target.y = bezierY(state.startTarget.y, state.targetControlY, state.endTarget.y, k);
    }
    const up = state.startUp.clone().lerp(state.endUp, k);
    this.applyPose({ cameraPosition: cameraPos, targetPosition: target, up });

    if (t >= 1) {
      this.applyPose({
        cameraPosition: state.endCamera,
        targetPosition: state.endTarget,
        up: state.endUp,
      });
      this.animation = null;
      for (const resolve of state.resolvers) {
        resolve();
      }
    }
  }

  /** Stops any animation at the current pose; pending promises resolve. */
  cancelAnimation(): void {
    this.finishAnimation();
  }

  // -------------------------------------------------------------------------

  /**
   * Resolve the preset's final pose against the scaled terrain: low-level
   * presets can specify altitude above local ground, and the view ray is
   * lifted clear of sampled ridges. Without a terrain sampler the raw pose
   * is returned unchanged (Node unit tests).
   */
  private resolveSafePose(
    pose: CameraPresetPose,
    preset?: CameraPresetDefinition,
  ): CameraPresetPose {
    const groundAt = this.terrain.groundAt;
    if (!groundAt) return pose;
    const camera = pose.cameraPosition.clone();
    const target = pose.targetPosition.clone();
    const targetGround = groundAt(target.x, target.z);
    if (targetGround !== undefined) {
      target.y = Math.max(
        target.y,
        targetGround + (preset?.targetAboveGround ?? this.targetClearance),
      );
    }
    const cameraGround = groundAt(camera.x, camera.z);
    if (cameraGround !== undefined) {
      camera.y = Math.max(
        camera.y,
        cameraGround + (preset?.cameraAboveGround ?? this.cameraClearance),
      );
    }
    camera.y += this.ridgeLift(camera, target);
    return { cameraPosition: camera, targetPosition: target, up: pose.up };
  }

  private ridgeLift(camera: THREE.Vector3, target: THREE.Vector3): number {
    const groundAt = this.terrain.groundAt;
    if (!groundAt) return 0;
    let lift = 0;
    for (let i = 1; i < 16; i += 1) {
      const t = i / 16;
      const x = camera.x + (target.x - camera.x) * t;
      const z = camera.z + (target.z - camera.z) * t;
      const ground = groundAt(x, z);
      if (ground === undefined) continue;
      const rayY = camera.y + (target.y - camera.y) * t;
      const need = ground + this.ridgeClearance - rayY;
      if (need > 0) {
        lift = Math.max(lift, need / (1 - t));
      }
    }
    return lift;
  }

  /**
   * Precomputes cubic-Bezier Y control heights so the whole transition
   * clears terrain and ridges smoothly. Solving in eased-progress space
   * means the rendered path never needs per-frame clamping (which caused the
   * low-altitude "hugging"/jitter in the old linear trajectory).
   */
  private buildTerrainArc(
    startCamera: THREE.Vector3,
    startTarget: THREE.Vector3,
    endCamera: THREE.Vector3,
    endTarget: THREE.Vector3,
  ): { cameraControlY: number; targetControlY: number } {
    const groundAt = this.terrain.groundAt!;
    const cameraClearance = this.cameraClearance;
    const targetClearance = this.targetClearance;
    const ridgeClearance = this.ridgeClearance;

    let targetControlY = Math.max(startTarget.y, endTarget.y);
    for (let i = 1; i < ARC_SAMPLES; i += 1) {
      const k = i / ARC_SAMPLES;
      const x = startTarget.x + (endTarget.x - startTarget.x) * k;
      const z = startTarget.z + (endTarget.z - startTarget.z) * k;
      const ground = groundAt(x, z);
      if (ground === undefined) continue;
      const need = ground + targetClearance + ARC_MARGIN;
      const oneMinus = 1 - k;
      const endpoint =
        oneMinus * oneMinus * oneMinus * startTarget.y + k * k * k * endTarget.y;
      const weight = 3 * k * oneMinus;
      targetControlY = Math.max(targetControlY, (need - endpoint) / weight);
    }

    let cameraControlY = Math.max(startCamera.y, endCamera.y);
    for (let i = 1; i < ARC_SAMPLES; i += 1) {
      const k = i / ARC_SAMPLES;
      const oneMinus = 1 - k;
      const cx = startCamera.x + (endCamera.x - startCamera.x) * k;
      const cz = startCamera.z + (endCamera.z - startCamera.z) * k;
      const tx = startTarget.x + (endTarget.x - startTarget.x) * k;
      const tz = startTarget.z + (endTarget.z - startTarget.z) * k;
      const targetY = bezierY(startTarget.y, targetControlY, endTarget.y, k);
      let needCamera = -Infinity;
      const camGround = groundAt(cx, cz);
      if (camGround !== undefined) needCamera = camGround + cameraClearance + ARC_MARGIN;
      needCamera = Math.max(needCamera, targetY + 1);
      for (let s = 1; s < ARC_RAY_SAMPLES; s += 1) {
        const f = s / ARC_RAY_SAMPLES;
        const sx = cx + (tx - cx) * f;
        const sz = cz + (tz - cz) * f;
        const ground = groundAt(sx, sz);
        if (ground === undefined) continue;
        // cameraY*(1-f) + targetY*f >= ground + ridgeClearance
        const required = (ground + ridgeClearance + ARC_MARGIN - targetY * f) / (1 - f);
        needCamera = Math.max(needCamera, required);
      }
      if (!Number.isFinite(needCamera)) continue;
      const endpoint =
        oneMinus * oneMinus * oneMinus * startCamera.y + k * k * k * endCamera.y;
      const weight = 3 * k * oneMinus;
      cameraControlY = Math.max(cameraControlY, (needCamera - endpoint) / weight);
    }
    return { cameraControlY, targetControlY };
  }

  private applyPose(pose: CameraPresetPose): void {
    const up = pose.up.clone().normalize();
    this.camera.position.copy(pose.cameraPosition);
    this.camera.up.copy(up);
    this.controls.target.copy(pose.targetPosition);
    this.camera.lookAt(pose.targetPosition);
    this.controls.update?.();
  }

  private finishAnimation(): void {
    const state = this.animation;
    if (!state) {
      return;
    }
    this.animation = null;
    for (const resolve of state.resolvers) {
      resolve();
    }
  }

  private get cameraClearance(): number {
    return this.terrain.cameraClearance ?? DEFAULT_CAMERA_CLEARANCE;
  }

  private get targetClearance(): number {
    return this.terrain.targetClearance ?? DEFAULT_TARGET_CLEARANCE;
  }

  private get ridgeClearance(): number {
    return this.terrain.ridgeClearance ?? DEFAULT_RIDGE_CLEARANCE;
  }
}
