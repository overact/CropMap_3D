/**
 * Fixed AOI geometry, scene-coordinate transforms and the class table for the
 * Wagga Wagga 2021 viewer. Single source of truth for every consumer that
 * converts between local scene space, EPSG:7855 map grid and thematic pixels.
 *
 * Contract (docs/data-formats.md):
 *   localX = easting  - ORIGIN_E
 *   localZ = -(northing - ORIGIN_N)          // north -> -Z
 *   localY = elevation - baseElevation
 *   u = (easting - AOI.west) / 25000         // v grows upward (south edge = 0)
 *   v = 1 - (AOI.north - northing) / 25000
 *   pixel col = (easting - AOI.west) / 10    // pixel (0,0) = NW corner
 *   pixel row = (AOI.north - northing) / 10
 */

import proj4 from 'proj4';

/** AOI bounds in EPSG:7855 (GDA2020 / MGA zone 55), metres. */
export interface AoiBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

export const AOI: AoiBounds = {
  west: 529_000,
  south: 6_109_000,
  east: 554_000,
  north: 6_134_000,
};

/** AOI extent in metres (25 km x 25 km). */
export const AOI_SIZE_M = 25_000;

/** Thematic/raster grid: one pixel = 10 m grid cell, 2500 x 2500 pixels. */
export const GRID_SIZE_PX = 2500;
export const PIXEL_SIZE_M = AOI_SIZE_M / GRID_SIZE_PX; // 10

/** Scene-space origin (centre of the AOI). */
export const ORIGIN_E = 541_500;
export const ORIGIN_N = 6_121_500;

/** Thematic year of this build. */
export const CLASSIFICATION_YEAR = 2021;

/**
 * EPSG:7855 — GDA2020 / MGA zone 55. proj4 does not bundle this code, so we
 * register the official parameters: Transverse Mercator, central meridian
 * 147°E, scale 0.9996, false easting 500 000, false northing 10 000 000,
 * GRS80 ellipsoid.
 */
export const EPSG_7855_DEF =
  '+proj=tmerc +lat_0=0 +lon_0=147 +k=0.9996 +x_0=500000 +y_0=10000000 ' +
  '+ellps=GRS80 +units=m +no_defs';

if (!proj4.defs('EPSG:7855')) {
  proj4.defs('EPSG:7855', EPSG_7855_DEF);
}

/** Verbatim mandatory label (docs/data-formats.md, height labels). */
export const HEIGHT_SOURCE_LABEL =
  'Height source: Fixed visual preset — Not field-measured';

/** Verbatim mandatory label (docs/data-formats.md, boundary labels). */
export const BOUNDARY_SOURCE_LABEL =
  'Boundary source: AI-derived field segmentation — Not a cadastral or ownership boundary';

/** Classification provenance shown by the inspector / about panel. */
export const CLASSIFICATION_SOURCE_LABEL =
  'ESA WorldCereal 2021 MODELS v100 + ESA WorldCover v200 (wagga-2021)';

/** Fixed crop-height presets (goal 17). Metres. */
export const CROP_HEIGHTS_M = {
  winterCereals: 0.9,
  springCereals: 0.9,
  maize: 2.2,
  otherTemporary: 0.75,
  canola: 1.2,
  pulses: 0.6,
  grassland: 0.25,
  unresolvedCropland: 0.12,
} as const;

export type CropHeightPresetKey = keyof typeof CROP_HEIGHTS_M;

/** Display class id -> CROP_HEIGHTS_M preset key (null = no preset). */
export const HEIGHT_PRESET_BY_CLASS: Readonly<Record<number, CropHeightPresetKey>> = {
  20: 'winterCereals',
  24: 'springCereals',
  21: 'maize',
  22: 'otherTemporary',
  10: 'unresolvedCropland',
  5: 'grassland',
};

