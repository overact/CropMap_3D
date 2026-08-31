/**
 * DataInspector: assembles a full CoordQueryResult from CPU-side thematic
 * raster data (decoded once into a Uint8ClampedArray — never a GPU readback),
 * the optional FieldIndex and the fixed crop-height presets.
 *
 * All provenance strings (boundary/height disclaimers, classification source)
 * are the verbatim mandatory labels from docs/data-formats.md.
 */

import type { CoordQueryResultFull, LocalCoord, ThematicImageData } from '../types';
import {
  BOUNDARY_SOURCE_LABEL,
  CLASSIFICATION_SOURCE_LABEL,
  CLASSIFICATION_YEAR,
  CROP_HEIGHTS_M,
  HEIGHT_PRESET_BY_CLASS,
  HEIGHT_SOURCE_LABEL,
  AOI,
  GRID_SIZE_PX,
  PIXEL_SIZE_M,
  enToLonLat,
  enToPixel,
  getClassLabel,
  getWorldCoverLabel,
  isInsideAoi,
} from '../layers/aoi';
import { decodeThematicPixel, hasTemporaryCropFlag, isCropClass } from '../layers/thematicDecode';
import type { FieldIndex } from './FieldIndex';

export interface DataInspectorOptions {
  /** Decoded thematic_2021.png (2500x2500 RGBA8, one px = 10 m). */
  thematic: ThematicImageData;
  /** Decoded crop_class_raw_2021.png; raw classes fall back to null. */
  raw?: ThematicImageData | null;
  /** Field polygons (optional; null = no field/patch attribution). */
  fieldIndex?: FieldIndex | null;
  /** Alternative field-name resolver (e.g. the FieldLayer, patch mode). */
  fieldNameOf?: (easting: number, northing: number) => string | null;
  year?: number;
  classificationSource?: string;
  boundarySource?: string;
  heightSource?: string;
  /** Crop height exaggeration in the scene (default 1). */
  visualHeightScale?: number;
}

export interface InspectExtras {
  /** Local scene coordinates of the query point, when it came from a 3D pick. */
  local?: LocalCoord;
  /** Ground elevation override (metres AHD); null = unknown. */
  groundElevation?: number | null;
}

export class DataInspector {
  private thematic: ThematicImageData;
  private raw: ThematicImageData | null;
  private fieldIndex: FieldIndex | null;
  private fieldNameOf: ((easting: number, northing: number) => string | null) | null;
  private readonly year: number;
  private readonly classificationSource: string;
  private readonly boundarySource: string;
  private readonly heightSource: string;
  private visualHeightScale: number;

  constructor(options: DataInspectorOptions) {
    this.thematic = options.thematic;
    this.raw = options.raw ?? null;
    this.fieldIndex = options.fieldIndex ?? null;
    this.fieldNameOf = options.fieldNameOf ?? null;
    this.year = options.year ?? CLASSIFICATION_YEAR;
    this.classificationSource = options.classificationSource ?? CLASSIFICATION_SOURCE_LABEL;
    this.boundarySource = options.boundarySource ?? BOUNDARY_SOURCE_LABEL;
    this.heightSource = options.heightSource ?? HEIGHT_SOURCE_LABEL;
    this.visualHeightScale = options.visualHeightScale ?? 1;
  }

  setThematic(image: ThematicImageData): void {
    this.thematic = image;
  }

  setRaw(image: ThematicImageData | null): void {
    this.raw = image;
  }

  setFieldIndex(index: FieldIndex | null): void {
    this.fieldIndex = index;
  }

  setFieldNameResolver(
    resolver: ((easting: number, northing: number) => string | null) | null,
  ): void {
    this.fieldNameOf = resolver;
  }

  setVisualHeightScale(scale: number): void {
    this.visualHeightScale = scale;
  }

  getVisualHeightScale(): number {
    return this.visualHeightScale;
  }

