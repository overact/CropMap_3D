/**
 * Shared type definitions for the Wagga Wagga Crop 3D viewer.
 *
 * These describe the contract between the capability layer, the 3D scene
 * layers and the UI. Data-producing code (raster/field loaders) populates
 * these structures; UI code should only read them.
 */

/** Rendering quality profile requested for the viewer. */
export type RenderProfile = 'AUTO' | 'STANDARD' | 'LOW_POWER';

/** Device profile resolved by the capability detector (never 'AUTO'). */
export type ResolvedProfile = 'STANDARD' | 'LOW_POWER';

/** Top-level viewport mode of the viewer. */
export type BaseViewMode = 'THREE_D' | 'FLAT_MAP';

/** Thematic rendering applied to the classification data. */
export type ClassificationViewMode =
  | 'RAW_CROP_CLASS'
  | 'DISPLAY_CROP_CLASS'
  | 'WORLDCOVER_CLASS'
  | 'FIELD_CLASS'
  | 'CONFIDENCE';

/** Coordinate in the local scene space (metres; origin at the data anchor). */
export interface LocalCoord {
  x: number;
  y: number;
}

/**
 * Result of a point query against the 3D scene (e.g. a cursor pick over a
 * field parcel). Coordinates span the full chain: local scene space →
 * EPSG:7855 map grid → WGS84 lon/lat, plus the thematic attributes of the
 * queried parcel.
 */
export interface CoordQueryResult {
  /** Position in local scene space, in metres. */
  local: LocalCoord;
  /** EPSG:7855 (GDA2020 / MGA zone 55) easting, metres. */
  easting: number;
  /** EPSG:7855 (GDA2020 / MGA zone 55) northing, metres. */
  northing: number;
  /** WGS84 longitude, decimal degrees. */
  lon: number;
  /** WGS84 latitude, decimal degrees. */
  lat: number;
  /** Ground elevation at the query point, metres (AHD). */
  groundElevation: number;
  /** ESA WorldCover 2021 land-cover class code; null outside the raster. */
  worldCoverClass: number | null;
  /** Raw class code exactly as stored in the source crop raster. */
  rawCropClass: number | null;
  /** Harmonised, display-facing crop class label; null when unclassified. */
  displayCropClass: string | null;
  /** Field (parcel)-level class of the containing boundary. */
  fieldClass: string | null;
  /** Classification confidence in [0, 1]; null when unavailable. */
  confidence: number | null;
  /** Year of the classification product this result belongs to. */
  classificationYear: number;
  /** Provenance of the field boundary (e.g. 'dsm-segmentation-v1'). */
  boundarySource: string | null;
  /** Provenance of the classification raster (e.g. 'wagga-2021-crop-v1'). */
  classificationSource: string | null;
  /** Name of the active height preset (e.g. 'NATURAL', 'EXAGGERATED_X2'). */
  heightPreset: string;
  /** How the displayed height was derived (e.g. 'dsm', 'dtm-flat'). */
  heightSource: string | null;
}

/* ------------------------------------------------------------------------- */
/* Data/overlay/UI subsystem additions (see docs/data-formats.md).            */
/* These extend — never replace — the definitions above.                      */
/* ------------------------------------------------------------------------- */

/** View mode of the thematic classification overlay (UI-facing names). */
export type ThematicViewMode = 'cropland' | 'coarse' | 'confidence' | 'raw' | 'display';

/** Base imagery shown under the classification overlay. */
export type OverlayBaseView = 'rgb' | 'rgb_hillshade';

/** One decoded 8-bit thematic texel (packed RGBA8 contract). */
export interface ThematicPixel {
  /** R byte: display crop class id (0..255). */
  displayClass: number;
  /** G byte: WorldCereal confidence 0..100 (0 where no crop info). */
  confidence: number;
  /** B byte: ESA WorldCover 2021 class id. */
  worldCoverClass: number;
  /** A byte: flags. bit0 = raw temporary-crop detection. */
  flags: number;
}

/** CPU-side decoded copy of thematic_2021.png (one pixel = 10 m grid cell). */
export interface ThematicImageData {
  /** RGBA8 bytes, row-major, width*height*4 entries. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Legend row derived from the class table + stats/class_area.json. */
export interface LegendEntry {
  /** Class id; synthetic ids (< 0) are used for ramp/mask pseudo-entries. */
  id: number;
  label: string;
  /** CSS colour (hex or gradient) for the swatch. */
  color: string;
  /** Area in km² from stats (null when stats are unavailable). */
  areaKm2: number | null;
  /** Pixel count from stats (null when unavailable). */
  countPx: number | null;
}

/** Legend payload for the current view mode. */
export interface LegendData {
  mode: ThematicViewMode;
  entries: LegendEntry[];
  /** Optional footnote (e.g. how the A-flag is rendered in 'display' mode). */
  note: string | null;
}

/** Field-polygon feature reduced to the geometry the viewer needs. */
export interface FieldFeatureSummary {
  id: string;
  /** Field/patch class label, when the GeoJSON carries one. */
  fieldClass: string | null;
  /** Majority display class id within the polygon (patch mode), else null. */
  majorityClassId: number | null;
  /** [minE, minN, maxE, maxN] in EPSG:7855 metres. */
  bbox: [number, number, number, number];
}

/**
 * Full inspector result: everything in CoordQueryResult plus the fields the
 * data/overlay/UI subsystem guarantees (heights, flags, verbatim labels).
 */
export interface CoordQueryResultFull extends CoordQueryResult {
  /** Display crop class id straight from the thematic R byte (null off-grid). */
  cropClassId: number | null;
  /** Human label for the WorldCover class (null when off-grid/NoData). */
  worldCoverLabel: string | null;
  /** Raw thematic A flags byte (null off-grid). */
  flags: number | null;
  /** Thematic A flag bit0: raw temporary-crop detection. */
  temporaryCropFlag: boolean | null;
  /** Thematic pixel indices for the query point (null off-grid). */
  pixel: { col: number; row: number } | null;
  /** Key into CROP_HEIGHTS_M for the display class (null = no preset). */
  heightPresetKey: string | null;
  /** Physical preset height in metres (null = no preset for this class). */
  physicalHeightM: number | null;
  /** Crop height exaggeration currently applied in the scene. */
  visualHeightScale: number;
  /** physicalHeightM * visualHeightScale (null = no preset). */
  visualHeightM: number | null;
  /** Verbatim mandatory boundary disclaimer. */
  boundarySourceLabel: string;
  /** Verbatim mandatory height disclaimer. */
  heightSourceLabel: string;
  /** Containing field polygon name/id (null when fields are unavailable). */
  fieldName: string | null;
}
