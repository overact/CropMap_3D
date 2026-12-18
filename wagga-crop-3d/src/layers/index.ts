/**
 * createDataLayer(ctx): single entry point that wires the whole data/overlay/
 * UI subsystem and returns it for App integration.
 *
 * Owns: global texture loading, classification view/legend state, the
 * classification overlay material (ready to apply to terrain meshes), the
 * field layer, click + hover picking (point inspector, class tooltip, info
 * column readout), the render-profile manager and the complete UI.
 *
 * Everything degrades gracefully: the stats JSONs, the field GeoJSON and the
 * raw-class texture may all be missing.
 */

import * as THREE from 'three';
import type {
  OverlayBaseView,
  RenderProfile,
  ThematicImageData,
  ThematicViewMode,
} from '../types';
import {
  GlobalTextureManager,
  composeToCanvas,
  createThematicLutTexture,
  makeClassificationOverlayMaterial,
  setOverlayBaseView,
  setOverlayConfidenceModulation,
  setOverlayEnabled,
  setOverlayHillshadeTexture,
  setOverlayOpacity,
  setOverlayRawTexture,
  setOverlayViewMode,
  type ComposeBaseView,
  type ComposeOverlayOptions,
  type OverlayMaterialOptions,
} from './GlobalTextureManager';
import { ClassificationLayer } from './ClassificationLayer';
import { getClassColor, isHoverableDisplayClass } from './aoi';
import { buildClassAreaById, buildFieldAreaById } from './stats';
import { FieldLayer } from './FieldLayer';
import { LayerController } from './LayerController';
import { buildClassLutRgba, classIdToCssColor } from './thematicDecode';
import { FieldIndex } from '../picking/FieldIndex';
import { BoundaryHighlight } from '../picking/BoundaryHighlight';
import {
  floodFillClassPatch,
  mapToCell,
  PATCH_MAX_CELLS,
  PATCH_MAX_RADIUS_CELLS,
  type ClassPatchResult,
} from '../picking/classPatch';
import { DataInspector } from '../picking/DataInspector';
import { PickingController } from '../picking/PickingController';
import {
  RenderProfileManager,
  type ProfileStorage,
} from '../capabilities/RenderProfileManager';
import { mountDataLayerUi, type DataLayerUi } from '../ui/uiRoot';

/* Re-exports: the public surface of the subsystem lives here. */
export { GlobalTextureManager, composeToCanvas, createThematicLutTexture };
export type { ComposeBaseView, ComposeOverlayOptions, OverlayMaterialOptions };
export { makeClassificationOverlayMaterial };
export {
  setOverlayBaseView,
  setOverlayConfidenceModulation,
  setOverlayEnabled,
  setOverlayHillshadeTexture,
  setOverlayOpacity,
  setOverlayRawTexture,
  setOverlayViewMode,
};
export { ClassificationLayer, FieldLayer, LayerController, buildClassLutRgba };
export { buildClassAreaById, buildFieldAreaById };
export { FieldIndex, DataInspector, PickingController, RenderProfileManager };