  /**
   * Inspects the map position (EPSG:7855 easting/northing). Returns null when
   * the point is outside the AOI / raster extent.
   */
  inspect(
    easting: number,
    northing: number,
    extras: InspectExtras = {},
  ): CoordQueryResultFull | null {
    if (!isInsideAoi(easting, northing)) {
      return null;
    }

    // Thematic pixel: (0,0) = NW corner at (AOI.west, AOI.north). The raster
    // always covers the full AOI, so map proportionally to its resolution —
    // at the native 2500 px this is exactly the 10 m grid formula
    // col = floor((easting - west) / 10), row = floor((north - northing) / 10).
    const pixel = enToPixel(easting, northing);
    const fullResCol = pixel.col * (this.thematic.width / GRID_SIZE_PX);
    const fullResRow = pixel.row * (this.thematic.height / GRID_SIZE_PX);
    const col = Math.min(Math.floor(fullResCol), this.thematic.width - 1);
    const row = Math.min(Math.floor(fullResRow), this.thematic.height - 1);
    const texel = decodeThematicPixel(this.thematic, col, row);
    if (!texel) {
      return null;
    }

    const rawTexel = this.raw ? decodeThematicPixel(this.raw, col, row) : null;
    const cropClassId = texel.displayClass;
    const rawCropClassId = rawTexel ? rawTexel.displayClass : null;
    const displayCropClass = getClassLabel(cropClassId);
    const worldCoverLabel = getWorldCoverLabel(texel.worldCoverClass);
    const confidence = cropClassId > 0 && texel.confidence > 0 ? texel.confidence / 100 : null;

    // Field attribution: explicit resolver (patch mode) beats the plain index.
    const fieldFeature = this.fieldIndex?.query(easting, northing) ?? null;
    const fieldClass =
      this.fieldNameOf?.(easting, northing) ??
      fieldFeature?.fieldClass ??
      null;
    const fieldName = fieldFeature?.id ?? null;

    // Fixed visual height preset per display class.
    const presetKey = HEIGHT_PRESET_BY_CLASS[cropClassId] ?? null;
    const physicalHeightM = presetKey ? (CROP_HEIGHTS_M[presetKey] ?? null) : null;
    const visualHeightM =
      physicalHeightM !== null ? physicalHeightM * this.visualHeightScale : null;

    const groundElevation = extras.groundElevation ?? null;
    const { lon, lat } = enToLonLat(easting, northing);

    return {
      local: extras.local ?? { x: Number.NaN, y: Number.NaN },
      easting,
      northing,
      lon,
      lat,
      groundElevation: groundElevation ?? Number.NaN,
      worldCoverClass: texel.worldCoverClass,
      rawCropClass: rawCropClassId,
      displayCropClass,
      fieldClass,
      confidence,
      classificationYear: this.year,
      boundarySource: this.boundarySource,
      classificationSource: this.classificationSource,
      heightPreset: presetKey ?? 'NONE',
      heightSource: this.heightSource,

      // Full-subsystem additions:
      cropClassId,
      worldCoverLabel,
      flags: texel.flags,
      temporaryCropFlag: hasTemporaryCropFlag(texel.flags),
      pixel: { col, row },
      heightPresetKey: presetKey,
      physicalHeightM,
      visualHeightScale: this.visualHeightScale,
      visualHeightM,
      boundarySourceLabel: BOUNDARY_SOURCE_LABEL,
      heightSourceLabel: HEIGHT_SOURCE_LABEL,
      fieldName,
    } satisfies CoordQueryResultFull;
  }

  /** True when the display class contributes to the binary cropland mask. */
  isCropland(cropClassId: number | null): boolean {
    return cropClassId !== null && isCropClass(cropClassId);
  }

  /** Raster extent (for bounds checks in UI code). */
  getRasterBounds(): { west: number; north: number; widthPx: number; heightPx: number } {
    return {
      west: AOI.west,
      north: AOI.north,
      widthPx: this.thematic.width,
      heightPx: this.thematic.height,
    };
  }

  /** Pixel size in metres (10 m grid). */
  static get pixelSizeM(): number {
    return PIXEL_SIZE_M;
  }
}
