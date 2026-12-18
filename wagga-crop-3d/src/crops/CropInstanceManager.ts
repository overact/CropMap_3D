import * as THREE from "three";
import {
  CROP_CLASS_REGISTRY,
  MAP_LAYER_GROUPS,
  buildCropModels,
  type CropGroup,
  type CropModelSet,
} from "./CropGeometryFactory";

/**
 * Map-linked crop/vegetation stands rendered with shared low-poly InstancedMeshes.
 * Each offline record is a visual sampling point, not a measured plant.
 *
 * Amendment 2025-08 (goal §16.1/§20): instance data now covers the whole AOI
 * (dense focus area + uniform sparse far-field baseline, 5 km aggregate tiles).
 * Every tile is loaded once and kept for the session — distribution markers
 * must be visible from every viewing distance, so there is no load/drop
 * radius any more. Marker density and size follow a continuous,
 * altitude-driven curve with a strict vertical cap (no needle exaggeration).
 */
export interface InstanceManifest {
  focusArea: { blockRow: number; blockCol: number };
  recordBytes: number;
  totalInstances: number;
  tileSizeM?: number;
  perGroup?: Record<string, number>;
  tiles: Record<string, { instances: number; tileRow: number; tileCol: number }>;
}

export interface CropInstanceManagerOptions {
  onVisualChange?: () => void;
  sampleTerrainHeight?: (localX: number, localZ: number) => number | undefined;
  maxNearBladesStandard?: number;
  maxNearBladesLowPower?: number;
  maxInflight?: number;
}

interface LoadedInstances {
  group: CropGroup;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  records: Float32Array;
  count: number;
}

interface GroupMeshes {
  standMesh: THREE.InstancedMesh;
  markerMesh: THREE.InstancedMesh;
  standOutline: THREE.InstancedMesh;
}

type TileEntry = InstanceManifest["tiles"][string];

/** Minimum marker stride — bounds marker mesh capacity. */
const MIN_MARKER_STRIDE = 3;
const OUTLINE_COLOR = 0x5fd48a;
const OUTLINE_SCALE = 1.045;
const NEAR_RADIUS_STANDARD = 320;
const NEAR_RADIUS_LOW_POWER = 230;
const DEFAULT_MAX_NEAR_BLADES_STANDARD = 42000;
const DEFAULT_MAX_NEAR_BLADES_LOW_POWER = 12000;
const DEFAULT_MAX_INFLIGHT = 6;
const POSITION_REFILL_THRESHOLD_M = 10;
/**
 * Ground clearance for instanced clumps/blades, expressed at the default
 * 8x terrain scale (world metres). The previous fixed 0.05/0.06 m lift was
 * only enough at close range: with 8x vertical exaggeration and LOD-swapped
 * terrain meshes the instances dipped under the surface and flickered while
 * rotating. The lift now scales with terrainScale (0.5 m at 8x, 0.94 m at
 * 15x) so the visual clearance — and the depth margin against the terrain —
 * stays constant at every exaggeration setting. This value is the single
 * source for BOTH placement paths (near-range blade stands and far clump
 * markers) so they can never drift apart again.
 */
const GROUND_LIFT_AT_SCALE_8_M = 0.5;
const ALTITUDE_REFILL_THRESHOLD_M = 25;
/**
 * Marker matrices are ~50–70k on STANDARD; rebuilding them every frame while
 * a preset descends or the wheel zooms caused 20–30 ms main-thread spikes.
 * Throttle marker refills to ~6 Hz while stands (cheap, near-only) still
 * follow the camera every frame; a trailing timer guarantees the final LOD.
 */
const MARKER_REFILL_INTERVAL_MS = 160;
/**
 * View-dependent lazy loading window. The focus radius scales with camera
 * altitude; only tiles inside the window are fetched/kept, so a close-up
 * loads a handful of tiles instead of the whole AOI. At overview the window
 * covers the AOI and markers stay globally sparse via their altitude stride.
 */
const FOCUS_RADIUS_FACTOR = 1.4;
const FOCUS_RADIUS_MIN_M = 800;
const FOCUS_RADIUS_MAX_M = 30000;
const FOCUS_KEEP_FACTOR = 1.35;
/** Below this camera altitude, tiles inside the focus render denser markers. */
const LOCAL_DENSE_ALTITUDE = 3000;
/** Tiles in the fringe (outside focus, inside keep) render sparser markers. */
const FRINGE_MARKER_STRIDE_FACTOR = 3;

/**
 * Altitude-driven marker stride (goal §16 LOD tiers): far views render a dense
 * "field of clumps" — every stride-eligible record scatters
 * plant clusters, so cropland reads as crops, not dots. Worst-case visible
 * total stays inside the §20 budget: overview stride 5 × 1 clump ≈ 43k
 * (standard); LOW_POWER stride ×3 × 1 clump ≈ 24k. STANDARD markers use a
 * 1.5× stride (still denser than LOW_POWER) because 4-tri flat-quad markers
 * already read as dense at 14 km, and the 70k-instance matrix/vertex cost was
 * the dominant crop cost on real GPUs.
 */
function markerStrideForAltitude(altitude: number): number {
  if (altitude < 250) return 2;
  if (altitude < 800) return 3;
  return MIN_MARKER_STRIDE;
}

