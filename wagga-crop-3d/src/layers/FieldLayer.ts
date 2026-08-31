/**
 * FieldLayer: optional AI-derived field-boundary layer (fields_simplified.geojson).
 *
 * Two render modes:
 *  - Boundaries: draped LineSegments for every polygon ring.
 *  - Patch mode: per-field flat patches coloured by the majority display
 *    class sampled from the thematic raster ("field-patch aggregation").
 *
 * The GeoJSON is optional infrastructure: a 404 or malformed body degrades to
 * an empty layer (load() resolves false), never an exception in the app path.
 *
 * Geometry is emitted in local scene space:
 *   x = easting - ORIGIN_E, z = -(northing - ORIGIN_N), y = elevation - baseElevation
 */

import * as THREE from 'three';
import { ShapeUtils } from 'three';
import type { ThematicImageData } from '../types';
import { AOI, ORIGIN_E, ORIGIN_N, enToLocal } from './aoi';
import { FieldIndex, type FieldFeature } from '../picking/FieldIndex';
import { decodeThematicRgba } from './thematicDecode';

export interface FieldLayerOptions {
  /** Scene/group the layer adds its objects to. */
  parent: THREE.Object3D;
  /** GeoJSON URL; defaults to <BASE_URL>data/wagga-2021/fields/fields_simplified.geojson. */
  url?: string;
  /** Pre-built index (skips the fetch in load()); e.g. shared with the inspector. */
  index?: FieldIndex;
  /** Ground elevation sampler (easting, northing) -> metres AHD; null when unknown. */
  sampleHeight?: (easting: number, northing: number) => number | null;
  /** Scene base elevation (local y = elevation - baseElevation). */
  baseElevation?: number;
  /** Decoded thematic raster for majority-class patch aggregation. */
  thematic?: ThematicImageData | null;
  /** Flat RGBA8 class LUT (256*4) for patch colours. */
  lutRgba?: Uint8Array | null;
  /** Boundary line colour (default near-black). */
  boundaryColor?: number;
}

export const DEFAULT_FIELD_LAYER_URL = `${import.meta.env?.BASE_URL ?? '/'}data/wagga-2021/fields/fields_simplified.geojson`;

const MAJORITY_SAMPLES = 24;

export class FieldLayer {
  /** Group holding boundaries + patch meshes (add to the scene once). */
  readonly object3D: THREE.Group;

  private readonly parent: THREE.Object3D;
  private readonly url: string;
  private readonly sampleHeight?: (easting: number, northing: number) => number | null;
  private readonly baseElevation: number;
  private thematic: ThematicImageData | null;
  private lutRgba: Uint8Array | null;
  private readonly boundaryColor: number;

  private index: FieldIndex;
  private indexInjected: boolean;
  private boundaryLines: THREE.LineSegments | null = null;
  private patchMesh: THREE.Mesh | null = null;
  private patchMajority: Map<string, number> = new Map();
  private visible = true;
  private patchMode = false;
  private loaded = false;
  private disposed = false;

  constructor(options: FieldLayerOptions) {
    this.parent = options.parent;
    this.url = options.url ?? DEFAULT_FIELD_LAYER_URL;
    this.index = options.index ?? FieldIndex.empty();
    this.indexInjected = options.index !== undefined;
    this.sampleHeight = options.sampleHeight;
    this.baseElevation = options.baseElevation ?? 0;
    this.thematic = options.thematic ?? null;
    this.lutRgba = options.lutRgba ?? null;
    this.boundaryColor = options.boundaryColor ?? 0x14181f;

    this.object3D = new THREE.Group();
    this.object3D.name = 'field-layer';
    this.parent.add(this.object3D);
  }

  /**
   * Fetches + indexes the GeoJSON (unless an index was injected). Resolves
   * false when the file is missing (404) or unreadable — the layer then
   * renders nothing.
   */
  async load(): Promise<boolean> {
    if (!this.indexInjected) {
      const index = await FieldIndex.fromUrl(this.url);
      if (this.disposed) {
        return false;
      }
      this.index = index;
    }
    this.loaded = this.index.features.length > 0;
    if (this.loaded) {
      this.buildBoundaries();
    }
    this.object3D.visible = this.visible;
    return this.loaded;
  }

  /** Supplies the decoded thematic raster for patch aggregation (late bind). */
  setThematicData(image: ThematicImageData, lutRgba?: Uint8Array): void {
    this.thematic = image;
    if (lutRgba) {
      this.lutRgba = lutRgba;
    }
    if (this.patchMesh) {
      // Rebuild patches with the new data source.
      this.clearPatchMesh();
      if (this.patchMode && this.loaded) this.buildPatches();
    }
  }

