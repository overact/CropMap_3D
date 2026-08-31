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
      'SW quadrant where the Wagga urban area meets farmland, from ~4 km altitude.',
    targetEasting: 535500,
    targetNorthing: 6119000,
    cameraEasting: 537000,
    cameraNorthing: 6116500,
    altitude: 4000,
  },
  {
    name: 'crop-diversity',
    label: '3 · Crop-diversity focus',
    description:
      'Auto-selected 2 × 2 km crop-diversity focus (instance manifest) from ~1.5 km altitude.',
    targetEasting: 546000,
    targetNorthing: 6127000,
    cameraEasting: 546000,
    cameraNorthing: 6125200,
    altitude: 1500,
  },
  {
    name: 'field-level',
    label: '4 · Low-level field view',
    description:
      'Shallow ~180 m pass through the crop-diversity focus, looking north across modelled crop clusters.',
    targetEasting: 546000,
    targetNorthing: 6127000,
    cameraEasting: 546000,
    cameraNorthing: 6126500,
    altitude: 180,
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
  elapsedMs: number;
  durationMs: number;
  resolvers: Array<() => void>;
}

export class CameraPresetManager {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: MapControlsLike;
  private readonly presets = new Map<string, CameraPresetDefinition>();
  private animation: AnimationState | null = null;
  private activePresetName: string | null = null;

  constructor(
    camera: THREE.PerspectiveCamera,
    controls: MapControlsLike,
    presets: readonly CameraPresetDefinition[] = DEFAULT_PRESETS,
  ) {
    this.camera = camera;
    this.controls = controls;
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

    if (options.immediate) {
      this.finishAnimation();
      this.applyPose(pose);
      return Promise.resolve();
    }

    this.finishAnimation();
    const durationMs = options.durationMs ?? DEFAULT_PRESET_DURATION_MS;
    const state: AnimationState = {
      startCamera: this.camera.position.clone(),
      endCamera: pose.cameraPosition.clone(),
      startTarget: this.controls.target.clone(),
      endTarget: pose.targetPosition.clone(),
      startUp: this.camera.up.clone(),
      endUp: pose.up.clone(),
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
    const target = state.startTarget.clone().lerp(state.endTarget, k);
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
}