/**
 * Marker target height in metres by camera altitude: far distribution markers
 * are the AOI-wide "distribution pixels", so their size tracks camera altitude
 * (roughly screen-constant) with a strict cap. The applied scale is clamped so
 * marker height NEVER exceeds the cap (no needle exaggeration, goal §16).
 */
const MARKER_TARGET_MIN_M = 2.5;
const MARKER_TARGET_MAX_M = 150;
function markerTargetHeightM(altitude: number): number {
  return THREE.MathUtils.clamp(altitude / 100, MARKER_TARGET_MIN_M, MARKER_TARGET_MAX_M);
}

/**
 * "一丛丛庄稼" far-view clumps: every stride-eligible record scatters several
 * plant clusters around it so fields read as crops from any altitude.
 */
const CLUMPS_PER_RECORD_STANDARD = 1;
const CLUMPS_PER_RECORD_LOW_POWER = 1;
const CLUMP_SCATTER_M: Record<CropGroup, number> = {
  cereal: 32,
  broadleaf: 40,
  grass: 46,
  tree: 30,
  maize: 30,
  canola: 30,
  pulses: 30,
};

const BLADES_PER_RECORD_STANDARD: Record<CropGroup, number> = {
  cereal: 5,
  broadleaf: 4,
  grass: 5,
  tree: 1,
  maize: 3,
  canola: 3,
  pulses: 3,
};

const BLADES_PER_RECORD_LOW_POWER: Record<CropGroup, number> = {
  cereal: 2,
  broadleaf: 2,
  grass: 2,
  tree: 1,
  maize: 1,
  canola: 1,
  pulses: 1,
};

const BLADE_SCATTER_M: Record<CropGroup, number> = {
  cereal: 4.8,
  broadleaf: 5.4,
  grass: 5.8,
  tree: 2.5,
  maize: 3.6,
  canola: 3.4,
  pulses: 3.4,
};

const BLADE_FOOTPRINT: Record<CropGroup, number> = {
  cereal: 1.6,
  broadleaf: 2.15,
  grass: 1.7,
  tree: 1.0,
  maize: 1.8,
  canola: 1.6,
  pulses: 1.6,
};

/** Display-only colour salience: 0 = muted grey, 1 = full registry hue. */
const COLOR_INTENSITY_FLOOR = 0.55;

export class CropInstanceManager {
  readonly root = new THREE.Group();
  private models: CropModelSet | null = null;
  private manifest: InstanceManifest | null = null;
  private baseUrl = "";
  private readonly loaded = new Map<string, LoadedInstances>();
  private readonly groupMeshes = new Map<CropGroup, GroupMeshes>();
  private readonly standCounts = new Map<CropGroup, number>();
  private readonly markerCounts = new Map<CropGroup, number>();
  private standsDirty = false;
  private markersDirty = false;
  private refillTimer: ReturnType<typeof setTimeout> | null = null;
  private lastMarkerRefillAt = Number.NEGATIVE_INFINITY;
  private readonly windowCenter = new THREE.Vector3(Number.NaN, Number.NaN, Number.NaN);
  private windowRadius = Number.NaN;
  private readonly pending = new Set<string>();
  private queue: Array<[string, TileEntry]> = [];
  private readonly queued = new Set<string>();
  private readonly controllers = new Map<string, AbortController>();
  private inflight = 0;
  private enabled = false;
  private density = 1;
  private exaggeration = 1;
  private terrainScale = 1;
  private nearScale = 1;
  private farScale = 1;
  private markerSize = 1;
  private markerDensity = 1;
  private colorIntensity = 1;
  private lowPower = false;
  private profileExplicitlySet = false;
  private disposed = false;
  private manifestGeneration = 0;
  private tileGeneration = 0;
  private lastCameraPosition = new THREE.Vector3(Number.NaN, Number.NaN, Number.NaN);
  private lastViewTarget = new THREE.Vector3(Number.NaN, Number.NaN, Number.NaN);
  private readonly onVisualChange?: () => void;
  private readonly terrainHeightSampler?: (localX: number, localZ: number) => number | undefined;
  private readonly maxNearBladesStandard: number;
  private readonly maxNearBladesLowPower: number;
  private readonly maxInflight: number;
  private readonly groupEnabled = new Map<CropGroup, boolean>(
    MAP_LAYER_GROUPS.map((group) => [group, CROP_CLASS_REGISTRY[group].defaultEnabled]),
  );
  private readonly outlineMaterial = new THREE.MeshBasicMaterial({
    color: OUTLINE_COLOR,
    side: THREE.BackSide,
    toneMapped: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.5,
  });

  constructor(options: CropInstanceManagerOptions = {}) {
    this.onVisualChange = options.onVisualChange;
    this.terrainHeightSampler = options.sampleTerrainHeight;
    this.maxNearBladesStandard = options.maxNearBladesStandard ?? DEFAULT_MAX_NEAR_BLADES_STANDARD;
    this.maxNearBladesLowPower = options.maxNearBladesLowPower ?? DEFAULT_MAX_NEAR_BLADES_LOW_POWER;
    this.maxInflight = Math.max(1, options.maxInflight ?? DEFAULT_MAX_INFLIGHT);
    this.root.name = "map-linked-crop-stands";
  }

  get isLowPower(): boolean {
    return this.lowPower;
  }