  /**
   * Replaces the index with a shared one (e.g. the single fetch made by
   * createDataLayer, also used by the inspector). Rebuilds boundaries.
   */
  useIndex(index: FieldIndex): void {
    if (this.disposed) {
      return;
    }
    this.index = index;
    this.indexInjected = true;
    this.loaded = index.features.length > 0;
    if (this.loaded) {
      this.buildBoundaries();
    } else {
      this.clearBoundaries();
    }
    this.object3D.visible = this.visible;
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  /** FieldIndex over the loaded polygons (empty when none). */
  getIndex(): FieldIndex {
    return this.index;
  }

  /** Field/patch class label at a map position (null when none contains it). */
  getFieldClassAt(easting: number, northing: number): string | null {
    const feature = this.index.query(easting, northing);
    if (!feature) return null;
    if (feature.fieldClass) return feature.fieldClass;
    const classId = this.patchMajority.get(feature.id);
    return classId === undefined ? null : `Display class ${classId}`;
  }

  /** Containing field feature (null when none). */
  getFieldAt(easting: number, northing: number): FieldFeature | null {
    return this.index.query(easting, northing);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.object3D.visible = visible;
  }

  /** Keeps boundary/patch geometry glued to vertically-scaled terrain. */
  setVerticalScale(scale: number): void {
    this.object3D.scale.y = THREE.MathUtils.clamp(scale, 5, 15);
  }

  isVisible(): boolean {
    return this.object3D.visible;
  }

  /** Toggles patch-mode rendering (flat majority-class polygons). */
  setPatchMode(enabled: boolean): void {
    this.patchMode = enabled;
    if (enabled && this.loaded && !this.patchMesh) {
      this.buildPatches();
    }
    if (this.boundaryLines) {
      this.boundaryLines.visible = !enabled;
    }
    if (this.patchMesh) {
      this.patchMesh.visible = enabled;
    }
  }

  isPatchMode(): boolean {
    return this.patchMode;
  }

  /** Majority display class id per field id (after buildPatches). */
  getMajorityClasses(): ReadonlyMap<string, number> {
    return this.patchMajority;
  }

  /* ---------------------------------------------------------------------- */

  /** Local scene y for an absolute (AHD) elevation sample. */
  private localY(easting: number, northing: number): number {
    const elevation = this.sampleHeight?.(easting, northing) ?? this.baseElevation;
    return (elevation ?? this.baseElevation) - this.baseElevation;
  }

  /** Ring vertices in local scene space (x, z from the map grid transform). */
  private ringToLocal(ring: readonly (readonly [number, number])[]): Array<[number, number]> {
    return ring.map(([e, n]) => {
      const local = enToLocal(e, n);
      return [local.x, local.z] as [number, number];
    });
  }

  private buildBoundaries(): void {
    this.clearBoundaries();

    const positions: number[] = [];
    for (const feature of this.index.features) {
      for (const ring of feature.rings) {
        for (let i = 0; i < ring.length - 1; i += 1) {
          const a = ring[i] as [number, number];
          const b = ring[i + 1] as [number, number];
          const aLocal = enToLocal(a[0], a[1]);
          const bLocal = enToLocal(b[0], b[1]);
          positions.push(
            aLocal.x,
            this.localY(a[0], a[1]) + 0.5,
            aLocal.z,
            bLocal.x,
            this.localY(b[0], b[1]) + 0.5,
            bLocal.z,
          );
        }
      }
    }
    if (positions.length === 0) {
      return;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({
      color: this.boundaryColor,
      transparent: true,
      opacity: 0.9,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.boundaryLines = new THREE.LineSegments(geometry, material);
    this.boundaryLines.name = 'field-boundaries';
    this.boundaryLines.renderOrder = 2;
    this.boundaryLines.visible = this.visible && !this.patchMode;
    this.object3D.add(this.boundaryLines);
  }

  private buildPatches(): void {
    this.clearPatchMesh();
    if (!this.loaded) {
      return;
    }

    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    this.patchMajority = new Map();

    for (const feature of this.index.features) {
      const majority = this.majorityClass(feature);
      this.patchMajority.set(feature.id, majority);
      const rgba = this.lutRgba
        ? [
            this.lutRgba[majority * 4] ?? 0,
            this.lutRgba[majority * 4 + 1] ?? 0,
            this.lutRgba[majority * 4 + 2] ?? 0,
          ]
        : [0x59, 0xc2, 0x6b];

      const outerSrc = dedupRing(feature.rings[0] ?? []);
      if (outerSrc.length < 3) {
        continue;
      }
      const holeSrc = feature.rings.slice(1).map(dedupRing).filter((r) => r.length >= 3);

      const contour = this.ringToLocal(outerSrc).map(([x, z]) => new THREE.Vector2(x, z));
      const holes = holeSrc
        .map((ring) => this.ringToLocal(ring).map(([x, z]) => new THREE.Vector2(x, z)));

      let triangles: Array<[number, number, number]>;
      try {
        triangles = ShapeUtils.triangulateShape(contour, holes) as Array<[number, number, number]>;
      } catch {
        continue;
      }
      if (triangles.length === 0) {
        continue;
      }

      // Patch vertices: contour first, then holes — exactly the merged order
      // triangulateShape indices refer to.
      const sourceVertices = [...outerSrc, ...holeSrc.flat()];
      const flat = this.ringToLocal(sourceVertices);

      for (let i = 0; i < flat.length; i += 1) {
        const [x, z] = flat[i] ?? [0, 0];
        const [easting, northing] = sourceVertices[i] ?? [ORIGIN_E, ORIGIN_N];
        const patchY = this.localY(easting, northing) + 0.4;
        positions.push(x, patchY, z);
        colors.push((rgba[0] ?? 0) / 255, (rgba[1] ?? 0) / 255, (rgba[2] ?? 0) / 255);
      }
      const baseIndex = (positions.length - flat.length * 3) / 3;
      for (const [a, b, c] of triangles) {
        indices.push(baseIndex + a, baseIndex + b, baseIndex + c);
      }
    }

    if (indices.length === 0) {
      return;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    this.patchMesh = new THREE.Mesh(geometry, material);
    this.patchMesh.name = 'field-patches';
    this.patchMesh.renderOrder = 1;
    this.patchMesh.visible = this.visible && this.patchMode;
    this.object3D.add(this.patchMesh);
  }

  /** Majority display class sampled on a coarse grid inside the polygon. */
  private majorityClass(feature: FieldFeature): number {
    if (!this.thematic) {
      return 10; // unresolved cropland fallback
    }
    const [minE, minN, maxE, maxN] = feature.bbox;
    const tally = new Map<number, number>();
    for (let iy = 0; iy <= MAJORITY_SAMPLES; iy += 1) {
      const northing = minN + ((maxN - minN) * iy) / MAJORITY_SAMPLES;
      for (let ix = 0; ix <= MAJORITY_SAMPLES; ix += 1) {
        const easting = minE + ((maxE - minE) * ix) / MAJORITY_SAMPLES;
        const candidate = this.index.query(easting, northing);
        if (candidate?.id !== feature.id) {
          continue;
        }
        // Proportional AOI mapping (native 2500 px == 10 m grid).
        const col = Math.floor(
          ((easting - AOI.west) / (AOI.east - AOI.west)) * this.thematic.width,
        );
        const row = Math.floor(
          ((AOI.north - northing) / (AOI.north - AOI.south)) * this.thematic.height,
        );
        if (col < 0 || row < 0 || col >= this.thematic.width || row >= this.thematic.height) {
          continue;
        }
        const px = decodeThematicRgba(
          this.thematic.data,
          (row * this.thematic.width + col) * 4,
        );
        if (px.displayClass === 0) {
          continue;
        }
        tally.set(px.displayClass, (tally.get(px.displayClass) ?? 0) + 1);
      }
    }
    let best = 10;
    let bestCount = -1;
    for (const [id, count] of tally) {
      if (count > bestCount) {
        best = id;
        bestCount = count;
      }
    }
    return bestCount > 0 ? best : 10;
  }

  private clearBoundaries(): void {
    if (this.boundaryLines) {
      this.boundaryLines.geometry.dispose();
      (this.boundaryLines.material as THREE.Material).dispose();
      this.object3D.remove(this.boundaryLines);
      this.boundaryLines = null;
    }
  }

  private clearPatchMesh(): void {
    if (this.patchMesh) {
      this.patchMesh.geometry.dispose();
      (this.patchMesh.material as THREE.Material).dispose();
      this.object3D.remove(this.patchMesh);
      this.patchMesh = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearBoundaries();
    this.clearPatchMesh();
    this.parent.remove(this.object3D);
  }
}

/** Drops the duplicated closing vertex GeoJSON rings carry. */
function dedupRing(ring: readonly (readonly [number, number])[]): Array<readonly [number, number]> {
  if (ring.length < 2) {
    return [...ring];
  }
  const first = ring[0] as readonly [number, number];
  const last = ring[ring.length - 1] as readonly [number, number];
  if (first[0] === last[0] && first[1] === last[1]) {
    return ring.slice(0, -1) as Array<readonly [number, number]>;
  }
  return [...ring];
}
