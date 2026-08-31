/**
 * PickingController: click-picks terrain meshes via raycasting and turns the
 * hit into a full CoordQueryResult through the DataInspector; also provides a
 * throttled hover pick (onHover) for cursor-following UI such as the class
 * tooltip.
 *
 * The terrain meshes are passed in as a THREE.Object3D group (owned by the
 * terrain layer); hit points are converted to local scene coordinates, then
 * easting/northing (inverse of the docs formulas), then WGS84 lon/lat via
 * proj4. Ground elevation prefers the injected terrain sampleHeight callback
 * and falls back to hitY + baseElevation.
 */

import * as THREE from 'three';
import type { CoordQueryResultFull, RenderProfile } from '../types';
import { ORIGIN_E, ORIGIN_N, isInsideAoi } from '../layers/aoi';
import type { DataInspector } from './DataInspector';

export interface PickingControllerOptions {
  /** Object whose Mesh descendants are pickable (the terrain group). */
  terrainGroup: THREE.Object3D;
  camera: THREE.Camera;
  /** Element that receives pointer events (renderer canvas / container). */
  domElement: HTMLElement;
  inspector: DataInspector;
  /** Scene base elevation for the hitY fallback. */
  baseElevation?: number;
  /** Terrain elevation sampler (easting, northing) -> metres AHD. */
  sampleHeight?: (easting: number, northing: number) => number | null;
  /** Max pointer drift (px) between down/up that still counts as a click. */
  clickDriftPx?: number;
  /** Min delay (ms) between hover raycasts (default 50; 0 disables throttling). */
  hoverThrottleMs?: number;
  enabled?: boolean;
}

export type PickListener = (result: CoordQueryResultFull) => void;
export type MissListener = () => void;
/**
 * Immediate-hide listener: fires when hover UI must step aside NOW — a press
 * (drag/click starts), the pointer leaving the canvas, or disabling. A plain
 * hover MISS is deliberately NOT routed here; consumers implement a grace
 * period for those so the tooltip never flickers off between throttled picks.
 */
export type HideListener = () => void;
/**
 * Hover listener: fires at most once per throttle interval while the pointer
 * moves over `domElement`, and with a null result on miss / NoData / leave.
 * `pointer` is only meaningful when `result` is non-null.
 */
export type HoverListener = (
  result: CoordQueryResultFull | null,
  pointer: { clientX: number; clientY: number },
) => void;

export class PickingController {
  private readonly raycaster = new THREE.Raycaster();
  private readonly terrainGroup: THREE.Object3D;
  private readonly camera: THREE.Camera;
  private readonly domElement: HTMLElement;
  private readonly inspector: DataInspector;
  private readonly baseElevation: number;
  private readonly sampleHeight?: (easting: number, northing: number) => number | null;
  private readonly clickDriftPx: number;
  private readonly hoverThrottleMs: number;