  get isLoaded(): boolean {
    return this.manifest !== null && this.models !== null;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  get densityValue(): number {
    return this.density;
  }

  get exaggerationValue(): number {
    return this.exaggeration;
  }

  get instanceCount(): number {
    let count = 0;
    for (const meshes of this.groupMeshes.values()) {
      count += meshes.standMesh.count + meshes.markerMesh.count;
    }
    return count;
  }

  get nearInstanceCount(): number {
    let count = 0;
    for (const meshes of this.groupMeshes.values()) count += meshes.standMesh.count;
    return count;
  }

  get allocatedNearCapacity(): number {
    let count = 0;
    for (const meshes of this.groupMeshes.values()) {
      count += meshes.standMesh.instanceMatrix.count;
    }
    return count;
  }

  get loadedTileCount(): number {
    return this.loaded.size;
  }

  /** Registry-driven per-class layer visibility (tree ships default-off). */
  isGroupEnabled(group: CropGroup): boolean {
    return this.groupEnabled.get(group) ?? false;
  }

  setGroupEnabled(group: CropGroup, enabled: boolean): void {
    if (this.disposed) return;
    if (!this.groupEnabled.has(group)) return;
    this.groupEnabled.set(group, enabled);
    const meshes = this.groupMeshes.get(group);
    if (meshes) {
      const visible = enabled && this.enabled;
      meshes.standMesh.visible = visible;
      meshes.markerMesh.visible = visible;
      meshes.standOutline.visible = visible;
    }
    if (enabled) {
      this.standsDirty = true;
      this.markersDirty = true;
      this.scheduleRefill();
    }
    this.onVisualChange?.();
  }

  setTerrainScale(scale: number): void {
    this.terrainScale = THREE.MathUtils.clamp(scale, 5, 15);
    this.markAllDirty();
  }

  /**
   * Unified ground lift for both placement paths (stands + markers), world
   * metres: 0.5 m at the default 8x terrain scale, proportional otherwise.
   * See GROUND_LIFT_AT_SCALE_8_M for the flicker rationale.
   */
  private groundLift(): number {
    return GROUND_LIFT_AT_SCALE_8_M * (this.terrainScale / 8);
  }

  async load(baseUrl = "./data/wagga-2021/instances", lowPower = false): Promise<void> {
    if (this.disposed) return;
    const loadGeneration = ++this.manifestGeneration;
    const response = await fetch(`${baseUrl}/manifest.json`);
    if (!response.ok) throw new Error(`instances manifest ${response.status}`);
    const manifest = (await response.json()) as InstanceManifest;
    if (this.disposed || loadGeneration !== this.manifestGeneration) return;

    // A profile transition that occurred while the manifest was in flight wins.
    if (!this.profileExplicitlySet) this.lowPower = lowPower;
    const nextModels = buildCropModels(this.lowPower, false);
    if (this.disposed || loadGeneration !== this.manifestGeneration) {
      nextModels.dispose();
      return;
    }
    const previousModels = this.models;
    this.tileGeneration++;
    this.cancelQueuedAndPending();
    this.loaded.clear();
    this.baseUrl = baseUrl;
    this.models = nextModels;
    this.manifest = manifest;
    previousModels?.dispose();
    this.rebuildGroupMeshes();

    // Queue tiles inside the current view window (nearest first). The window
    // is recalculated from camera altitude/target on enable and on movement;
    // at overview it covers the whole AOI, while zoomed-in views load only
    // the local tiles.
    this.tileSizeM = manifest.tileSizeM ?? 1000;
    this.windowRadius = Number.NaN;
    this.requeueMissingTiles();
    this.pumpQueue();
    this.markAllDirty();
  }

  /** Queue missing tiles inside the current focus window, nearest first. */
  private requeueMissingTiles(): void {
    if (!this.manifest || this.disposed) return;
    const center = this.focusCenter();
    const radius = this.currentFocusRadius() * FOCUS_KEEP_FACTOR;
    for (const [key, entry] of Object.entries(this.manifest.tiles)) {
      if (this.loaded.has(key) || this.pending.has(key) || this.queued.has(key)) continue;
      if (!MAP_LAYER_GROUPS.includes(key.split("/")[0] as CropGroup)) continue;
      const bounds = tileEntryBounds(entry, this.tileSizeM);
      if (
        distanceToBoundsXZ(bounds.minX, bounds.maxX, bounds.minZ, bounds.maxZ, center.x, center.z) >
        radius
      ) {
        continue;
      }
      this.queued.add(key);
      this.queue.push([key, entry]);
    }
    this.queue.sort(
      (a, b) =>
        tileEntryDistanceToPoint(a[1], this.tileSizeM, center.x, center.z) -
        tileEntryDistanceToPoint(b[1], this.tileSizeM, center.x, center.z),
    );
  }

  private focusCenter(): THREE.Vector3 {
    if (Number.isFinite(this.lastViewTarget.x)) return this.lastViewTarget;
    if (Number.isFinite(this.lastCameraPosition.x)) return this.lastCameraPosition;
    return new THREE.Vector3(0, 0, 0);
  }

  private focusRadiusForAltitude(altitude: number): number {
    return THREE.MathUtils.clamp(
      altitude * FOCUS_RADIUS_FACTOR,
      FOCUS_RADIUS_MIN_M,
      FOCUS_RADIUS_MAX_M,
    );
  }

  private currentFocusRadius(): number {
    const altitude = Number.isFinite(this.lastCameraPosition.y)
      ? this.lastCameraPosition.y
      : 14000;
    return this.focusRadiusForAltitude(altitude);
  }

  /**
   * Keeps loaded/queued tiles inside the view-dependent window and drops
   * tiles beyond the hysteresis margin when zooming in. Called on camera
   * movement; cheap (scans 99 manifest entries + loaded tiles).
   */
  private updateTileWindow(): void {
    if (this.disposed || !this.enabled || !this.manifest || !this.models) return;
    const center = this.focusCenter();
    const radius = this.currentFocusRadius();
    if (
      Number.isFinite(this.windowRadius) &&
      Math.hypot(center.x - this.windowCenter.x, center.z - this.windowCenter.z) < 25 &&
      Math.abs(radius - this.windowRadius) < Math.max(25, radius * 0.02)
    ) {
      return;
    }
    this.windowCenter.copy(center);
    this.windowRadius = radius;
    const keepRadius = radius * FOCUS_KEEP_FACTOR;

    if (this.loaded.size > 4) {
      for (const [key, tile] of [...this.loaded]) {
        const distance = distanceToBoundsXZ(
          tile.minX,
          tile.maxX,
          tile.minZ,
          tile.maxZ,
          center.x,
          center.z,
        );
        if (distance > keepRadius) this.dropTile(key, tile);
      }
    }

    this.queue = this.queue.filter(([key, entry]) => {
      const bounds = tileEntryBounds(entry, this.tileSizeM);
      const keep =
        distanceToBoundsXZ(bounds.minX, bounds.maxX, bounds.minZ, bounds.maxZ, center.x, center.z) <=
        keepRadius;
      if (!keep) this.queued.delete(key);
      return keep;
    });

    for (const [key, controller] of [...this.controllers]) {
      const entry = this.manifest.tiles[key];
      if (!entry) continue;
      const bounds = tileEntryBounds(entry, this.tileSizeM);
      const distance = distanceToBoundsXZ(
        bounds.minX,
        bounds.maxX,
        bounds.minZ,
        bounds.maxZ,
        center.x,
        center.z,
      );
      if (distance > keepRadius) {
        controller.abort();
        this.controllers.delete(key);
      }
    }

    this.requeueMissingTiles();
    this.pumpQueue();
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.enabled = enabled;
    this.root.visible = enabled;
    for (const [group, meshes] of this.groupMeshes) {
      const visible = enabled && (this.groupEnabled.get(group) ?? false);
      meshes.standMesh.visible = visible;
      meshes.markerMesh.visible = visible;
      meshes.standOutline.visible = visible;
    }
    if (!enabled) {
      this.cancelQueuedAndPending();
    } else {
      // Resolve the view window at enable time so a zoomed-in preset loads
      // only its local tiles instead of the full AOI.
      this.windowRadius = Number.NaN;
      this.updateTileWindow();
      this.markAllDirty();
    }
    this.onVisualChange?.();
  }

  setLowPower(lowPower: boolean): void {
    if (this.disposed) return;
    this.profileExplicitlySet = true;
    if (this.lowPower === lowPower) return;
    this.lowPower = lowPower;
    if (!this.models) return;
    this.tileGeneration++;
    this.cancelQueuedAndPending();
    const nextModels = buildCropModels(lowPower, false);
    const previousModels = this.models;
    this.models = nextModels;
    previousModels.dispose();
    this.rebuildGroupMeshes();
    if (this.enabled) {
      this.windowRadius = Number.NaN;
      this.updateTileWindow();
    } else {
      this.requeueMissingTiles();
      this.pumpQueue();
    }
    this.markAllDirty();
    this.onVisualChange?.();
  }

  setDensity(density: number): void {
    this.density = THREE.MathUtils.clamp(density, 0, 1);
    this.markAllDirty();
  }

  /** Far-marker density slider: 1 = base stride, 0 = half the markers. */
  setMarkerDensity(markerDensity: number): void {
    this.markerDensity = THREE.MathUtils.clamp(markerDensity, 0, 1);
    this.markersDirty = true;
    this.scheduleRefill();
  }

  /** Far-marker size slider (multiplier on the altitude-normalised scale). */
  setMarkerSize(markerSize: number): void {
    this.markerSize = THREE.MathUtils.clamp(markerSize, 0.5, 2.5);
    this.markersDirty = true;
    this.scheduleRefill();
  }

  /** Display-only colour salience for the class materials (legend untouched). */
  setColorIntensity(intensity: number): void {
    this.colorIntensity = THREE.MathUtils.clamp(intensity, 0, 1);
    const value = COLOR_INTENSITY_FLOOR + (1 - COLOR_INTENSITY_FLOOR) * this.colorIntensity;
    this.models?.materials.forEach((material) => {
      (material as THREE.MeshLambertMaterial).color.setRGB(value, value, value);
    });
    this.onVisualChange?.();
  }

  setPresentationScale(nearScale: number, farScale = 1): void {
    this.nearScale = THREE.MathUtils.clamp(nearScale, 0.5, 2.5);
    this.farScale = THREE.MathUtils.clamp(farScale, 0.5, 2.5);
    this.standsDirty = true;
    this.markersDirty = true;
    this.scheduleRefill();
  }

  setExaggeration(exaggeration: number): void {
    this.exaggeration = THREE.MathUtils.clamp(exaggeration, 0.25, 10);
    this.standsDirty = true;
    this.scheduleRefill();
  }

  async update(camera: THREE.PerspectiveCamera, viewTarget?: THREE.Vector3): Promise<void> {
    if (!this.manifest || !this.models || this.disposed) return;
    const target = viewTarget ?? this.inferViewTarget(camera);
    const first = !Number.isFinite(this.lastCameraPosition.x);
    const altitudeChanged =
      first ||
      Math.abs(camera.position.y - this.lastCameraPosition.y) > ALTITUDE_REFILL_THRESHOLD_M;
    const moved =
      first ||
      camera.position.distanceTo(this.lastCameraPosition) > POSITION_REFILL_THRESHOLD_M ||
      target.distanceTo(this.lastViewTarget) > POSITION_REFILL_THRESHOLD_M;
    if (moved) {
      this.lastCameraPosition.copy(camera.position);
      this.lastViewTarget.copy(target);
    }
    // Track the view even while the layer is off so enabling it at a
    // zoomed-in preset starts with the local window, not the whole AOI.
    if (!this.enabled) return;
    if (moved || altitudeChanged) this.updateTileWindow();
    this.pumpQueue();
    if (moved) this.standsDirty = true;
    if (altitudeChanged) this.markersDirty = true;
    if (moved || altitudeChanged) {
      // Camera changes are already frame-paced; flush immediately so the
      // current frame uses the new LOD instead of showing a stale one.
      if (this.refillTimer !== null) {
        clearTimeout(this.refillTimer);
        this.refillTimer = null;
      }
      this.flushRefills();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.refillTimer !== null) {
      clearTimeout(this.refillTimer);
      this.refillTimer = null;
    }
    this.manifestGeneration++;
    this.tileGeneration++;
    this.cancelQueuedAndPending();
    this.loaded.clear();
    this.disposeGroupMeshes();
    this.models?.dispose();
    this.outlineMaterial.dispose();
    this.models = null;
    this.manifest = null;
  }

  private inferViewTarget(camera: THREE.PerspectiveCamera): THREE.Vector3 {
    const direction = camera.getWorldDirection(new THREE.Vector3());
    const distance = THREE.MathUtils.clamp(Math.abs(camera.position.y) * 1.5, 250, 9000);
    return camera.position.clone().addScaledVector(direction, distance);
  }

  private tileSizeM = 1000;

  private markAllDirty(): void {
    this.standsDirty = true;
    this.markersDirty = true;
    this.scheduleRefill();
  }

  /**
   * Coalesces refills into one timeout tick. Tile loads and camera changes
   * arrive asynchronously; refilling per tile was O(tiles²) and forced a
   * redraw for every arrival.
   */
  private scheduleRefill(): void {
    if (this.disposed || this.refillTimer !== null) return;
    // Coalesce bursts of tile arrivals in the browser (≈8 updates/s) instead
    // of refilling + redrawing for every one of the 99 tiles. Node tests get
    // an immediate tick so their 30 ms settle window stays deterministic.
    const delayMs = typeof window === "undefined" ? 0 : 400;
    this.refillTimer = setTimeout(() => {
      this.refillTimer = null;
      this.flushRefills();
    }, delayMs);
  }

  private flushRefills(): void {
    if (this.disposed) return;
    const stands = this.standsDirty;
    const markers = this.markersDirty;
    if (!stands && !markers) return;
    this.standsDirty = false;
    this.markersDirty = false;
    if (stands) this.refillStands();
    if (markers) {
      const now = performance.now();
      const interval = typeof window === "undefined" ? 0 : MARKER_REFILL_INTERVAL_MS;
      if (now - this.lastMarkerRefillAt < interval) {
        // Defer: keep the dirty flag and let the trailing timer finish the
        // marker LOD once the frame budget has recovered.
        this.markersDirty = true;
        this.scheduleRefill();
      } else {
        this.refillMarkers();
        this.lastMarkerRefillAt = now;
      }
    }
    this.onVisualChange?.();
  }

  /**
   * Near-range blades: only tiles intersecting the camera's near radius are
   * scanned, and the global budget stops early. Far markers are untouched.
   */
  private refillStands(): void {
    const cam = this.lastCameraPosition;
    if (!this.enabled || !this.models || this.density <= 0 || !Number.isFinite(cam.x)) {
      for (const meshes of this.groupMeshes.values()) {
        meshes.standMesh.count = 0;
        meshes.standOutline.count = 0;
        meshes.standMesh.instanceMatrix.needsUpdate = true;
      }
      this.standCounts.clear();
      return;
    }
    const nearRadius = this.lowPower ? NEAR_RADIUS_LOW_POWER : NEAR_RADIUS_STANDARD;
    const densityStride = Math.max(1, Math.ceil(1 / this.density));
    const bladesByGroup = this.lowPower ? BLADES_PER_RECORD_LOW_POWER : BLADES_PER_RECORD_STANDARD;
    const counts = new Map<CropGroup, number>();
    for (const group of this.groupMeshes.keys()) counts.set(group, 0);
    let remainingNear = this.lowPower ? this.maxNearBladesLowPower : this.maxNearBladesStandard;
    const ordered = [...this.loaded.values()].sort(
      (a, b) => tileCentreDistanceSquared(a, cam) - tileCentreDistanceSquared(b, cam),
    );
    const rejectDistanceSq = (nearRadius + 64) * (nearRadius + 64);
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    for (const tile of ordered) {
      if (remainingNear <= 0) break;
      const meshes = this.groupMeshes.get(tile.group);
      if (!meshes || !meshes.standMesh.visible) continue;
      const dx = cam.x < tile.minX ? tile.minX - cam.x : cam.x > tile.maxX ? cam.x - tile.maxX : 0;
      const dz = cam.z < tile.minZ ? tile.minZ - cam.z : cam.z > tile.maxZ ? cam.z - tile.maxZ : 0;
      if (dx * dx + dz * dz > rejectDistanceSq) continue;
      const bladesPerRecord = bladesByGroup[tile.group];
      const scatter = BLADE_SCATTER_M[tile.group];
      const bladeFootprint = BLADE_FOOTPRINT[tile.group];
      const cap = meshes.standMesh.instanceMatrix.count;
      let standCount = counts.get(tile.group) ?? 0;
      for (let i = 0; i < tile.count && standCount < cap && remainingNear > 0; i += densityStride) {
        const x = tile.records[i * 5] ?? 0;
        const z = tile.records[i * 5 + 1] ?? 0;
        const recordY = tile.records[i * 5 + 2] ?? 0;
        const y = this.terrainHeightSampler?.(x, z) ?? recordY;
        const groundWorldY = y * this.terrainScale;
        const worldDistance = Math.hypot(x - cam.x, groundWorldY - cam.y, z - cam.z);
        if (worldDistance >= nearRadius) continue;
        const rotation = tile.records[i * 5 + 3] ?? 0;
        const recordScale = tile.records[i * 5 + 4] ?? 1;
        for (
          let bladeIndex = 0;
          bladeIndex < bladesPerRecord && standCount < cap && remainingNear > 0;
          bladeIndex++
        ) {
          const phase = stablePhase(i, bladeIndex);
          const radius = scatter * Math.sqrt(stableUnit(i, bladeIndex, 17));
          const px = x + Math.cos(phase) * radius;
          const pz = z + Math.sin(phase) * radius;
          const bladeGround = this.terrainHeightSampler?.(px, pz) ?? y;
          const sizeVariation = 0.8 + stableUnit(i, bladeIndex, 31) * 0.42;
          position.set(px, bladeGround * this.terrainScale + this.groundLift(), pz);
          quaternion.setFromAxisAngle(up, rotation + stablePhase(i, bladeIndex + 5));
          scale.set(
            recordScale * bladeFootprint * sizeVariation * this.nearScale,
            recordScale * this.exaggeration * sizeVariation * this.nearScale,
            recordScale * bladeFootprint * sizeVariation * this.nearScale,
          );
          matrix.compose(position, quaternion, scale);
          meshes.standMesh.setMatrixAt(standCount++, matrix);
          remainingNear--;
        }
      }
      counts.set(tile.group, standCount);
    }

    for (const [group, meshes] of this.groupMeshes) {
      const n = counts.get(group) ?? 0;
      meshes.standMesh.count = n;
      meshes.standOutline.count = n;
      meshes.standMesh.instanceMatrix.needsUpdate = true;
      this.standCounts.set(group, n);
    }
  }

  /**
   * Far clump markers: independent of camera position (baked DTM heights) so
   * horizontal pans/zooms do not rebuild them; only altitude and marker
   * settings trigger this path. Records are stepped by markerStride directly
   * instead of scanning every record.
   */
  private refillMarkers(): void {
    if (!this.enabled || !this.models || this.density <= 0) {
      for (const meshes of this.groupMeshes.values()) {
        meshes.markerMesh.count = 0;
        meshes.markerMesh.instanceMatrix.needsUpdate = true;
      }
      this.markerCounts.clear();
      return;
    }
    const altitude = Number.isFinite(this.lastCameraPosition.y) ? this.lastCameraPosition.y : 14000;
    const densityStride = Math.max(1, Math.ceil(1 / this.density));
    const baseStride = markerStrideForAltitude(altitude);
    const markerStride = Math.round(
      Math.max(
        MIN_MARKER_STRIDE,
        densityStride * baseStride * (this.lowPower ? 3 : 1.5) * (2 - this.markerDensity),
      ),
    );
    const clumps = this.lowPower ? CLUMPS_PER_RECORD_LOW_POWER : CLUMPS_PER_RECORD_STANDARD;
    const focus = this.focusCenter();
    const focusRadius = this.currentFocusRadius();
    const localDense = altitude < LOCAL_DENSE_ALTITUDE;
    const counts = new Map<CropGroup, number>();
    for (const group of this.groupMeshes.keys()) counts.set(group, 0);
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    for (const tile of this.loaded.values()) {
      const meshes = this.groupMeshes.get(tile.group);
      if (!meshes || !meshes.markerMesh.visible) continue;
      const tileDistance = distanceToBoundsXZ(
        tile.minX,
        tile.maxX,
        tile.minZ,
        tile.maxZ,
        focus.x,
        focus.z,
      );
      if (tileDistance > focusRadius * FOCUS_KEEP_FACTOR) continue;
      let stride = markerStride;
      if (tileDistance > focusRadius) {
        stride = markerStride * FRINGE_MARKER_STRIDE_FACTOR;
      } else if (localDense) {
        stride = Math.max(1, Math.round(markerStride * 0.5));
      }
      const geometryHeight = this.models.standHeight.get(tile.group) ?? 1;
      const markerNormalisation = Math.max(1, markerTargetHeightM(altitude) / geometryHeight);
      const scatter = CLUMP_SCATTER_M[tile.group];
      const cap = meshes.markerMesh.instanceMatrix.count;
      let markerCount = counts.get(tile.group) ?? 0;
      for (let i = 0; i < tile.count; i += stride) {
        if (markerCount >= cap) break;
        const x = tile.records[i * 5] ?? 0;
        const z = tile.records[i * 5 + 1] ?? 0;
        const recordY = tile.records[i * 5 + 2] ?? 0;
        const rotation = tile.records[i * 5 + 3] ?? 0;
        const recordScale = tile.records[i * 5 + 4] ?? 1;
        const markerNormalisationBase =
          markerNormalisation * recordScale * this.markerSize * this.farScale;
        for (let clumpIndex = 0; clumpIndex < clumps && markerCount < cap; clumpIndex++) {
          const clumpPhase = stablePhase(i, clumpIndex + 9);
          const clumpRadius = scatter * Math.sqrt(stableUnit(i, clumpIndex, 91));
          const px = x + Math.cos(clumpPhase) * clumpRadius;
          const pz = z + Math.sin(clumpPhase) * clumpRadius;
          const sizeVariation = 0.82 + stableUnit(i, clumpIndex + 3, 53) * 0.36;
          const markerScale = Math.min(
            markerNormalisationBase * sizeVariation,
            MARKER_TARGET_MAX_M / geometryHeight,
          );
          position.set(px, recordY * this.terrainScale + this.groundLift(), pz);
          quaternion.setFromAxisAngle(up, rotation + stablePhase(i, clumpIndex + 13));
          scale.setScalar(markerScale);
          matrix.compose(position, quaternion, scale);
          meshes.markerMesh.setMatrixAt(markerCount++, matrix);
        }
      }
      counts.set(tile.group, markerCount);
    }

    for (const [group, meshes] of this.groupMeshes) {
      const n = counts.get(group) ?? 0;
      meshes.markerMesh.count = n;
      meshes.markerMesh.instanceMatrix.needsUpdate = true;
      // Rendering uses frustumCulled=false (AOI-wide mesh), so bounds are not
      // needed for culling; compute once for tests/debug without paying for
      // a 72k-instance bounding-box pass on every altitude tick.
      if (
        n > 0 &&
        (meshes.markerMesh.boundingBox === null || meshes.markerMesh.boundingBox.isEmpty())
      ) {
        meshes.markerMesh.computeBoundingBox();
      }
      this.markerCounts.set(group, n);
    }
  }

  private pumpQueue(): void {
    while (this.inflight < this.maxInflight && this.queue.length > 0) {
      // Never drain the queue while the layer is off — entries stay parked
      // until re-enable (setEnabled re-pumps).
      if (!this.enabled || this.disposed) break;
      const next = this.queue.shift();
      if (!next) break;
      const [key, entry] = next;
      this.queued.delete(key);
      if (!this.enabled || this.disposed || this.loaded.has(key) || this.pending.has(key)) continue;
      this.pending.add(key);
      this.inflight++;
      const controller = new AbortController();
      this.controllers.set(key, controller);
      const generation = this.tileGeneration;
      void this.loadTile(key, entry, generation, controller.signal)
        .catch((error) => {
          if (!(error instanceof DOMException && error.name === "AbortError")) {
            console.warn("[instances]", key, error);
          }
        })
        .finally(() => {
          this.controllers.delete(key);
          this.pending.delete(key);
          this.inflight--;
          if (!this.disposed && this.enabled) this.pumpQueue();
        });
    }
  }

  private async loadTile(
    key: string,
    entry: TileEntry,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    const response = await fetch(`${this.baseUrl}/${key}`, { signal });
    if (!response.ok) throw new Error(String(response.status));
    const compressed = await response.arrayBuffer();
    if (!this.canInstall(generation, signal)) return;
    const ds = new DecompressionStream("deflate");
    const blob = await new Response(new Blob([compressed]).stream().pipeThrough(ds)).arrayBuffer();
    if (!this.canInstall(generation, signal)) return;
    if (blob.byteLength !== entry.instances * 5 * Float32Array.BYTES_PER_ELEMENT) {
      throw new Error(`invalid instance payload length for ${key}`);
    }
    const records = new Float32Array(blob);
    const group = key.split("/")[0] as CropGroup;
    if (!MAP_LAYER_GROUPS.includes(group)) return;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < entry.instances; i++) {
      const x = records[i * 5] ?? 0;
      const z = records[i * 5 + 1] ?? 0;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    const tile: LoadedInstances = {
      group,
      minX,
      maxX,
      minZ,
      maxZ,
      records,
      count: entry.instances,
    };
    if (!this.canInstall(generation, signal)) return;
    this.loaded.set(key, tile);
    this.standsDirty = true;
    this.markersDirty = true;
    this.scheduleRefill();
  }

  private canInstall(generation: number, signal: AbortSignal): boolean {
    return !this.disposed && this.enabled && !signal.aborted && generation === this.tileGeneration;
  }

  /**
   * One InstancedMesh per crop group (instead of four per 1 km tile) keeps
   * the draw-call count at ~8–12 even with the full AOI enabled. Matrices are
   * packed from slot 0 on every refill; capacities are bounded by the near
   * blade budget / minimum marker stride.
   */
  private rebuildGroupMeshes(): void {
    this.disposeGroupMeshes();
    const models = this.models;
    const manifest = this.manifest;
    if (!models || !manifest) return;
    const totals = new Map<CropGroup, { total: number; tiles: number }>();
    for (const [key, entry] of Object.entries(manifest.tiles)) {
      const group = key.split("/")[0] as CropGroup;
      if (!MAP_LAYER_GROUPS.includes(group)) continue;
      const current = totals.get(group) ?? { total: 0, tiles: 0 };
      current.total += entry.instances;
      current.tiles += 1;
      totals.set(group, current);
    }
    const bladesByGroup = this.lowPower ? BLADES_PER_RECORD_LOW_POWER : BLADES_PER_RECORD_STANDARD;
    const clumps = this.lowPower ? CLUMPS_PER_RECORD_LOW_POWER : CLUMPS_PER_RECORD_STANDARD;
    const minStride = MIN_MARKER_STRIDE * (this.lowPower ? 3 : 1);
    const nearBudget = this.lowPower ? this.maxNearBladesLowPower : this.maxNearBladesStandard;
    for (const group of MAP_LAYER_GROUPS) {
      const info = totals.get(group);
      if (!info || info.total <= 0) continue;
      const standGeometry = models.stand.get(group);
      const markerGeometry = models.marker.get(group);
      const material = models.materials.get(group);
      if (!standGeometry || !markerGeometry || !material) continue;
      const blades = bladesByGroup[group];
      const standCapacity = Math.max(
        1,
        Math.min(info.total * blades, nearBudget + 1024),
      );
      const markerCapacity = Math.max(
        1,
        Math.ceil(info.total / minStride) * clumps + info.tiles * clumps + 16,
      );
      const standMesh = new THREE.InstancedMesh(standGeometry, material, standCapacity);
      const markerMesh = new THREE.InstancedMesh(markerGeometry, material, markerCapacity);
      const standOutline = new THREE.InstancedMesh(
        standGeometry,
        this.outlineMaterial,
        standCapacity,
      );
      standOutline.name = `${group}-stand-crop-outline`;
      standOutline.instanceMatrix = standMesh.instanceMatrix;
      standOutline.scale.setScalar(OUTLINE_SCALE);
      const visible = this.enabled && (this.groupEnabled.get(group) ?? false);
      for (const mesh of [standOutline, standMesh, markerMesh]) {
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.renderOrder = 3;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = false;
        mesh.visible = visible;
      }
      // Outline first so test/code that looks for the first non-outline mesh
      // finds the matching stand mesh sharing its instanceMatrix.
      this.root.add(standOutline, standMesh, markerMesh);
      this.groupMeshes.set(group, { standMesh, markerMesh, standOutline });
      this.standCounts.set(group, 0);
      this.markerCounts.set(group, 0);
    }
  }

  private disposeGroupMeshes(): void {
    for (const meshes of this.groupMeshes.values()) {
      this.root.remove(meshes.standOutline, meshes.standMesh, meshes.markerMesh);
      meshes.standOutline.dispose();
      meshes.standMesh.dispose();
      meshes.markerMesh.dispose();
    }
    this.groupMeshes.clear();
    this.standCounts.clear();
    this.markerCounts.clear();
  }

  private cancelQueuedAndPending(): void {
    this.queue = [];
    this.queued.clear();
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
  }

  private dropTile(key: string, tile: LoadedInstances): void {
    this.loaded.delete(key);
    this.standsDirty = true;
    this.markersDirty = true;
    this.scheduleRefill();
  }
}

function tileCentreDistanceSquared(tile: LoadedInstances, point: THREE.Vector3): number {
  const cx = (tile.minX + tile.maxX) / 2;
  const cz = (tile.minZ + tile.maxZ) / 2;
  return (cx - point.x) * (cx - point.x) + (cz - point.z) * (cz - point.z);
}

function tileEntryBounds(
  entry: TileEntry,
  tileSizeM: number,
): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const minX = entry.tileCol * tileSizeM - 12500;
  const minZ = entry.tileRow * tileSizeM - 12500;
  return { minX, maxX: minX + tileSizeM, minZ, maxZ: minZ + tileSizeM };
}

function tileEntryDistanceToPoint(
  entry: TileEntry,
  tileSizeM: number,
  x: number,
  z: number,
): number {
  const bounds = tileEntryBounds(entry, tileSizeM);
  return distanceToBoundsXZ(bounds.minX, bounds.maxX, bounds.minZ, bounds.maxZ, x, z);
}

function distanceToBoundsXZ(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  x: number,
  z: number,
): number {
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dz = z < minZ ? minZ - z : z > maxZ ? z - maxZ : 0;
  return Math.hypot(dx, dz);
}

function stableUnit(recordIndex: number, bladeIndex: number, salt: number): number {
  let value = (recordIndex + 1) * 0x9e3779b1;
  value ^= (bladeIndex + 1) * 0x85ebca6b;
  value ^= salt * 0xc2b2ae35;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}

function stablePhase(recordIndex: number, bladeIndex: number): number {
  return stableUnit(recordIndex, bladeIndex, 73) * Math.PI * 2;
}
