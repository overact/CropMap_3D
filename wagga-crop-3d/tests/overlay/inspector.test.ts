/**
 * DataInspector: CoordQueryResult assembly with all fields, height presets,
 * confidence scaling and the verbatim mandatory disclaimer strings.
 */

import { describe, expect, it } from 'vitest';
import {
  BOUNDARY_SOURCE_LABEL,
  CLASSIFICATION_SOURCE_LABEL,
  HEIGHT_SOURCE_LABEL,
  AOI,
  CROP_HEIGHTS_M,
} from '../../src/layers/aoi';
import { DataInspector } from '../../src/picking/DataInspector';
import { FieldIndex } from '../../src/picking/FieldIndex';
import type { ThematicImageData } from '../../src/types';

/** 4x4 thematic grid "covering" the AOI (each cell = 6.25 km). */
function thematic4x4(): ThematicImageData {
  // row 0 = northernmost. Columns west→east.
  // rows/cols:  [ [ 3, 20, 20, 3 ],
  //               [ 10, 21, 22, 10 ],
  //               [ 5,  5, 23,  5 ],
  //               [ 1,  0,  0,  1 ] ]
  const plan = [
    [3, 20, 20, 3],
    [10, 21, 22, 10],
    [5, 5, 23, 5],
    [1, 0, 0, 1],
  ];
  const conf = [
    [0, 80, 65, 0],
    [55, 92, 71, 55],
    [0, 0, 30, 0],
    [0, 0, 0, 0],
  ];
  const wc = [
    [10, 40, 40, 10],
    [40, 40, 40, 40],
    [30, 30, 40, 30],
    [80, 0, 0, 80],
  ];
  const flags = [
    [0, 1, 1, 0],
    [0, 1, 1, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 0],
  ];
  const data = new Uint8ClampedArray(4 * 4 * 4);
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      const i = (row * 4 + col) * 4;
      data[i] = plan[row]?.[col] ?? 0;
      data[i + 1] = conf[row]?.[col] ?? 0;
      data[i + 2] = wc[row]?.[col] ?? 0;
      data[i + 3] = flags[row]?.[col] ?? 0;
    }
  }
  return { data, width: 4, height: 4 };
}

/** Cell (col,row) centre in easting/northing. */
function cellCentre(col: number, row: number): { easting: number; northing: number } {
  const cellM = AOI_SIZE / 4;
  return {
    easting: AOI.west + (col + 0.5) * cellM,
    northing: AOI.north - (row + 0.5) * cellM,
  };
}
const AOI_SIZE = AOI.east - AOI.west;

function fieldIndex(): FieldIndex {
  // Polygon over the NW quadrant of the AOI (cells col 0-1, row 0-1).
  return FieldIndex.fromGeoJSON({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { id: 'F-007', class: 'Winter cereals' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [AOI.west, AOI.north],
              [AOI.west + AOI_SIZE / 2, AOI.north],
              [AOI.west + AOI_SIZE / 2, AOI.north - AOI_SIZE / 2],
              [AOI.west, AOI.north - AOI_SIZE / 2],
              [AOI.west, AOI.north],
            ],
          ],
        },
      },
    ],
  });
}