/** One row of the classification colour table. */
export interface ClassInfo {
  id: number;
  /** Label — matches stats/class_area.json keys (generate_reports.py). */
  label: string;
  /** 0xRRGGBB display colour. */
  color: number;
  /** True when the id is one of the harmonised crop classes (10..23, 24). */
  isCrop: boolean;
}

/**
 * Display class table (docs/data-formats.md "Class ids"). Labels follow the
 * data-prep naming so stats joins by label work. Id 24 (spring cereals) and
 * 30+ fine classes are reserved in this AOI but kept in the table/LUT.
 */
export const CLASS_TABLE: readonly ClassInfo[] = [
  { id: 0, label: 'NoData', color: 0x000000, isCrop: false },
  { id: 1, label: 'Water', color: 0x2f6fd0, isCrop: false },
  // Built-up: plum-magenta. Measured against the other table colours (RGB
  // Euclidean), 0xa85587 keeps >= 70 distance to every one of them; the
  // previously considered 0xc0619b sat only ~40 from Other temporary crops
  // (0xe15bb0) and the old red 0xd8484f was visually near the warm oranges.
  { id: 2, label: 'Built-up', color: 0xa85587, isCrop: false },
  { id: 3, label: 'Tree cover', color: 0x1d7a34, isCrop: false },
  { id: 4, label: 'Shrubland', color: 0x8aa84e, isCrop: false },
  { id: 5, label: 'Grassland / pasture proxy', color: 0xb5d178, isCrop: false },
  { id: 6, label: 'Bare or sparse', color: 0xd7c68f, isCrop: false },
  { id: 7, label: 'Wetland / other natural cover', color: 0x53c3c9, isCrop: false },
  { id: 10, label: 'Cropland unresolved', color: 0xb98a2e, isCrop: true },
  { id: 20, label: 'Winter cereals', color: 0xf2e14c, isCrop: true },
  { id: 21, label: 'Maize', color: 0xf28c28, isCrop: true },
  { id: 22, label: 'Other temporary crops', color: 0xe15bb0, isCrop: true },
  { id: 23, label: 'Low-confidence crop', color: 0xb08fe0, isCrop: true },
  { id: 24, label: 'Spring cereals', color: 0x8fd460, isCrop: true },
];

/** Reserved fine-class range (NOT enabled in this build). */
export const FINE_CLASS_ID_START = 30;
/** Neutral grey used for reserved ids 30..39 in the LUT. */
export const FINE_CLASS_RESERVED_COLOR = 0x66707c;

const CLASS_BY_ID = new Map<number, ClassInfo>(CLASS_TABLE.map((c) => [c.id, c]));

/**
 * Display class ids that respond to terrain hover with the class tooltip and
 * the info-column readout: the 11 classes that carry a stats/class_area.json
 * row — Water..Bare or sparse (1..6), Cropland unresolved (10) and the crop
 * classes 20..23. NoData (0), spring cereals (24) and reserved fine ids
 * (30+) must stay hidden.
 */
export const HOVERABLE_DISPLAY_CLASS_IDS: readonly number[] = [
  1, 2, 3, 4, 5, 6, 10, 20, 21, 22, 23,
];

const HOVERABLE_CLASS_SET = new Set<number>(HOVERABLE_DISPLAY_CLASS_IDS);

/** True when hovering a pixel of this display id may show tooltip + readout. */
export function isHoverableDisplayClass(id: number): boolean {
  return HOVERABLE_CLASS_SET.has(id);
}

/** Class info by display id (undefined for ids outside the table). */
export function getClassInfo(id: number): ClassInfo | undefined {
  return CLASS_BY_ID.get(id);
}

/** Class label or null for unknown/NoData ids. */
export function getClassLabel(id: number): string | null {
  if (id === 0) {
    return null;
  }
  if (id >= FINE_CLASS_ID_START && id < FINE_CLASS_ID_START + 10) {
    return `Fine class ${id} (reserved)`;
  }
  return CLASS_BY_ID.get(id)?.label ?? null;
}

