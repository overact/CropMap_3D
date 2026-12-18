/**
 * TerrainTileManager: tile fetch/build orchestration, priority queue, worker
 * plumbing, LRU caching, the overview-block -> children LOD state machine and
 * height sampling (goal doc section 15).
 *
 * Auto mode (`update(camera, profile)`):
 *  - All 25 overview blocks (5 km, 40 m grid) are the always-present base.
 *  - Below 4.5 km to a block its 25 child 1 km tiles start loading; the
 *    overview block is hidden only once ALL 25 children are ready; children
 *    are unloaded again above 5.5 km (hysteresis band 4.5-5.5 km).
 *  - Child LOD per tile by distance/altitude (lod.ts); LOW_POWER never
 *    requests lod05.
 *  - Pending requests are sorted by distance to the camera and dispatched
 *    with a concurrency cap; requests whose `want()` predicate turned stale
 *    are dropped at dispatch time.
 */
import * as THREE from 'three';
import type { RenderProfile } from '../types';
import { parseTileGrid, tileMetadata } from './manifest';
import type { TerrainManifest } from './manifest';
import {
  distanceToBox2D,
  selectChildLod,
  shouldRequestChildren,
  shouldUnloadChildren,
  tileBox2D,
} from './lod';
import type { Box2D } from './lod';
import { sampleHeightGrid } from './meshBuilder';
import { TerrainCache } from './TerrainCache';
import {
  LEVEL_NAMES,
  TERRAIN_THRESHOLDS,
  isChildLevel,
  levelNameFor,
} from './TerrainBackend';
import type {
  LevelName,
  MeshPayload,
  TerrainWorkerBuildRequest,
  TerrainWorkerResponse,
  WorkerFactory,
} from './TerrainBackend';

export interface TerrainTileManagerOptions {
  /** Parsed (zod-validated) manifest. */
  manifest: TerrainManifest;
  /** Creates the tile-mesh worker (real Worker or test fake). */
  workerFactory: WorkerFactory;
  /** URL of terrain_manifest.json; tile URLs are derived from its directory. */
  manifestUrl: string;
  /** Fetch implementation (defaults to globalThis.fetch). */
  fetchImpl?: typeof fetch;
  /** LRU byte budget (default 256 MB). */
  budgetBytes?: number;
  /** Max concurrent tile requests (default 6). */
  concurrency?: number;
  /** Sticky LOW_POWER fallback when update() receives no profile. */
  lowPower?: boolean;
  /** Shared terrain material; defaults to a MeshStandardMaterial. */
  material?: THREE.Material;
  /** Called once for every tile mesh right after creation (material wiring). */
  onMeshCreated?: (mesh: THREE.Mesh) => void;
  /** Load-error sink (queue keeps going; failed tiles are not retried automatically). */
  onLoadError?: (error: Error) => void;
}

interface QueueItem {
  key: string;
  level: LevelName;
  row: number;
  col: number;
  priority: number;
  want: () => boolean;
  resolve: (payload: MeshPayload) => void;
  reject: (error: Error) => void;
}

interface LevelInfo {
  name: LevelName;
  rows: number;
  cols: number;
  vertices: number;
  tileSizeM: number;
  step: number;
}

interface BlockState {
  row: number;
  col: number;
  box: Box2D;
  overviewKey: string;
  /** Hysteresis latch: children requested / kept while true. */
  wantChildren: boolean;
  /** All 25 children ready and shown, overview hidden. */
  childrenActive: boolean;
  /** childKey "r:c" -> active child mesh + its level. */
  childMeshes: Map<string, { mesh: THREE.Mesh; level: LevelName }>;
  /** Current per-child LOD selection; stale worker completions must not replace it. */
  desiredChildLods: Map<string, LevelName>;
  /** Cache keys this block caused to load (for explicit unload). */
  loadedChildKeys: Set<string>;
}

export interface BlockStateSnapshot {
  row: number;
  col: number;
  wantChildren: boolean;
  childrenActive: boolean;
  overviewReady: boolean;
  childrenReady: number;
  expectedChildren: number;
  /** Active child LODs keyed by "r:c". */
  childLods: Record<string, LevelName>;
}

export interface TerrainManagerStats {
  queued: number;
  inFlight: number;
  meshes: number;
  cache: { entries: number; bytes: number; budgetBytes: number; evictions: number };
}