export interface DataLayerContext {
  /** DOM element for the UI overlay (panels mount here). */
  container: HTMLElement;
  /** Scene the field layer attaches to (optional). */
  scene?: THREE.Scene;
  /** Terrain meshes group for picking + the overlay material target. */
  terrainGroup?: THREE.Object3D;
  /** Active camera (picking). */
  camera?: THREE.Camera;
  /** Pointer-event target for picking (defaults to the container). */
  domElement?: HTMLElement;
  /** Renderer (anisotropy + future perf wiring). */
  renderer?: THREE.WebGLRenderer;
  /** Scene base elevation (terrain manifest). */
  baseElevation?: number;
  /** Terrain elevation sampler (easting, northing) -> metres AHD. */
  sampleHeight?: (easting: number, northing: number) => number | null;
  /** Data base URL; defaults to <BASE_URL>data/wagga-2021/. */
  dataBaseUrl?: string;
  /** Field GeoJSON URL; defaults to <dataBaseUrl>fields/fields_simplified.geojson. */
  fieldsUrl?: string;
  /** Initial UI/material state. */
  initial?: {
    baseView?: OverlayBaseView;
    view?: ThematicViewMode;
    terrainScale?: number;
    cropExaggeration?: number;
    overlayOpacity?: number;
    cropDensity?: number;
    layers?: Partial<
      Record<'terrain' | 'cropClusters' | 'fieldBoundaries', boolean>
    >;
  };
  /** Storage for the render-profile override (defaults to localStorage). */
  storage?: ProfileStorage;
  /** Shared profile manager (created here when omitted). */
  profileManager?: RenderProfileManager;
  /** Called when async visual state (textures/material/fields) changes. */
  onVisualChange?: () => void;
  /** Mount the bottom status bar (default true). */
  statusBar?: boolean;
  /** Thematic year (default 2021). */
  year?: number;
}

export interface DataLayer {
  textures: GlobalTextureManager;
  classification: ClassificationLayer;
  /** Resolves to the ShaderMaterial the terrain meshes should apply. */
  overlayMaterial: Promise<THREE.ShaderMaterial>;
  /** Field index (empty when fields_simplified.geojson is unavailable). */
  fieldIndex: Promise<FieldIndex>;
  fieldLayer: FieldLayer | null;
  /** Null when terrainGroup/camera are missing. */
  picking: PickingController | null;
  /**
   * Hover geometry-boundary highlight (task 5): field polygon outline when the
   * cursor is inside one, otherwise the 10 m grid cell. Null without a scene.
   */
  boundaryHighlight: BoundaryHighlight | null;
  ui: DataLayerUi;
  profileManager: RenderProfileManager;
  layerController: LayerController;
  /** Manual profile override (persists; emits change events). */
  setRenderProfile(profile: RenderProfile): void;
  dispose(): void;
}

/**
 * Wires the subsystem. Returns synchronously; async pieces (textures, stats,
 * fields) arrive through the exposed promises and are bound internally.
 */