describe('DataInspector.inspect — CoordQueryResult assembly', () => {
  const inspector = new DataInspector({
    thematic: thematic4x4(),
    fieldIndex: fieldIndex(),
    visualHeightScale: 2,
  });

  it('assembles every field for a winter-cereals pixel (class 20)', () => {
    // Cell (1,0): display 20, confidence 80, worldcover 40, flag set.
    const { easting, northing } = cellCentre(1, 0);
    const result = inspector.inspect(easting, northing, {
      local: { x: 123.5, y: -45.25 },
      groundElevation: 212.4,
    });
    expect(result).not.toBeNull();

    // CoordQueryResult (base) fields:
    expect(result?.local).toEqual({ x: 123.5, y: -45.25 });
    expect(result?.easting).toBeCloseTo(easting, 3);
    expect(result?.northing).toBeCloseTo(northing, 3);
    expect(result?.lon).toBeGreaterThan(147);
    expect(result?.lon).toBeLessThan(147.8);
    expect(result?.lat).toBeGreaterThan(-35.6);
    expect(result?.lat).toBeLessThan(-34.8);
    expect(result?.groundElevation).toBeCloseTo(212.4, 6);
    expect(result?.worldCoverClass).toBe(40);
    expect(result?.rawCropClass).toBeNull(); // no raw raster supplied
    expect(result?.displayCropClass).toBe('Winter cereals');
    expect(result?.fieldClass).toBe('Winter cereals');
    expect(result?.confidence).toBeCloseTo(0.8, 6);
    expect(result?.classificationYear).toBe(2021);
    expect(result?.classificationSource).toBe(CLASSIFICATION_SOURCE_LABEL);

    // Mandatory verbatim strings:
    expect(result?.boundarySource).toBe(BOUNDARY_SOURCE_LABEL);
    expect(result?.heightSource).toBe(HEIGHT_SOURCE_LABEL);

    // Full-subsystem additions:
    expect(result?.cropClassId).toBe(20);
    expect(result?.worldCoverLabel).toBe('Cropland');
    expect(result?.flags).toBe(1);
    expect(result?.temporaryCropFlag).toBe(true);
    expect(result?.pixel).toEqual({ col: 1, row: 0 });
    expect(result?.heightPresetKey).toBe('winterCereals');
    expect(result?.heightPreset).toBe('winterCereals');
    expect(result?.physicalHeightM).toBeCloseTo(CROP_HEIGHTS_M.winterCereals, 6);
    expect(result?.visualHeightScale).toBe(2);
    expect(result?.visualHeightM).toBeCloseTo(CROP_HEIGHTS_M.winterCereals * 2, 6);
    expect(result?.boundarySourceLabel).toBe(BOUNDARY_SOURCE_LABEL);
    expect(result?.heightSourceLabel).toBe(HEIGHT_SOURCE_LABEL);
    expect(result?.fieldName).toBe('F-007');
  });

  it('maps height presets per class (maize = 2.20 m, unresolved = 0.12 m)', () => {
    const maize = inspector.inspect(cellCentre(1, 1).easting, cellCentre(1, 1).northing);
    expect(maize?.heightPresetKey).toBe('maize');
    expect(maize?.physicalHeightM).toBeCloseTo(2.2, 6);

    const unresolved = inspector.inspect(cellCentre(0, 1).easting, cellCentre(0, 1).northing);
    expect(unresolved?.heightPresetKey).toBe('unresolvedCropland');
    expect(unresolved?.physicalHeightM).toBeCloseTo(0.12, 6);
  });

  it('returns no height preset for non-crop classes', () => {
    const water = inspector.inspect(cellCentre(0, 3).easting, cellCentre(0, 3).northing);
    expect(water?.cropClassId).toBe(1);
    expect(water?.displayCropClass).toBe('Water');
    expect(water?.heightPresetKey).toBeNull();
    expect(water?.physicalHeightM).toBeNull();
    expect(water?.visualHeightM).toBeNull();
    expect(water?.heightPreset).toBe('NONE');
  });

  it('reports confidence null where the G byte is 0 (no crop info)', () => {
    const grass = inspector.inspect(cellCentre(0, 2).easting, cellCentre(0, 2).northing);
    expect(grass?.cropClassId).toBe(5);
    expect(grass?.confidence).toBeNull();
  });

  it('returns null outside the AOI', () => {
    expect(inspector.inspect(AOI.west - 100, 6_121_500)).toBeNull();
    expect(inspector.inspect(541_500, AOI.south - 1)).toBeNull();
  });

  it('uses the raw raster when supplied', () => {
    const raw = thematic4x4();
    // Fake a raw pass: cell (2,1) raw = 24 (spring) while display = 22.
    raw.data[(1 * 4 + 2) * 4] = 24;
    const withRaw = new DataInspector({ thematic: thematic4x4(), raw });
    const result = withRaw.inspect(cellCentre(2, 1).easting, cellCentre(2, 1).northing);
    expect(result?.cropClassId).toBe(22);
    expect(result?.rawCropClass).toBe(24);
    expect(result?.displayCropClass).toBe('Other temporary crops');
  });

  it('reflects visualHeightScale updates', () => {
    inspector.setVisualHeightScale(5);
    const result = inspector.inspect(cellCentre(1, 0).easting, cellCentre(1, 0).northing);
    expect(result?.visualHeightScale).toBe(5);
    expect(result?.visualHeightM).toBeCloseTo(0.9 * 5, 6);
    inspector.setVisualHeightScale(2);
  });
});

describe('mandatory disclaimer strings (verbatim from data-formats.md)', () => {
  it('exposes the exact doc strings as constants', () => {
    expect(HEIGHT_SOURCE_LABEL).toBe('Height source: Fixed visual preset — Not field-measured');
    expect(BOUNDARY_SOURCE_LABEL).toBe(
      'Boundary source: AI-derived field segmentation — Not a cadastral or ownership boundary',
    );
  });
});