  private enabled: boolean;
  private downPos: { x: number; y: number } | null = null;
  private pointerMoved = false;
  private readonly queryListeners = new Set<PickListener>();
  private readonly missListeners = new Set<MissListener>();
  private readonly hoverListeners = new Set<HoverListener>();
  private readonly hideListeners = new Set<HideListener>();
  private lastHoverAt = -Infinity;
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingHover: { x: number; y: number } | null = null;
  private disposed = false;

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.enabled || event.button !== 0) {
      return;
    }
    this.downPos = { x: event.clientX, y: event.clientY };
    this.pointerMoved = false;
    // A press starts a camera drag or a click in either case the hover
    // tooltip must step aside immediately (no grace period).
    this.cancelPendingHover();
    this.emitHover(null, event.clientX, event.clientY);
    this.emitHide();
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (this.downPos) {
      const dx = event.clientX - this.downPos.x;
      const dy = event.clientY - this.downPos.y;
      if (Math.hypot(dx, dy) > 0.5) this.pointerMoved = true;
      return; // dragging: hover stays suspended until the button is released
    }
    if (!this.enabled) return;
    this.requestHover(event.clientX, event.clientY);
  };

  private readonly onPointerLeave = (): void => {
    this.cancelPendingHover();
    this.emitHover(null, -1, -1);
    this.emitHide();
  };

  private readonly onPointerCancel = (): void => {
    this.downPos = null;
    this.pointerMoved = false;
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (!this.enabled || event.button !== 0 || !this.downPos) {
      return;
    }
    const dx = event.clientX - this.downPos.x;
    const dy = event.clientY - this.downPos.y;
    const moved = this.pointerMoved;
    this.downPos = null;
    this.pointerMoved = false;
    if (moved || Math.hypot(dx, dy) > this.clickDriftPx) {
      return; // any deliberate drag belongs to camera controls, not picking
    }
    const result = this.pickAtClientPoint(event.clientX, event.clientY);
    if (result) {
      for (const listener of this.queryListeners) {
        listener(result);
      }
    } else {
      for (const listener of this.missListeners) {
        listener();
      }
    }
  };

  constructor(options: PickingControllerOptions) {
    this.terrainGroup = options.terrainGroup;
    this.camera = options.camera;
    this.domElement = options.domElement;
    this.inspector = options.inspector;
    this.baseElevation = options.baseElevation ?? 0;
    this.sampleHeight = options.sampleHeight;
    this.clickDriftPx = options.clickDriftPx ?? 6;
    this.hoverThrottleMs = options.hoverThrottleMs ?? 50;
    this.enabled = options.enabled ?? true;

    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    this.domElement.addEventListener('pointermove', this.onPointerMove);
    this.domElement.addEventListener('pointerup', this.onPointerUp);
    this.domElement.addEventListener('pointercancel', this.onPointerCancel);
    this.domElement.addEventListener('pointerleave', this.onPointerLeave);
  }

  setEnabled(enabled: boolean): void {
    const wasEnabled = this.enabled;
    this.enabled = enabled;
    if (wasEnabled && !enabled) {
      this.cancelPendingHover();
      this.emitHover(null, -1, -1);
      this.emitHide();
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Crop height exaggeration passthrough for inspector results. */
  setVisualHeightScale(scale: number): void {
    this.inspector.setVisualHeightScale(scale);
  }

  onQuery(listener: PickListener): () => void {
    this.queryListeners.add(listener);
    return () => {
      this.queryListeners.delete(listener);
    };
  }

  onMiss(listener: MissListener): () => void {
    this.missListeners.add(listener);
    return () => {
      this.missListeners.delete(listener);
    };
  }

  /** Subscribes to throttled hover picks; returns the unsubscribe function. */
  onHover(listener: HoverListener): () => void {
    this.hoverListeners.add(listener);
    return () => {
      this.hoverListeners.delete(listener);
    };
  }

  /**
   * Subscribes to immediate-hide signals (press / pointer leave / disable).
   * Miss events intentionally do NOT trigger this — consumers decide how long
   * a miss may persist before the hover UI is hidden (grace period).
   */
  onHide(listener: HideListener): () => void {
    this.hideListeners.add(listener);
    return () => {
      this.hideListeners.delete(listener);
    };
  }

  private emitHide(): void {
    for (const listener of this.hideListeners) {
      listener();
    }
  }

  /**
   * Throttles hover picks to `hoverThrottleMs`. The leading edge raycasts
   * immediately; a trailing timer guarantees the final resting position is
   * picked too even when the last pointermove fell inside the throttle window.
   */
  private requestHover(clientX: number, clientY: number): void {
    if (this.hoverThrottleMs <= 0) {
      this.processHover(clientX, clientY);
      return;
    }
    const elapsed = performance.now() - this.lastHoverAt;
    if (elapsed >= this.hoverThrottleMs) {
      this.cancelPendingHover();
      this.processHover(clientX, clientY);
      return;
    }
    this.pendingHover = { x: clientX, y: clientY };
    if (this.hoverTimer === null) {
      this.hoverTimer = setTimeout(() => {
        this.hoverTimer = null;
        const pending = this.pendingHover;
        this.pendingHover = null;
        if (pending && !this.downPos) {
          this.processHover(pending.x, pending.y);
        }
      }, Math.max(1, Math.ceil(this.hoverThrottleMs - elapsed)));
    }
  }

  private processHover(clientX: number, clientY: number): void {
    this.lastHoverAt = performance.now();
    const result = this.pickAtClientPoint(clientX, clientY);
    this.emitHover(result, clientX, clientY);
  }

  private emitHover(
    result: CoordQueryResultFull | null,
    clientX: number,
    clientY: number,
  ): void {
    for (const listener of this.hoverListeners) {
      listener(result, { clientX, clientY });
    }
  }

  private cancelPendingHover(): void {
    if (this.hoverTimer !== null) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
    }
    this.pendingHover = null;
  }

  /**
   * Programmatic pick (also used by tests / the 2D fallback for parity).
   * ClientX/Y are viewport pixel coordinates over the DOM element.
   */
  pickAtClientPoint(clientX: number, clientY: number): CoordQueryResultFull | null {
    const rect = this.domElement.getBoundingClientRect();
    return this.pickAtNormalized(
      ((clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1,
      -((clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1,
    );
  }

  /**
   * Picks at NDC coordinates (-1..1). Returns the assembled query result or
   * null on miss / out-of-AOI hits.
   */
  pickAtNormalized(ndcX: number, ndcY: number): CoordQueryResultFull | null {
    if (this.disposed || !this.terrainGroup.visible) {
      return null;
    }
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hits = this.raycaster.intersectObject(this.terrainGroup, true);
    const hit = hits.find((h) => h.object instanceof THREE.Mesh && h.object.visible);
    if (!hit) {
      return null;
    }
    return this.hitToResult(hit);
  }

  /** Converts a raycast hit into the full inspector result. */
  hitToResult(hit: THREE.Intersection): CoordQueryResultFull | null {
    // World hit point -> local scene coords of the terrain group (the group
    // sits at the scene origin in the standard setup; worldToLocal keeps this
    // correct even when it is transformed).
    const localPoint = this.terrainGroup.worldToLocal(hit.point.clone());
    const localX = localPoint.x;
    const localZ = localPoint.z;

    // Inverse of the docs scene formulas:
    //   localX = easting - ORIGIN_E ; localZ = -(northing - ORIGIN_N)
    const easting = localX + ORIGIN_E;
    const northing = ORIGIN_N - localZ;
    if (!isInsideAoi(easting, northing)) {
      return null;
    }

    const sampled = this.sampleHeight?.(easting, northing);
    const groundElevation = sampled ?? localPoint.y + this.baseElevation;

    return this.inspector.inspect(easting, northing, {
      local: { x: localX, y: localPoint.y },
      groundElevation,
    });
  }

  /** Keeps the profile-dependent bits of the result coherent. */
  setRenderProfile(_profile: RenderProfile): void {
    // Picking behaviour is profile-independent today; hook kept for parity.
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.cancelPendingHover();
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.domElement.removeEventListener('pointermove', this.onPointerMove);
    this.domElement.removeEventListener('pointerup', this.onPointerUp);
    this.domElement.removeEventListener('pointercancel', this.onPointerCancel);
    this.domElement.removeEventListener('pointerleave', this.onPointerLeave);
    this.queryListeners.clear();
    this.missListeners.clear();
    this.hoverListeners.clear();
    this.hideListeners.clear();
  }
}