export function createDataLayer(ctx: DataLayerContext): DataLayer {
  const year = ctx.year ?? 2021;
  const dataBaseUrl = ctx.dataBaseUrl ?? `${import.meta.env?.BASE_URL ?? '/'}data/wagga-${year}/`;
  const unsubs: Array<() => void> = [];
  const onVisualChange = ctx.onVisualChange ?? (() => undefined);
  let disposed = false;

  const profileManager = ctx.profileManager ?? new RenderProfileManager({ storage: ctx.storage });
  const classification = new ClassificationLayer({
    baseUrl: dataBaseUrl,
    year,
    view: ctx.initial?.view,
    overlayOpacity: ctx.initial?.overlayOpacity,
  });
  const textures = new GlobalTextureManager({
    baseUrl: `${dataBaseUrl}textures/`,
    year,
    anisotropy: ctx.renderer ? ctx.renderer.capabilities.getMaxAnisotropy() : 1,
  });

  const lutRgba = buildClassLutRgba();

  /* --- field layer ---------------------------------------------------------- */
  const layerController = new LayerController();
  const fieldsUrl = ctx.fieldsUrl ?? `${dataBaseUrl}fields/fields_simplified.geojson`;
  // Resolved index for the synchronous hover path (task 5 boundary highlight).
  let fieldIndex: FieldIndex | null = null;
  // Field-polygon areas (km²) from fields/field_attributes.json, joined by
  // field_id. Optional infrastructure: any failure degrades to an empty map
  // and hover falls back to the class-total area.
  let fieldAreaById = new Map<number, number>();
  const fieldAttributesUrl = `${dataBaseUrl}fields/field_attributes.json`;
  let fieldLoadPromise: Promise<FieldIndex> | null = null;
  let fieldLayer: FieldLayer | null = null;
  if (ctx.scene) {
    fieldLayer = new FieldLayer({
      parent: ctx.scene,
      url: fieldsUrl,
      sampleHeight: ctx.sampleHeight,
      baseElevation: ctx.baseElevation,
      lutRgba,
    });
    layerController.add({
      name: 'fields',
      object3D: fieldLayer.object3D,
      setVisible: (v) => fieldLayer?.setVisible(v),
      isVisible: () => fieldLayer?.isVisible() ?? false,
      dispose: () => fieldLayer?.dispose(),
    });
  }

  /* --- inspector (thematic data bound once decoded) ------------------------- */
  // 0-sized placeholder keeps inspect() returning null until data arrives.
  const inspector = new DataInspector({
    thematic: { data: new Uint8ClampedArray(0), width: 0, height: 0 },
    visualHeightScale: ctx.initial?.cropExaggeration ?? 1,
  });
  void textures.thematicImageData.then((image) => {
    inspector.setThematic(image);
    fieldLayer?.setThematicData(image, lutRgba);
  });
  // Field geometry + attributes are optional and the field layer starts
  // hidden, so load them on first use (field toggle, pointer interaction,
  // or explicit `fieldIndex` access) instead of on initial page load.
  const ensureFields = (): Promise<FieldIndex> => {
    if (!fieldLoadPromise) {
      fieldLoadPromise = (async () => {
        const [index, areas] = await Promise.all([
          FieldIndex.fromUrl(fieldsUrl),
          fetch(fieldAttributesUrl)
            .then(async (response) =>
              response.ok
                ? buildFieldAreaById(await response.json())
                : new Map<number, number>(),
            )
            .catch(() => new Map<number, number>()),
        ]);
        if (disposed) {
          return index;
        }
        fieldIndex = index;
        fieldAreaById = areas;
        inspector.setFieldIndex(index);
        if (fieldLayer) {
          fieldLayer.useIndex(index);
          // Patch-mode labels resolve through the layer (majority aggregation).
          inspector.setFieldNameResolver((e, n) => fieldLayer?.getFieldClassAt(e, n) ?? null);
        }
        onVisualChange();
        return index;
      })();
    }
    return fieldLoadPromise;
  };
  // CPU thematic raster for the task-9 flood fill (same decoded bytes the
  // inspector reads; lossless PNG decode keeps A=0 texels intact).
  let thematicImage: ThematicImageData | null = null;
  void textures.thematicImageData.then((image) => {
    thematicImage = image;
  });

  /* --- picking ----------------------------------------------------------------- */
  const domElement = ctx.domElement ?? ctx.container;
  // Warm the optional field data on the first pointer interaction rather
  // than during startup; both listeners are idempotent and one-shot.
  domElement.addEventListener('pointerdown', () => void ensureFields(), { once: true });
  domElement.addEventListener('pointermove', () => void ensureFields(), { once: true });
  let picking: PickingController | null = null;
  if (ctx.terrainGroup && ctx.camera) {
    picking = new PickingController({
      terrainGroup: ctx.terrainGroup,
      camera: ctx.camera,
      domElement,
      inspector,
      baseElevation: ctx.baseElevation,
      sampleHeight: ctx.sampleHeight,
    });
  }

  /* --- hover boundary highlight (task 5) ------------------------------------ */
  // Outlines the field polygon (or 10 m cell fallback) under the cursor; the
  // vertical scale is kept in sync by the app (setVerticalScale on slider).
  // The highlight itself is a WebGL LineSegments — a 0-size DOM anchor with
  // data-testid=boundary-highlight is mounted alongside it and mirrors its
  // visibility so tests/probes can observe it via document.querySelector.
  const boundaryHighlightAnchor =
    typeof document !== 'undefined' ? document.createElement('div') : undefined;
  if (boundaryHighlightAnchor) {
    boundaryHighlightAnchor.className = 'wc-boundary-highlight';
    boundaryHighlightAnchor.setAttribute('data-testid', 'boundary-highlight');
    boundaryHighlightAnchor.setAttribute('aria-hidden', 'true');
    boundaryHighlightAnchor.hidden = true;
    ctx.container.appendChild(boundaryHighlightAnchor);
  }
  const boundaryHighlight = ctx.scene
    ? new BoundaryHighlight({
        parent: ctx.scene,
        sampleHeight: ctx.sampleHeight,
        baseElevation: ctx.baseElevation,
        anchor: boundaryHighlightAnchor,
      })
    : null;

  /* --- UI ------------------------------------------------------------------------ */
  const ui = mountDataLayerUi({
    classification,
    profileManager,
    container: ctx.container,
    statusBar: ctx.statusBar,
    thematicYear: year,
    initial: {
      baseView: ctx.initial?.baseView,
      terrainScale: ctx.initial?.terrainScale,
      cropExaggeration: ctx.initial?.cropExaggeration,
      overlayOpacity: ctx.initial?.overlayOpacity,
      cropDensity: ctx.initial?.cropDensity,
      layers: ctx.initial?.layers,
    },
  });

  /* --- hover tooltip + info-column readout ---------------------------------- */
  // Per-class areas keyed by display-class ID, built straight from the parsed
  // stats/class_area.json (display_class_area_km2) via buildClassAreaById:
  // normalized label join with a positional fallback, immune to label
  // wording/case drift. Refreshed whenever the legend changes (stats arrival,
  // view switch); missing stats degrade to "Area: —".
  let classAreas = new Map<number, number>();
  const refreshClassAreas = (): void => {
    classAreas = buildClassAreaById(classification.getStats());
  };
  refreshClassAreas();
  unsubs.push(classification.on('legendChange', () => refreshClassAreas()));

  // Fix 3 (tooltip flicker): a single throttled hover MISS must not flash the
  // card off — hits update it in place, and it only hides once a miss
  // persists past this grace period. Presses / pointer leave / disable hide
  // immediately via picking.onHide.
  const HOVER_HIDE_GRACE_MS = 120;
  let hoverHideTimer: ReturnType<typeof setTimeout> | null = null;
  const hideHoverUi = (): void => {
    if (hoverHideTimer !== null) {
      clearTimeout(hoverHideTimer);
      hoverHideTimer = null;
    }
    ui.classTooltip.hide();
    ui.info.setHoverClass(null);
    boundaryHighlight?.clear();
  };

  // Task 9: bounded flood fill for the cell fallback. Cached per start cell +
  // class so dwelling inside one patch costs nothing; the fill itself is
  // capped (≤500 cells / 2 km radius) so each recompute is sub-millisecond.
  let patchCache: {
    col: number;
    row: number;
    classId: number;
    patch: ClassPatchResult;
  } | null = null;
  const classPatchAt = (
    easting: number,
    northing: number,
    classId: number,
  ): ClassPatchResult | null => {
    const image = thematicImage;
    if (!image) return null;
    const cell = mapToCell(image, easting, northing);
    if (!cell) return null;
    // The cursor cell must still hold the class the inspector decoded.
    const cellClass = image.data[(cell.row * image.width + cell.col) * 4] ?? 0;
    if (cellClass !== classId) return null;
    if (
      patchCache &&
      patchCache.col === cell.col &&
      patchCache.row === cell.row &&
      patchCache.classId === classId
    ) {
      return patchCache.patch;
    }
    const patch = floodFillClassPatch(image, cell.col, cell.row, {
      maxCells: PATCH_MAX_CELLS,
      maxRadiusCells: PATCH_MAX_RADIUS_CELLS,
    });
    patchCache = patch ? { col: cell.col, row: cell.row, classId, patch } : null;
    return patch;
  };

  if (picking) {
    picking.onQuery((result) => ui.inspector.show(result));
    ui.on('cropExaggeration', (scale) => picking?.setVisualHeightScale(scale));
    // Throttled hover picks (PickingController) drive the floating class
    // tooltip and the info-column readout. Click picking above is untouched.
    // Every displayed class (ids 1..6, 10, 20..23 — see
    // HOVERABLE_DISPLAY_CLASS_IDS) shows the tooltip + readout, non-crop
    // classes included; NoData (id 0), outside-AOI (null result) and
    // reserved ids stay hidden.
    picking.onHover((result, pointer) => {
      const classId = result?.cropClassId ?? null;
      const label = result?.displayCropClass ?? null;
      if (!result || !label || classId === null || !isHoverableDisplayClass(classId)) {
        // Grace period: hide only if the miss persists (no newer hit cancels it).
        if (hoverHideTimer === null) {
          hoverHideTimer = setTimeout(() => {
            hoverHideTimer = null;
            hideHoverUi();
          }, HOVER_HIDE_GRACE_MS);
        }
        return;
      }
      if (hoverHideTimer !== null) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = null;
      }
      // Area semantics: the hovered FIELD polygon's area when the point falls
      // inside one (field_attributes.json area_ha → km², joined by field_id;
      // geojson properties.area_ha as a per-feature fallback); otherwise a
      // bounded flood fill over same-class 10 m cells estimates the connected
      // patch's area (cellCount × 0.0001 km²), falling back to the class's
      // AOI total only when the raster has not decoded yet.
      const feature = fieldIndex?.query(result.easting, result.northing) ?? null;
      const patch = feature ? null : classPatchAt(result.easting, result.northing, classId);
      let areaKm2: number | null;
      let areaLabel: string;
      if (feature) {
        const fieldId = Number(feature.properties.field_id);
        const fromAttributes = Number.isFinite(fieldId) ? fieldAreaById.get(fieldId) : undefined;
        const fromFeature = Number(feature.properties.area_ha);
        areaKm2 =
          fromAttributes ?? (Number.isFinite(fromFeature) ? fromFeature / 100 : null);
        areaLabel = 'Field';
      } else if (patch) {
        // One 10 m cell = 100 m² = 0.0001 km².
        areaKm2 = patch.cellCount * 0.0001;
        areaLabel = 'Class patch';
      } else {
        areaKm2 = classAreas.get(classId) ?? null;
        areaLabel = 'Class total';
      }
      const hover = {
        label,
        color: classIdToCssColor(classId),
        areaKm2,
        areaLabel,
        confidence: result.confidence,
      };
      ui.classTooltip.show(hover, pointer.clientX, pointer.clientY);
      ui.info.setHoverClass(hover);
      // Task 5/9: outline the geometry under the cursor — the AI-derived
      // field polygon when the point falls inside one, else the flood-filled
      // same-class patch (bounded), else the single 10 m cell. The field
      // rings come from the single full-AOI FTW segmentation geojson
      // (FieldIndex holds complete continuous field polygons), never from
      // per-tile rasters, so the outline always traces the whole paddock.
      if (boundaryHighlight) {
        const tint = getClassColor(classId);
        if (feature) {
          boundaryHighlight.showField(feature.rings, tint);
        } else if (patch && patch.edges.length > 0) {
          boundaryHighlight.showPatch(patch.edges, tint);
        } else {
          boundaryHighlight.showCell(result.easting, result.northing, tint);
        }
      }
    });
    picking.onHide(() => hideHoverUi());
  }
  ui.on('toggleFieldBoundaries', (visible) => {
    if (visible) {
      void ensureFields().then(() => {
        if (!disposed) {
          fieldLayer?.setVisible(true);
          onVisualChange();
        }
      });
    } else {
      fieldLayer?.setVisible(false);
      onVisualChange();
    }
  });

  /* --- overlay material ------------------------------------------------------------ */
  let materialBaseView: OverlayBaseView = ctx.initial?.baseView ?? 'rgb';
  let materialView: ThematicViewMode = classification.getOverlayState().view;
  let materialOpacity = classification.getOverlayState().overlayOpacity;

  ui.on('baseView', (view) => {
    materialBaseView = view;
    if (view === 'rgb_hillshade') {
      void textures
        .ensureHillshade()
        .then((hillshade) => {
          void overlayMaterial.then((material) => {
            setOverlayHillshadeTexture(material, hillshade);
            setOverlayBaseView(material, materialBaseView);
            onVisualChange();
          });
        })
        .catch((error) => console.warn('[hillshade]', error));
    } else {
      void overlayMaterial.then((material) => {
        setOverlayBaseView(material, view);
        onVisualChange();
      });
    }
  });
  unsubs.push(
    classification.on('viewChange', (mode) => {
      materialView = mode as ThematicViewMode;
      if (materialView === 'raw') {
        void textures.ensureRaw().then((raw) => {
          if (disposed) return;
          if (raw) {
            inspector.setRaw(raw.image);
            void overlayMaterial.then((material) => {
              setOverlayRawTexture(material, raw.texture);
              setOverlayViewMode(material, materialView);
              onVisualChange();
            });
          } else {
            void overlayMaterial.then((material) => {
              setOverlayViewMode(material, materialView);
              onVisualChange();
            });
          }
        });
      } else {
        void overlayMaterial.then((material) => {
          setOverlayViewMode(material, materialView);
          onVisualChange();
        });
      }
    }),
  );
  unsubs.push(
    classification.on('legendChange', () => {
      materialOpacity = classification.getOverlayState().overlayOpacity;
      void overlayMaterial.then((material) => {
        setOverlayOpacity(material, materialOpacity);
        onVisualChange();
      });
    }),
  );
  unsubs.push(
    classification.on('overlayStateChange', (opacity) => {
      materialOpacity = opacity as number;
      void overlayMaterial.then((material) => {
        setOverlayOpacity(material, opacity as number);
        onVisualChange();
      });
    }),
  );
  unsubs.push(
    classification.on('fieldAggregationChange', (enabled) => {
      fieldLayer?.setPatchMode(enabled as boolean);
    }),
  );
  // class areas / crop-model-enable stats (legend counts); degrade gracefully
  void classification.load().catch((error) => console.error('[classification]', error));

  const overlayMaterial: Promise<THREE.ShaderMaterial> = (async () => {
    // Only RGB + thematic are needed for the default view. Hillshade and raw
    // classes are fetched lazily when the user selects those views.
    const [rgb, thematic] = await Promise.all([textures.rgb, textures.thematic]);
    const material = makeClassificationOverlayMaterial(rgb, thematic, {
      baseView: materialBaseView,
      view: materialView,
      overlayOpacity: materialOpacity,
    });
    if (materialBaseView === 'rgb_hillshade') {
      const hillshade = await textures.ensureHillshade();
      setOverlayHillshadeTexture(material, hillshade);
    }
    if (materialView === 'raw') {
      const raw = await textures.ensureRaw();
      if (raw) {
        inspector.setRaw(raw.image);
        setOverlayRawTexture(material, raw.texture);
      }
    }
    onVisualChange();
    return material;
  })();

  return {
    textures,
    classification,
    overlayMaterial,
    get fieldIndex() {
      return ensureFields();
    },
    fieldLayer,
    picking,
    boundaryHighlight,
    ui,
    profileManager,
    layerController,
    setRenderProfile(profile: RenderProfile) {
      profileManager.setProfile(profile);
    },
    dispose() {
      disposed = true;
      for (const unsub of unsubs) {
        unsub();
      }
      if (hoverHideTimer !== null) {
        clearTimeout(hoverHideTimer);
        hoverHideTimer = null;
      }
      ui.dispose();
      picking?.dispose();
      boundaryHighlight?.dispose();
      layerController.disposeAll();
      textures.dispose();
      void overlayMaterial
        .then((material) => {
          const lut = material.uniforms.uLut?.value as THREE.Texture | undefined;
          lut?.dispose();
          material.dispose();
        })
        .catch(() => undefined);
      classification.dispose();
      profileManager.dispose();
    },
  };
}
