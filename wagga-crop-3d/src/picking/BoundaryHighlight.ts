/**
 * BoundaryHighlight: cursor-following geometry outline shown next to the class
 * tooltip while hovering the terrain (task 5).
 *
 *  - Hover point inside an AI-derived field polygon (FieldIndex.query) → the
 *    polygon's rings are outlined.
 *  - Otherwise → the 10 m thematic grid cell under the cursor is outlined
 *    (square from pixelToEn corner transform).
 *
 * Rendering is ONE reusable THREE.LineSegments whose geometry is rebuilt per
 * hover event (previous geometry disposed) — cheap, allocation-bounded, and
 * always cleared on hover leave / NoData / outside-AOI.
 *
 * Depth strategy (task 6c): vertices sit at (elevation − baseElevation) + 0.5
 * in local terrain units inside a group scaled by the live vertical terrain
 * scale — the exact convention of the FieldLayer boundary lines. At the
 * default 8x that places the line 4 m above the ground in world space: enough
 * clearance that the outline never shares depth with the terrain surface at
 * overview distances, where a fixed 0.5 m world lift would z-fight. The
 * material additionally pulls itself forward with polygonOffset(−2, −2) and
 * renders above the field layer (renderOrder 3). Long simplified GeoJSON
 * edges are subdivided (≤25 m steps) and every sub-vertex is height-sampled,
 * so the line hugs rolling terrain instead of cutting through hills.
 */

import * as THREE from 'three';
import { GRID_SIZE_PX, ORIGIN_E, ORIGIN_N, enToPixel, pixelToEn } from '../layers/aoi';

export interface BoundaryHighlightOptions {
  /** Scene object the highlight group is added to. */
  parent: THREE.Object3D;
  /** Ground elevation sampler (easting, northing) -> metres AHD; null-safe. */
  sampleHeight?: (easting: number, northing: number) => number | null;
  /** Scene base elevation (local y = elevation - baseElevation). */
  baseElevation?: number;
  /** Fallback colour when no class tint is supplied (default white). */
  color?: number;
  /** Subdivision step for long ring edges, map metres (default 25). */
  maxEdgeM?: number;
  /**
   * DOM probe anchor (task-5 test surface): the WebGL highlight lives in the
   * scene graph and is invisible to document.querySelector, so the data layer
   * mounts a 0-size div[data-testid=boundary-highlight] and passes it here.
   * Visibility + current mode ('field' | 'cell') are mirrored onto it.
   */
  anchor?: HTMLElement;
}

/** Local-unit ground clearance; world lift = lift × vertical scale. */
const GROUND_LIFT_LOCAL_M = 0.5;
/** How far a class tint is pulled toward white (0 = raw colour, 1 = white). */
const TINT_BRIGHTEN = 0.55;

type Ring = ReadonlyArray<readonly [number, number]>;

export class BoundaryHighlight {
  /** Test hook: `name` + `userData['data-testid']` are both the test id. */
  readonly object: THREE.Group;

  private readonly parent: THREE.Object3D;
  private readonly sampleHeight?: (easting: number, northing: number) => number | null;
  private readonly baseElevation: number;
  private readonly fallbackColor: number;
  private readonly maxEdgeM: number;
  private readonly anchor: HTMLElement | null;
  private readonly line: THREE.LineSegments;
  private readonly material: THREE.LineBasicMaterial;
  private disposed = false;