/** Colour as 0xRRGGBB for a display id (reserved greys included, 0 -> black). */
export function getClassColor(id: number): number {
  if (id >= FINE_CLASS_ID_START) {
    return FINE_CLASS_RESERVED_COLOR;
  }
  return CLASS_BY_ID.get(id)?.color ?? 0x000000;
}

/** WorldCover 2021 class id -> label (null for unknown). */
export function getWorldCoverLabel(id: number): string | null {
  switch (id) {
    case 10:
      return 'Tree cover';
    case 20:
      return 'Shrubland';
    case 30:
      return 'Grassland';
    case 40:
      return 'Cropland';
    case 50:
      return 'Built-up';
    case 60:
      return 'Bare / sparse vegetation';
    case 80:
      return 'Water';
    case 90:
      return 'Herbaceous wetland';
    case 95:
      return 'Mangroves';
    case 100:
      return 'Moss and lichen';
    default:
      return null;
  }
}

/* ------------------------------------------------------------------------ */
/* Coordinate transforms                                                     */
/* ------------------------------------------------------------------------ */

/** EPSG:7855 easting/northing pair. */
export interface EnCoord {
  easting: number;
  northing: number;
}

/** Scene-local position (metres, Three.js convention: +x east, -z north). */
export interface LocalXz {
  x: number;
  z: number;
}

/** Local scene coordinates -> EPSG:7855 easting/northing. */
export function localToEn(x: number, z: number): EnCoord {
  return { easting: x + ORIGIN_E, northing: ORIGIN_N - z };
}

/** EPSG:7855 easting/northing -> local scene coordinates. */
export function enToLocal(easting: number, northing: number): LocalXz {
  return { x: easting - ORIGIN_E, z: -(northing - ORIGIN_N) };
}

/** Raster pixel indices: col from the west edge, row from the north edge. */
export interface PixelCoord {
  col: number;
  row: number;
}

/** Easting/northing -> continuous pixel coordinate (floor() to index). */
export function enToPixel(easting: number, northing: number): PixelCoord {
  return {
    col: (easting - AOI.west) / PIXEL_SIZE_M,
    row: (AOI.north - northing) / PIXEL_SIZE_M,
  };
}

/**
 * Pixel coordinate (cell's NW corner) -> easting/northing. Exact inverse of
 * {@link enToPixel}: enToPixel(pixelToEn(c, r)) === {col: c, row: r}. The
 * centre of cell (col, row) sits at west + (col + 0.5) * 10 m.
 */
export function pixelToEn(col: number, row: number): EnCoord {
  return {
    easting: AOI.west + col * PIXEL_SIZE_M,
    northing: AOI.north - row * PIXEL_SIZE_M,
  };
}

/** Easting/northing -> terrain UV (docs formula, v grows upward). */
export function enToUv(easting: number, northing: number): { u: number; v: number } {
  return {
    u: (easting - AOI.west) / AOI_SIZE_M,
    v: 1 - (AOI.north - northing) / AOI_SIZE_M,
  };
}

/** Easting/northing -> WGS84 lon/lat via proj4 (EPSG:7855 registered above). */
export function enToLonLat(easting: number, northing: number): { lon: number; lat: number } {
  const [lon, lat] = proj4('EPSG:7855', 'EPSG:4326', [easting, northing]) as [
    number,
    number,
  ];
  return { lon, lat };
}

/** WGS84 lon/lat -> EPSG:7855 easting/northing. */
export function lonLatToEn(lon: number, lat: number): EnCoord {
  const [easting, northing] = proj4('EPSG:4326', 'EPSG:7855', [lon, lat]) as [
    number,
    number,
  ];
  return { easting, northing };
}

/** True when easting/northing lies inside the AOI bounds (inclusive). */
export function isInsideAoi(easting: number, northing: number): boolean {
  return (
    easting >= AOI.west &&
    easting <= AOI.east &&
    northing >= AOI.south &&
    northing <= AOI.north
  );
}