export class TerrainTileManager {
  readonly root = new THREE.Group();
  readonly cache: TerrainCache;
  readonly material: THREE.Material;
  readonly manifest: TerrainManifest;
  /**
   * Skirt (edge-wall) material, group 1 of every tile's material array.
   * Visible again (task 8): with the skirts disabled, looking from below the
   * mountains — across LOD20/10 sub-tile seams or the AOI near edge — exposed
   * the terrain underside through the cracks. The skirt hangs skirtDepthFor()
   * below every edge (2% of tile size: 100 m on overview40, 20 m on the 1 km
   * LODs) and plugs those sightlines. App.setTerrainSurfaceMaterial also
   * assigns the classification overlay to this slot, so the walls wear the
   * stretched edge texture instead of the historic flat "black tile walls".
   */
  readonly skirtMaterial: THREE.MeshLambertMaterial;

  private readonly worker: ReturnType<WorkerFactory>;
  private readonly fetchImpl: typeof fetch;
  private readonly concurrency: number;
  private readonly stickyLowPower: boolean;
  private readonly manifestUrl: string;
  private readonly onLoadError?: (error: Error) => void;
  private readonly onMeshCreated?: (mesh: THREE.Mesh) => void;
  private readonly ownsMaterial: boolean;

  private readonly levelInfos = new Map<LevelName, LevelInfo>();
  private readonly blockStates = new Map<string, BlockState>();
  private readonly meshes = new Map<string, THREE.Mesh>();
  /** Payloads backing currently displayed/active meshes (for height sampling). */
  private readonly activePayloads = new Map<string, MeshPayload>();
  private readonly pending = new Map<string, Promise<MeshPayload>>();
  private readonly queue: QueueItem[] = [];
  private readonly failed = new Map<string, Error>();
  private readonly jobResolvers = new Map<number, { resolve: (p: MeshPayload) => void; reject: (e: Error) => void }>();
  private readonly idleWaiters: Array<() => void> = [];
  private startedCount = 0;
  private jobCounter = 0;
  private disposed = false;

