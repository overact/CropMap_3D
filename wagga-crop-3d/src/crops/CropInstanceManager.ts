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
  standMesh: THREE.InstancedMesh;
  markerMesh: THREE.InstancedMesh;
  standOutline: THREE.InstancedMesh;
  markerOutline: THREE.InstancedMesh;
  records: Float32Array;
  count: number;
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
 * Altitude-driven marker stride (goal §16 LOD tiers): far views render a dense
 * "field of clumps" — every stride-eligible record scatters
 * CLUMPS_PER_RECORD plant clusters, so cropland reads as crops, not dots.
 * Worst-case visible total stays inside the §20 budget: overview stride 3 ×
 * 4 clumps ≈ 74k (≤80k standard); LOW_POWER stride ×3 × 2 clumps ≈ 13k
 * (≤15k).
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
const CLUMPS_PER_RECORD_STANDARD = 2;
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
    for (const tile of this.loaded.values()) count += tile.standMesh.count + tile.markerMesh.count;
    return count;
  }

  get nearInstanceCount(): number {
    let count = 0;
    for (const tile of this.loaded.values()) count += tile.standMesh.count;
    return count;
  }

  get allocatedNearCapacity(): number {
    let count = 0;
    for (const tile of this.loaded.values()) count += tile.standMesh.instanceMatrix.count;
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
    for (const tile of this.loaded.values()) {
      if (tile.group !== group) continue;
      const visible = enabled && this.enabled;
      tile.standMesh.visible = visible;
      tile.markerMesh.visible = visible;
      tile.standOutline.visible = visible;
      tile.markerOutline.visible = visible;
    }
    this.onVisualChange?.();
  }

  setTerrainScale(scale: number): void {
    this.terrainScale = THREE.MathUtils.clamp(scale, 5, 15);
    this.refillAll();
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
    for (const [key, tile] of this.loaded) this.dropTile(key, tile);
    this.baseUrl = baseUrl;
    this.models = nextModels;
    this.manifest = manifest;
    previousModels?.dispose();

    // Whole-AOI coverage: queue every tile (nearest to the AOI centre first).
    // Far-field records are sparse by construction, so the full payload stays
    // within the §20 transfer budget.
    this.tileSizeM = manifest.tileSizeM ?? 1000;
    this.requeueMissingTiles();
    this.pumpQueue();
  }

  /** Queue every manifest tile that is neither loaded nor in flight. */
  private requeueMissingTiles(): void {
    if (!this.manifest || this.disposed) return;
    for (const [key, entry] of Object.entries(this.manifest.tiles)) {
      if (this.loaded.has(key) || this.pending.has(key) || this.queued.has(key)) continue;
      if (!MAP_LAYER_GROUPS.includes(key.split("/")[0] as CropGroup)) continue;
      this.queued.add(key);
      this.queue.push([key, entry]);
    }
    this.queue.sort(
      (a, b) => tileCentreDistanceSquared(a[1], this.tileSizeM) - tileCentreDistanceSquared(b[1], this.tileSizeM),
    );
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.enabled = enabled;
    this.root.visible = enabled;
    if (!enabled) {
      this.cancelQueuedAndPending();
    } else {
      // Re-queue any tiles the previous off-cycle cancelled (load-all model).
      this.requeueMissingTiles();
      this.pumpQueue();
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
    for (const tile of this.loaded.values()) {
      tile.standMesh.geometry = nextModels.stand.get(tile.group)!;
      tile.markerMesh.geometry = nextModels.marker.get(tile.group)!;
      tile.standOutline.geometry = nextModels.stand.get(tile.group)!;
      tile.markerOutline.geometry = nextModels.stand.get(tile.group)!;
      tile.standMesh.material = nextModels.materials.get(tile.group)!;
      tile.markerMesh.material = nextModels.materials.get(tile.group)!;
    }
    previousModels.dispose();
    this.rebuildLoadedMeshesForProfile();
    this.requeueMissingTiles();
    this.pumpQueue();
    this.refillAll();
    this.onVisualChange?.();
  }

  setDensity(density: number): void {
    this.density = THREE.MathUtils.clamp(density, 0, 1);
    this.refillAll();
  }

  /** Far-marker density slider: 1 = base stride, 0 = half the markers. */
  setMarkerDensity(markerDensity: number): void {
    this.markerDensity = THREE.MathUtils.clamp(markerDensity, 0, 1);
    this.refillAll();
  }

  /** Far-marker size slider (multiplier on the altitude-normalised scale). */
  setMarkerSize(markerSize: number): void {
    this.markerSize = THREE.MathUtils.clamp(markerSize, 0.5, 2.5);
    this.refillAll();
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
    this.refillAll();
  }

  setExaggeration(exaggeration: number): void {
    this.exaggeration = THREE.MathUtils.clamp(exaggeration, 0.25, 10);
    this.refillAll();
  }

  async update(camera: THREE.PerspectiveCamera, viewTarget?: THREE.Vector3): Promise<void> {
    if (!this.enabled || !this.manifest || !this.models || this.disposed) return;
    const target = viewTarget ?? this.inferViewTarget(camera);
    const moved =
      !Number.isFinite(this.lastCameraPosition.x) ||
      camera.position.distanceTo(this.lastCameraPosition) > POSITION_REFILL_THRESHOLD_M ||
      Math.abs(camera.position.y - this.lastCameraPosition.y) > ALTITUDE_REFILL_THRESHOLD_M ||
      target.distanceTo(this.lastViewTarget) > POSITION_REFILL_THRESHOLD_M;
    if (moved) {
      this.lastCameraPosition.copy(camera.position);
      this.lastViewTarget.copy(target);
    }
    this.pumpQueue();
    if (moved) this.refillAll();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.manifestGeneration++;
    this.tileGeneration++;
    this.cancelQueuedAndPending();
    for (const [key, tile] of this.loaded) this.dropTile(key, tile);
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

  private refillAll(): void {
    if (!Number.isFinite(this.lastCameraPosition.x)) return;
    let remainingNear = this.lowPower ? this.maxNearBladesLowPower : this.maxNearBladesStandard;
    const ordered = [...this.loaded.values()].sort((a, b) => {
      const ac = tileCentre(a);
      const bc = tileCentre(b);
      return ac.distanceToSquared(this.lastViewTarget) - bc.distanceToSquared(this.lastViewTarget);
    });
    for (const tile of ordered) remainingNear -= this.refill(tile, remainingNear);
    this.onVisualChange?.();
  }

  private refill(tile: LoadedInstances, nearBudget: number): number {
    if (!this.models || this.density <= 0) {
      tile.standMesh.count = 0;
      tile.markerMesh.count = 0;
      tile.standOutline.count = 0;
      tile.markerOutline.count = 0;
      tile.standMesh.instanceMatrix.needsUpdate = true;
      tile.markerMesh.instanceMatrix.needsUpdate = true;
      this.refreshBounds(tile);
      return 0;
    }
    const densityStride = Math.max(1, Math.ceil(1 / this.density));
    const altitude = this.lastCameraPosition.y;
    const baseStride = markerStrideForAltitude(altitude);
    const markerStride = Math.round(
      Math.max(
        MIN_MARKER_STRIDE,
        densityStride * baseStride * (this.lowPower ? 3 : 1) * (2 - this.markerDensity),
      ),
    );
    const nearRadius = this.lowPower ? NEAR_RADIUS_LOW_POWER : NEAR_RADIUS_STANDARD;
    const bladesPerRecord = (this.lowPower ? BLADES_PER_RECORD_LOW_POWER : BLADES_PER_RECORD_STANDARD)[tile.group];
    const scatter = BLADE_SCATTER_M[tile.group];
    const bladeFootprint = BLADE_FOOTPRINT[tile.group];
    const geometryHeight = this.models.standHeight.get(tile.group) ?? 1;
    const markerNormalisation = Math.max(1, markerTargetHeightM(altitude) / geometryHeight);
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    let standCount = 0;
    let markerCount = 0;

    for (let i = 0; i < tile.count; i += densityStride) {
      const x = tile.records[i * 5] ?? 0;
      const z = tile.records[i * 5 + 1] ?? 0;
      const recordY = tile.records[i * 5 + 2] ?? 0;
      const sampledGround = this.terrainHeightSampler?.(x, z);
      const y = sampledGround ?? recordY;
      const rotation = tile.records[i * 5 + 3] ?? 0;
      const recordScale = tile.records[i * 5 + 4] ?? 1;
      const groundWorldY = y * this.terrainScale;
      const worldDistance = Math.hypot(
        x - this.lastCameraPosition.x,
        groundWorldY - this.lastCameraPosition.y,
        z - this.lastCameraPosition.z,
      );

      if (worldDistance < nearRadius && standCount < nearBudget) {
        for (
          let bladeIndex = 0;
          bladeIndex < bladesPerRecord && standCount < nearBudget;
          bladeIndex++
        ) {
          const phase = stablePhase(i, bladeIndex);
          const radius = scatter * Math.sqrt(stableUnit(i, bladeIndex, 17));
          const px = x + Math.cos(phase) * radius;
          const pz = z + Math.sin(phase) * radius;
          const bladeGround = this.terrainHeightSampler?.(px, pz) ?? y;
          const sizeVariation = 0.8 + stableUnit(i, bladeIndex, 31) * 0.42;
          // Near-range blade stands: same scale-proportional ground lift as
          // the far clump markers below (groundLift / task-6 depth strategy).
          position.set(px, bladeGround * this.terrainScale + this.groundLift(), pz);
          quaternion.setFromAxisAngle(up, rotation + stablePhase(i, bladeIndex + 5));
          scale.set(
            recordScale * bladeFootprint * sizeVariation * this.nearScale,
            recordScale * this.exaggeration * sizeVariation * this.nearScale,
            recordScale * bladeFootprint * sizeVariation * this.nearScale,
          );
          matrix.compose(position, quaternion, scale);
          tile.standMesh.setMatrixAt(standCount++, matrix);
        }
      }
      if (i % markerStride === 0) {
        // "一丛丛庄稼": scatter plant clumps around each record so fields read
        // as a vegetation blanket. Ground uses the baked record elevation
        // (exact DTM sample from data-prep) — no live sampler on this hot
        // path; live sampling only for close-range clumps on slopes.
        const clumps = this.lowPower ? CLUMPS_PER_RECORD_LOW_POWER : CLUMPS_PER_RECORD_STANDARD;
        const scatter = CLUMP_SCATTER_M[tile.group];
        const markerNormalisationBase = markerNormalisation * recordScale * this.markerSize * this.farScale;
        for (let clumpIndex = 0; clumpIndex < clumps; clumpIndex++) {
          if (markerCount >= tile.markerMesh.instanceMatrix.count) break;
          const clumpPhase = stablePhase(i, clumpIndex + 9);
          const clumpRadius = scatter * Math.sqrt(stableUnit(i, clumpIndex, 91));
          const px = x + Math.cos(clumpPhase) * clumpRadius;
          const pz = z + Math.sin(clumpPhase) * clumpRadius;
          const clumpGround =
            worldDistance < 1200 ? (this.terrainHeightSampler?.(px, pz) ?? y) : y;
          const sizeVariation = 0.82 + stableUnit(i, clumpIndex + 3, 53) * 0.36;
          const markerScale = Math.min(
            markerNormalisationBase * sizeVariation,
            MARKER_TARGET_MAX_M / geometryHeight,
          );
          position.set(
            px,
            // Scale-proportional ground lift (unified with the stand path):
            // keeps clumps above the LOD-swapped terrain surface at every
            // exaggeration setting instead of the old fixed 0.06 m.
            clumpGround * this.terrainScale + this.groundLift(),
            pz,
          );
          quaternion.setFromAxisAngle(up, rotation + stablePhase(i, clumpIndex + 13));
          scale.setScalar(markerScale);
          matrix.compose(position, quaternion, scale);
          tile.markerMesh.setMatrixAt(markerCount++, matrix);
        }
      }
    }

    tile.standMesh.count = standCount;
    tile.markerMesh.count = markerCount;
    tile.standOutline.count = standCount;
    tile.markerOutline.count = markerCount;
    tile.standMesh.instanceMatrix.needsUpdate = true;
    tile.markerMesh.instanceMatrix.needsUpdate = true;
    this.refreshBounds(tile);
    return standCount;
  }

  private refreshBounds(tile: LoadedInstances): void {
    for (const mesh of [tile.standMesh, tile.markerMesh, tile.standOutline, tile.markerOutline]) {
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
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
    const models = this.models;
    if (!models) return;
    const standGeometry = models.stand.get(group);
    const markerGeometry = models.marker.get(group);
    const material = models.materials.get(group);
    if (!standGeometry || !markerGeometry || !material) {
      throw new Error(`unknown crop model group ${group}`);
    }

    const bladesPerRecord = (this.lowPower ? BLADES_PER_RECORD_LOW_POWER : BLADES_PER_RECORD_STANDARD)[group];
    const clumps = this.lowPower ? CLUMPS_PER_RECORD_LOW_POWER : CLUMPS_PER_RECORD_STANDARD;
    const markerCapacity = Math.ceil(entry.instances / MIN_MARKER_STRIDE) * clumps + 8;
    const standMesh = new THREE.InstancedMesh(standGeometry, material, entry.instances * bladesPerRecord);
    const markerMesh = new THREE.InstancedMesh(markerGeometry, material, markerCapacity);
    const standOutline = new THREE.InstancedMesh(standGeometry, this.outlineMaterial, entry.instances * bladesPerRecord);
    const markerOutline = new THREE.InstancedMesh(markerGeometry, this.outlineMaterial, markerCapacity);
    standOutline.name = `${group}-stand-crop-outline`;
    markerOutline.name = `${group}-marker-crop-outline`;
    standOutline.instanceMatrix = standMesh.instanceMatrix;
    markerOutline.instanceMatrix = markerMesh.instanceMatrix;
    standOutline.scale.setScalar(OUTLINE_SCALE);
    markerOutline.scale.setScalar(OUTLINE_SCALE);
    const visible = this.enabled && (this.groupEnabled.get(group) ?? false);
    for (const mesh of [standOutline, markerOutline, standMesh, markerMesh]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.renderOrder = 3;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      mesh.visible = visible;
    }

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
      standMesh,
      markerMesh,
      standOutline,
      markerOutline,
      records,
      count: entry.instances,
    };
    if (!this.canInstall(generation, signal)) {
      standMesh.dispose();
      markerMesh.dispose();
      standOutline.dispose();
      markerOutline.dispose();
      return;
    }
    this.root.add(markerOutline, standOutline, markerMesh, standMesh);
    this.loaded.set(key, tile);
    this.refillAll();
    this.onVisualChange?.();
  }

  private canInstall(generation: number, signal: AbortSignal): boolean {
    return !this.disposed && this.enabled && !signal.aborted && generation === this.tileGeneration;
  }

  private rebuildLoadedMeshesForProfile(): void {
    const models = this.models;
    if (!models) return;
    for (const tile of this.loaded.values()) {
      const bladesPerRecord = (this.lowPower ? BLADES_PER_RECORD_LOW_POWER : BLADES_PER_RECORD_STANDARD)[tile.group];
      const clumps = this.lowPower ? CLUMPS_PER_RECORD_LOW_POWER : CLUMPS_PER_RECORD_STANDARD;
      const markerCapacity = Math.ceil(tile.count / MIN_MARKER_STRIDE) * clumps + 8;
      const replacement = new THREE.InstancedMesh(
        models.stand.get(tile.group)!,
        models.materials.get(tile.group)!,
        tile.count * bladesPerRecord,
      );
      replacement.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      replacement.renderOrder = 3;
      replacement.frustumCulled = true;
      const outlineReplacement = new THREE.InstancedMesh(
        models.stand.get(tile.group)!,
        this.outlineMaterial,
        tile.count * bladesPerRecord,
      );
      outlineReplacement.name = `${tile.group}-stand-crop-outline`;
      outlineReplacement.instanceMatrix = replacement.instanceMatrix;
      outlineReplacement.scale.setScalar(OUTLINE_SCALE);
      outlineReplacement.renderOrder = 3;
      outlineReplacement.frustumCulled = true;
      this.root.remove(tile.standMesh, tile.standOutline);
      tile.standMesh.dispose();
      tile.standOutline.dispose();
      tile.standMesh = replacement;
      tile.standOutline = outlineReplacement;
      this.root.add(outlineReplacement, replacement);
    }
  }

  private cancelQueuedAndPending(): void {
    this.queue = [];
    this.queued.clear();
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
  }

  private dropTile(key: string, tile: LoadedInstances): void {
    this.root.remove(tile.standMesh, tile.markerMesh, tile.standOutline, tile.markerOutline);
    tile.standMesh.dispose();
    tile.markerMesh.dispose();
    tile.standOutline.dispose();
    tile.markerOutline.dispose();
    this.loaded.delete(key);
    this.onVisualChange?.();
  }
}

function tileCentre(tile: LoadedInstances): THREE.Vector3 {
  return new THREE.Vector3((tile.minX + tile.maxX) / 2, 0, (tile.minZ + tile.maxZ) / 2);
}

function tileCentreDistanceSquared(entry: TileEntry, tileSizeM: number): number {
  // Rough AOI-centre distance for queue priority only (AOI centre ≈ origin).
  const cx = entry.tileCol * tileSizeM + tileSizeM / 2 - 12500;
  const cz = entry.tileRow * tileSizeM + tileSizeM / 2 - 12500;
  return cx * cx + cz * cz;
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