  constructor(options: BoundaryHighlightOptions) {
    this.parent = options.parent;
    this.sampleHeight = options.sampleHeight;
    this.baseElevation = options.baseElevation ?? 0;
    this.fallbackColor = options.color ?? 0xffffff;
    this.maxEdgeM = options.maxEdgeM ?? 25;
    this.anchor = options.anchor ?? null;
    if (this.anchor) {
      // Hidden until the first show; mirrors the WebGL highlight state.
      this.anchor.hidden = true;
      this.anchor.dataset['mode'] = '';
    }

    this.material = new THREE.LineBasicMaterial({
      color: this.fallbackColor,
      transparent: true,
      opacity: 0.95,
      depthTest: true,
      // Pull the line toward the camera so it never ties with the terrain
      // surface in the depth buffer (mirrors FieldLayer boundary lines).
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.line = new THREE.LineSegments(new THREE.BufferGeometry(), this.material);
    this.line.name = 'boundary-highlight';
    this.line.renderOrder = 3; // above field boundaries (2) / patches (1)
    this.line.frustumCulled = false; // geometry is swapped per hover event
    // NOTE: visibility is gated on the GROUP only (this.object.visible).
    // Toggling the child as well left the outline dead: apply() raised the
    // group while this child stayed invisible — the highlight never rendered.

    this.object = new THREE.Group();
    this.object.name = 'boundary-highlight';
    this.object.userData['data-testid'] = 'boundary-highlight';
    this.object.scale.y = 8; // default vertical exaggeration (App initial)
    this.object.visible = false; // hidden until the first hover show()
    this.object.add(this.line);
    this.parent.add(this.object);
  }

  /** Tracks the vertical terrain exaggeration (same clamp as FieldLayer). */
  setVerticalScale(scale: number): void {
    this.object.scale.y = THREE.MathUtils.clamp(scale, 5, 15);
  }

  /** Outlines the rings (outer + holes) of the field under the cursor. */
  showField(rings: ReadonlyArray<Ring>, tint?: number): void {
    if (this.disposed) return;
    const positions: number[] = [];
    for (const ring of rings) {
      if (ring.length < 3) continue;
      this.pushRingSegments(ring, positions);
    }
    this.apply(positions, tint, 'field');
  }

  /** Falls back to outlining the 10 m thematic grid cell under the cursor. */
  showCell(easting: number, northing: number, tint?: number): void {
    if (this.disposed) return;
    const pixel = enToPixel(easting, northing);
    const col = Math.min(Math.max(Math.floor(pixel.col), 0), GRID_SIZE_PX - 1);
    const row = Math.min(Math.max(Math.floor(pixel.row), 0), GRID_SIZE_PX - 1);
    const c0 = pixelToEn(col, row);
    const c1 = pixelToEn(col + 1, row);
    const c2 = pixelToEn(col + 1, row + 1);
    const c3 = pixelToEn(col, row + 1);
    const square: Ring = [
      [c0.easting, c0.northing],
      [c1.easting, c1.northing],
      [c2.easting, c2.northing],
      [c3.easting, c3.northing],
    ];
    const positions: number[] = [];
    this.pushRingSegments(square, positions);
    this.apply(positions, tint, 'cell');
  }

  /**
   * Outlines a flood-filled class patch (task 9): `edges` are exposed cell
   * boundaries [e0, n0, e1, n1] from floodFillClassPatch, already 10 m steps,
   * so each endpoint is height-sampled directly (no subdivision needed) and
   * the outline follows the raster's native 10 m stairstep 1:1.
   */
  showPatch(
    edges: ReadonlyArray<readonly [number, number, number, number]>,
    tint?: number,
  ): void {
    if (this.disposed) return;
    const positions: number[] = [];
    for (const [e0, n0, e1, n1] of edges) {
      const a = this.vertex([e0, n0]);
      const b = this.vertex([e1, n1]);
      positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
    this.apply(positions, tint, 'patch');
  }

  /** Hides the outline (pointer left / NoData / outside AOI). */
  clear(): void {
    if (this.disposed) return;
    this.object.visible = false;
    this.syncAnchor(false, '');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.line.geometry.dispose();
    this.material.dispose();
    this.parent.remove(this.object);
    this.anchor?.remove();
  }

  /** Mirrors the WebGL highlight state onto the DOM probe anchor. */
  private syncAnchor(visible: boolean, mode: 'field' | 'cell' | 'patch' | ''): void {
    if (!this.anchor) return;
    this.anchor.hidden = !visible;
    this.anchor.dataset['mode'] = mode;
  }

  /* ---------------------------------------------------------------------- */

  /** Local scene y (unscaled) for an absolute AHD elevation sample. */
  private localY(easting: number, northing: number): number {
    const elevation = this.sampleHeight?.(easting, northing) ?? this.baseElevation;
    return (elevation ?? this.baseElevation) - this.baseElevation + GROUND_LIFT_LOCAL_M;
  }

  /**
   * Emits one closed ring as LineSegments pairs, subdividing edges so every
   * sub-vertex can follow the terrain height (simplified rings have long
   * straight edges that would otherwise tunnel through hills).
   */
  private pushRingSegments(ring: Ring, positions: number[]): void {
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i] as readonly [number, number];
      const b = ring[(i + 1) % ring.length] as readonly [number, number];
      const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.min(Math.ceil(dist / this.maxEdgeM), 250));
      let prev = this.vertex(a);
      for (let s = 1; s <= steps; s += 1) {
        const t = s / steps;
        const e = a[0] + (b[0] - a[0]) * t;
        const n = a[1] + (b[1] - a[1]) * t;
        const next = this.vertex([e, n]);
        positions.push(prev[0], prev[1], prev[2], next[0], next[1], next[2]);
        prev = next;
      }
    }
  }

  /** Local-scene vertex (x, y, z) for a map point (docs scene transform). */
  private vertex(point: readonly [number, number]): [number, number, number] {
    const x = point[0] - ORIGIN_E;
    const z = -(point[1] - ORIGIN_N);
    return [x, this.localY(point[0], point[1]), z];
  }

  private apply(
    positions: number[],
    tint?: number,
    mode: 'field' | 'cell' | 'patch' = 'cell',
  ): void {
    if (this.disposed) return;
    const old = this.line.geometry;
    if (positions.length === 0) {
      this.object.visible = false;
      this.syncAnchor(false, '');
      return;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.line.geometry = geometry;
    old.dispose();
    // Brightened class tint keeps the class identity; white when untinted.
    this.material.color.set(tint ?? this.fallbackColor);
    if (tint !== undefined) {
      this.material.color.lerp(new THREE.Color(0xffffff), TINT_BRIGHTEN);
    }
    this.object.visible = true;
    this.syncAnchor(true, mode);
  }
}