  constructor(options: TerrainTileManagerOptions) {
    this.manifest = options.manifest;
    this.manifestUrl = options.manifestUrl;
    this.fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
    this.concurrency = options.concurrency ?? TERRAIN_THRESHOLDS.concurrency;
    this.stickyLowPower = options.lowPower ?? false;
    this.cache = new TerrainCache(options.budgetBytes ?? TERRAIN_THRESHOLDS.budgetBytes);
    this.material =
      options.material ??
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
    this.skirtMaterial = new THREE.MeshLambertMaterial({
      color: 0x4a463b,
      side: THREE.DoubleSide,
      // Task 8: enabled — see the skirtMaterial doc above. FrontSide culling
      // on the surface (overlay ShaderMaterial default) plus these edge walls
      // means the terrain underside can no longer be seen from below.
      visible: true,
    });
    this.ownsMaterial = options.material === undefined;
    this.onLoadError = options.onLoadError;
    this.onMeshCreated = options.onMeshCreated;

    for (const name of LEVEL_NAMES) {
      const level = options.manifest.levels[name];
      if (!level) {
        throw new Error(`manifest is missing level ${name}`);
      }
      const { rows, cols } = parseTileGrid(level.tiles);
      this.levelInfos.set(name, {
        name,
        rows,
        cols,
        vertices: level.vertices,
        tileSizeM: level.tileSizeM,
        step: level.tileSizeM / (level.vertices - 1),
      });
    }

    this.worker = options.workerFactory();
    this.worker.onmessage = (event: MessageEvent<TerrainWorkerResponse>): void => {
      const data = event.data;
      if (!data || typeof data.jobId !== 'number') {
        return;
      }
      const job = this.jobResolvers.get(data.jobId);
      this.jobResolvers.delete(data.jobId);
      if (!job) {
        return;
      }
      if (data.type === 'done') {
        job.resolve(data.payload);
      } else {
        job.reject(new Error(data.message ?? 'terrain worker build failed'));
      }
    };
    this.worker.onerror = (event: ErrorEvent): void => {
      const error = new Error(event?.message || 'terrain worker crashed');
      for (const job of this.jobResolvers.values()) {
        job.reject(error);
      }
      this.jobResolvers.clear();
    };

    this.buildBlockStates();
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /** Loads (or reuses) the payload for one tile: level index 0..3. */
  loadTile(lod: number, row: number, col: number): Promise<MeshPayload> {
    return this.ensureTile(levelNameFor(lod), row, col, { priority: 0 });
  }

  /**
   * Auto-LOD orchestration for one frame. `camera` only needs `.position`
   * in scene-local metres; `profile` toggles LOW_POWER (no lod05).
   */
  update(camera: { position: THREE.Vector3 }, profile?: RenderProfile): void {
    if (this.disposed) {
      return;
    }
    const lowPower = this.stickyLowPower || profile === 'LOW_POWER';
    const cam = camera.position;
    const altitude = cam.y;

    const overview = this.levelInfo('overview40');
    const lod20 = this.levelInfo('lod20');
    const childrenPerBlockAxis = lod20.rows / overview.rows;

    // Overview blocks: distance-ordered base requests (always wanted).
    for (const block of this.orderedBlockStates(cam.x, cam.z)) {
      const d = distanceToBox2D(cam.x, cam.z, block.box);
      if (
        !this.meshes.has(block.overviewKey) &&
        !this.pending.has(block.overviewKey) &&
        !this.failed.has(block.overviewKey)
      ) {
        void this.ensureTile('overview40', block.row, block.col, {
          priority: d,
          want: () => !this.disposed,
        });
      }

      // Children hysteresis.
      if (!block.childrenActive && shouldRequestChildren(d)) {
        block.wantChildren = true;
      }
      if (!block.childrenActive && block.wantChildren && shouldUnloadChildren(d)) {
        // Camera moved on before any child finished loading: revoke the stale
        // in-queue child requests (their want() reads this flag) so overview
        // blocks are not starved behind hundreds of dead child requests.
        block.wantChildren = false;
      }
      if (block.childrenActive && shouldUnloadChildren(d)) {
        this.releaseChildren(block);
        continue;
      }
      if (!block.wantChildren) {
        continue;
      }

      // (Re)select per-child LODs and request the wanted level.
      for (let cr = 0; cr < lod20.rows; cr += 1) {
        for (let cc = 0; cc < lod20.cols; cc += 1) {
          if (
            Math.floor(cr / childrenPerBlockAxis) !== block.row ||
            Math.floor(cc / childrenPerBlockAxis) !== block.col
          ) {
            continue;
          }
          const childKey = `${cr}:${cc}`;
          const active = block.childMeshes.get(childKey);
          const corner = this.tileCorner(lod20.name, cr, cc);
          const childBox = tileBox2D(corner.cornerX, corner.cornerZ, lod20.tileSizeM);
          const cd = distanceToBox2D(cam.x, cam.z, childBox);
          const desired = selectChildLod({
            distanceToTileM: cd,
            cameraAltitudeM: altitude,
            lowPower,
          });
          block.desiredChildLods.set(childKey, desired);
          if (active && active.level === desired) {
            continue;
          }
          const key = this.keyOf(desired, cr, cc);
          const payload = this.cache.get(key);
          if (payload) {
            this.applyChildMesh(block, cr, cc, desired, payload);
            continue;
          }
          if (this.pending.has(key) || this.failed.has(key)) {
            continue;
          }
          void this.ensureTile(desired, cr, cc, {
            priority: cd,
            // Still wanted unless the block was released or the child already
            // runs exactly this level (a newer selection supersedes it).
            want: () => block.wantChildren && block.childMeshes.get(childKey)?.level !== desired,
          });
        }
      }

      this.tryPromote(block);
    }
  }

  /**
   * Bilinear height sample (scene-local metres) from the finest loaded LOD
   * covering the point; undefined when nothing is loaded there.
   */
  sampleHeight(localX: number, localZ: number): number | undefined {
    const aoi = this.manifest.aoi;
    const originE = this.manifest.origin.easting;
    const originN = this.manifest.origin.northing;
    const minX = aoi.west - originE;
    const minZ = -(aoi.north - originN);
    const maxX = aoi.east - originE;
    const maxZ = -(aoi.south - originN);
    if (localX < minX || localX > maxX || localZ < minZ || localZ > maxZ) {
      return undefined;
    }

    // Finest-first over the 1 km child levels.
    for (const level of ['lod05', 'lod10', 'lod20'] as const) {
      const info = this.levelInfo(level);
      const col = this.clampIndex(Math.floor((localX - minX) / info.tileSizeM), info.cols);
      const row = this.clampIndex(Math.floor((localZ - minZ) / info.tileSizeM), info.rows);
      const key = this.keyOf(level, row, col);
      // Prefer the payload backing an active mesh over an arbitrary cached
      // (possibly stale/evicted) entry; fall back to the cache for manually
      // loaded tiles that have no mesh yet.
      const payload = this.activePayloads.get(key) ?? this.cache.get(key);
      if (!payload) {
        continue;
      }
      const corner = this.tileCorner(level, row, col);
      return sampleHeightGrid(
        payload.heights,
        payload.vertices,
        payload.step,
        localX - corner.cornerX,
        localZ - corner.cornerZ,
      );
    }

    // Overview fallback.
    const overview = this.levelInfo('overview40');
    const col = this.clampIndex(Math.floor((localX - minX) / overview.tileSizeM), overview.cols);
    const row = this.clampIndex(Math.floor((localZ - minZ) / overview.tileSizeM), overview.rows);
    const overviewKey = this.keyOf('overview40', row, col);
    const payload = this.activePayloads.get(overviewKey) ?? this.cache.get(overviewKey);
    if (!payload) {
      return undefined;
    }
    const corner = this.tileCorner('overview40', row, col);
    return sampleHeightGrid(
      payload.heights,
      payload.vertices,
      payload.step,
      localX - corner.cornerX,
      localZ - corner.cornerZ,
    );
  }

  /**
   * Manual per-tile mesh accessor used by TerrainBackend.loadBlock.
   * Loads the payload, creates/reuses the mesh and returns it.
   */
  async loadBlockMesh(id: string, lod: number): Promise<THREE.Object3D> {
    const level = levelNameFor(lod);
    const { row, col } = parseBlockId(id);
    const payload = await this.ensureTile(level, row, col, { priority: 0 });
    const key = this.keyOf(level, row, col);
    const existing = this.meshes.get(key);
    if (existing) {
      return existing;
    }
    const mesh = this.createMesh(payload, `${level}/${row}:${col}`);
    this.meshes.set(key, mesh);
    this.activePayloads.set(key, payload);
    this.root.add(mesh);
    return mesh;
  }

  /**
   * Unloads every level's mesh + payload for a block id "row:col" (both the
   * overview and the 1 km grids share the id format; every matching level is
   * unloaded). Overview-block ids additionally reset the child hysteresis
   * state so auto mode can re-request cleanly.
   */
  unloadBlock(id: string): void {
    const { row, col } = parseBlockId(id);
    for (const level of LEVEL_NAMES) {
      const key = this.keyOf(level, row, col);
      const mesh = this.meshes.get(key);
      if (mesh) {
        this.root.remove(mesh);
        mesh.geometry.dispose();
        this.meshes.delete(key);
        this.activePayloads.delete(key);
      }
      this.cache.delete(key);
      this.pending.delete(key);
      this.failed.delete(key);
    }
    const overview = this.levelInfo('overview40');
    if (row < overview.rows && col < overview.cols) {
      const block = this.blockStates.get(`${row}:${col}`);
      if (block) {
        this.releaseChildren(block);
      }
    }
  }

  /** Resolves when no queued and no in-flight requests remain. */
  whenIdle(): Promise<void> {
    if (this.queue.length === 0 && this.startedCount === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  stats(): TerrainManagerStats {
    const cache = this.cache.stats();
    return {
      queued: this.queue.length,
      inFlight: this.startedCount,
      meshes: this.meshes.size,
      cache,
    };
  }

  /** Test/inspection helper: block state snapshot for an overview id "r:c". */
  getBlockState(id: string): BlockStateSnapshot | undefined {
    const block = this.blockStates.get(id);
    if (!block) {
      return undefined;
    }
    const childLods: Record<string, LevelName> = {};
    for (const [childKey, entry] of block.childMeshes) {
      childLods[childKey] = entry.level;
    }
    return {
      row: block.row,
      col: block.col,
      wantChildren: block.wantChildren,
      childrenActive: block.childrenActive,
      overviewReady: this.meshes.has(block.overviewKey),
      childrenReady: block.childMeshes.size,
      expectedChildren: this.expectedChildren(),
      childLods,
    };
  }

  hasMesh(key: string): boolean {
    return this.meshes.has(key);
  }

  /** Clears the failed-tile set so errors can be retried. */
  clearFailures(): void {
    this.failed.clear();
  }

  /** Stops the worker, releases every mesh/geometry and clears the cache. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const item of this.queue.splice(0, this.queue.length)) {
      item.reject(new Error('terrain tile manager disposed'));
    }
    for (const job of this.jobResolvers.values()) {
      job.reject(new Error('terrain tile manager disposed'));
    }
    this.jobResolvers.clear();
    this.pending.clear();
    this.worker.terminate();
    for (const mesh of this.meshes.values()) {
      this.root.remove(mesh);
      mesh.geometry.dispose();
    }
    this.meshes.clear();
    this.activePayloads.clear();
    for (const block of this.blockStates.values()) {
      block.childMeshes.clear();
      block.desiredChildLods.clear();
      block.loadedChildKeys.clear();
    }
    this.blockStates.clear();
    this.cache.clear();
    if (this.ownsMaterial) {
      this.material.dispose();
    }
    this.skirtMaterial.dispose();
    for (const waiter of this.idleWaiters.splice(0, this.idleWaiters.length)) {
      waiter();
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private levelInfo(name: LevelName): LevelInfo {
    const info = this.levelInfos.get(name);
    if (!info) {
      throw new Error(`missing level info for ${name}`);
    }
    return info;
  }

  private keyOf(level: LevelName, row: number, col: number): string {
    return `${level}/${row}:${col}`;
  }

  private expectedChildren(): number {
    const overview = this.levelInfo('overview40');
    const lod20 = this.levelInfo('lod20');
    return (lod20.rows / overview.rows) * (lod20.cols / overview.cols);
  }

  private clampIndex(value: number, count: number): number {
    return Math.min(Math.max(value, 0), count - 1);
  }

  private tileCorner(level: LevelName, row: number, col: number): {
    west: number;
    north: number;
    cornerX: number;
    cornerZ: number;
  } {
    const info = this.levelInfo(level);
    const aoi = this.manifest.aoi;
    const originE = this.manifest.origin.easting;
    const originN = this.manifest.origin.northing;
    const west = aoi.west + col * info.tileSizeM;
    const north = aoi.north - row * info.tileSizeM;
    return { west, north, cornerX: west - originE, cornerZ: -(north - originN) };
  }

  private tileUrl(level: LevelName, row: number, col: number): string {
    const file =
      level === 'overview40'
        ? `block_${row}_${col}.bin.zlib`
        : `tile_${row}_${col}.bin.zlib`;
    const base = this.manifestUrl.replace(/[^/]*$/, '');
    return `${base}${level}/${file}`;
  }

  private buildBlockStates(): void {
    const overview = this.levelInfo('overview40');
    const aoi = this.manifest.aoi;
    const originE = this.manifest.origin.easting;
    const originN = this.manifest.origin.northing;
    for (let r = 0; r < overview.rows; r += 1) {
      for (let c = 0; c < overview.cols; c += 1) {
        const west = aoi.west + c * overview.tileSizeM;
        const north = aoi.north - r * overview.tileSizeM;
        const cornerX = west - originE;
        const cornerZ = -(north - originN);
        this.blockStates.set(`${r}:${c}`, {
          row: r,
          col: c,
          box: tileBox2D(cornerX, cornerZ, overview.tileSizeM),
          overviewKey: this.keyOf('overview40', r, c),
          wantChildren: false,
          childrenActive: false,
          childMeshes: new Map(),
          desiredChildLods: new Map(),
          loadedChildKeys: new Set(),
        });
      }
    }
  }

  private orderedBlockStates(camX: number, camZ: number): BlockState[] {
    return [...this.blockStates.values()]
      .map((block) => ({ block, d: distanceToBox2D(camX, camZ, block.box) }))
      .sort((a, b) => a.d - b.d)
      .map((entry) => entry.block);
  }

  private ensureTile(
    level: LevelName,
    row: number,
    col: number,
    opts: { priority: number; want?: () => boolean },
  ): Promise<MeshPayload> {
    const key = this.keyOf(level, row, col);
    const cached = this.cache.get(key);
    if (cached) {
      return Promise.resolve(cached);
    }
    if (this.disposed) {
      return Promise.reject(new Error('terrain tile manager disposed'));
    }
    const existing = this.pending.get(key);
    if (existing) {
      return existing;
    }
    const knownFailure = this.failed.get(key);
    if (knownFailure) {
      return Promise.reject(knownFailure);
    }
    const item: QueueItem = {
      key,
      level,
      row,
      col,
      priority: opts.priority,
      want: opts.want ?? (() => !this.disposed),
      resolve: () => undefined,
      reject: () => undefined,
    };
    const promise = new Promise<MeshPayload>((resolve, reject) => {
      item.resolve = resolve;
      item.reject = reject;
    });
    // Internal ownership of rejections: awaiters still observe them, but the
    // auto mode's fire-and-forget calls never become "unhandled rejections".
    promise.catch(() => undefined);
    this.pending.set(key, promise);
    this.queue.push(item);
    this.pump();
    return promise;
  }

  private pump(): void {
    if (this.disposed) {
      return;
    }
    this.queue.sort((a, b) => a.priority - b.priority);
    while (this.startedCount < this.concurrency && this.queue.length > 0) {
      const item = this.queue.shift();
      if (!item) {
        break;
      }
      if (!item.want()) {
        // Dropped before dispatch: settle the shared promise and clear the
        // dedup entry so the tile can be requested again later.
        this.pending.delete(item.key);
        item.reject(new Error(`tile request dropped: ${item.key}`));
        continue;
      }
      this.startedCount += 1;
      void this.startItem(item).finally(() => {
        this.startedCount -= 1;
        this.pending.delete(item.key);
        this.pump();
      });
    }
    if (this.queue.length === 0 && this.startedCount === 0) {
      this.flushIdleWaiters();
    }
  }

  private flushIdleWaiters(): void {
    const waiters = this.idleWaiters.splice(0, this.idleWaiters.length);
    for (const waiter of waiters) {
      waiter();
    }
  }

  private async startItem(item: QueueItem): Promise<void> {
    try {
      const payload = await this.fetchAndBuild(item);
      if (this.disposed) {
        return;
      }
      this.cache.set(item.key, payload);
      this.failed.delete(item.key);
      item.resolve(payload);
      this.onPayloadReady(item.level, item.row, item.col, payload);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (!this.disposed) {
        this.failed.set(item.key, error);
        this.onLoadError?.(error);
      }
      item.reject(error);
    }
  }

  private async fetchAndBuild(item: QueueItem): Promise<MeshPayload> {
    const meta = tileMetadata(this.manifest, item.level, item.row, item.col);
    if (!meta) {
      throw new Error(`manifest has no quantisation metadata for ${item.key}`);
    }
    const info = this.levelInfo(item.level);
    const url = this.tileUrl(item.level, item.row, item.col);
    const response = await this.fetchImpl(url);
    if (!response.ok) {
      throw new Error(`tile fetch failed (${response.status}) for ${url}`);
    }
    const buffer = await response.arrayBuffer();

    const jobId = ++this.jobCounter;
    const aoi = this.manifest.aoi;
    const corner = this.tileCorner(item.level, item.row, item.col);
    const request: TerrainWorkerBuildRequest = {
      type: 'build',
      jobId,
      level: item.level,
      row: item.row,
      col: item.col,
      vertices: info.vertices,
      tileSizeM: info.tileSizeM,
      west: corner.west,
      north: corner.north,
      originE: this.manifest.origin.easting,
      originN: this.manifest.origin.northing,
      baseElevation: this.manifest.baseElevation,
      aoi: { west: aoi.west, south: aoi.south, east: aoi.east, north: aoi.north },
      elevationScale: meta.elevationScale,
      elevationOffset: meta.elevationOffset,
      encoding: meta.encoding ?? 'raw',
      buffer,
    };
    return new Promise<MeshPayload>((resolve, reject) => {
      this.jobResolvers.set(jobId, { resolve, reject });
      try {
        this.worker.postMessage(request, [buffer]);
      } catch (err) {
        this.jobResolvers.delete(jobId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private createMesh(payload: MeshPayload, name: string): THREE.Mesh {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(payload.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(payload.normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(payload.uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(payload.indices, 1));
    const surfaceIndexCount = 6 * (payload.vertices - 1) * (payload.vertices - 1);
    geometry.clearGroups();
    geometry.addGroup(0, surfaceIndexCount, 0);
    geometry.addGroup(surfaceIndexCount, payload.indices.length - surfaceIndexCount, 1);
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, [this.material, this.skirtMaterial]);
    mesh.position.set(payload.cornerX, 0, payload.cornerZ);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    mesh.name = name;
    this.onMeshCreated?.(mesh);
    return mesh;
  }

  /** Routes a freshly built payload into the auto-mode mesh state machine. */
  private onPayloadReady(level: LevelName, row: number, col: number, payload: MeshPayload): void {
    const key = this.keyOf(level, row, col);
    if (!isChildLevel(level)) {
      if (!this.meshes.has(key)) {
        const mesh = this.createMesh(payload, `overview40/${row}:${col}`);
        this.meshes.set(key, mesh);
        this.activePayloads.set(key, payload);
        this.root.add(mesh);
        const block = this.blockStates.get(`${row}:${col}`);
        mesh.visible = !(block?.childrenActive ?? false);
      }
      return;
    }

    const overview = this.levelInfo('overview40');
    const lod20 = this.levelInfo('lod20');
    const perAxis = lod20.rows / overview.rows;
    const blockRow = Math.floor(row / perAxis);
    const blockCol = Math.floor(col / perAxis);
    const block = this.blockStates.get(`${blockRow}:${blockCol}`);
    if (!block) {
      return;
    }
    block.loadedChildKeys.add(key);
    if (!block.wantChildren) {
      return; // arrived after release: payload stays in the LRU-bounded cache
    }
    const childKey = `${row}:${col}`;
    if (block.desiredChildLods.get(childKey) !== level) {
      return; // stale in-flight completion: cache it, but never activate it
    }
    const active = block.childMeshes.get(childKey);
    if (active && active.level === level) {
      return;
    }
    this.applyChildMesh(block, row, col, level, payload);
    this.tryPromote(block);
  }

  /** Shows (or swaps in) a child mesh; hides the old one and frees its GPU buffers. */
  private applyChildMesh(
    block: BlockState,
    row: number,
    col: number,
    level: LevelName,
    payload: MeshPayload,
  ): void {
    const childKey = `${row}:${col}`;
    const key = this.keyOf(level, row, col);
    const previous = block.childMeshes.get(childKey);
    if (previous) {
      const previousKey = this.keyOf(previous.level, row, col);
      this.root.remove(previous.mesh);
      previous.mesh.geometry.dispose();
      this.meshes.delete(previousKey);
      this.activePayloads.delete(previousKey);
      block.childMeshes.delete(childKey);
    }
    const mesh = this.createMesh(payload, `${level}/${row}:${col}`);
    mesh.visible = block.childrenActive;
    this.meshes.set(key, mesh);
    this.activePayloads.set(key, payload);
    this.root.add(mesh);
    block.childMeshes.set(childKey, { mesh, level });
  }

  private tryPromote(block: BlockState): void {
    if (block.childrenActive || !block.wantChildren) {
      return;
    }
    if (block.childMeshes.size < this.expectedChildren()) {
      return;
    }
    block.childrenActive = true;
    const overviewMesh = this.meshes.get(block.overviewKey);
    if (overviewMesh) {
      overviewMesh.visible = false;
    }
    for (const entry of block.childMeshes.values()) {
      entry.mesh.visible = true;
    }
  }

  private releaseChildren(block: BlockState): void {
    for (const [childKey, entry] of block.childMeshes) {
      this.root.remove(entry.mesh);
      entry.mesh.geometry.dispose();
      const key = `${entry.level}/${childKey}`;
      this.meshes.delete(key);
      this.activePayloads.delete(key);
    }
    for (const key of block.loadedChildKeys) {
      this.cache.delete(key);
      this.meshes.delete(key);
      this.activePayloads.delete(key);
    }
    block.childMeshes.clear();
    block.desiredChildLods.clear();
    block.loadedChildKeys.clear();
    block.childrenActive = false;
    block.wantChildren = false;
    const overviewMesh = this.meshes.get(block.overviewKey);
    if (overviewMesh) {
      overviewMesh.visible = true;
    }
  }
}

/** Parses a block id "row:col"; throws on malformed input. */
export function parseBlockId(id: string): { row: number; col: number } {
  const match = /^(\d+):(\d+)$/.exec(id);
  if (!match) {
    throw new Error(`block id "${id}" must be "row:col" (e.g. "2:3")`);
  }
  return { row: Number(match[1]), col: Number(match[2]) };
}
