/**
 * Stats JSON (zod) parsing, readable errors and legend derivation.
 */

import { describe, expect, it } from 'vitest';
import {
  ClassAreaStatsSchema,
  CropModelEnableSchema,
  buildLegend,
  parseJsonWithSchema,
} from '../../src/layers/stats';

const VALID_CLASS_AREA = {
  unit: 'km2',
  pixel_area_m2: 100,
  grid: '10 m EPSG:7855',
  raw_class_counts_px: { 10: 500, 20: 1000 },
  display_class_counts_px: { 10: 400, 20: 1100, 3: 9000 },
  display_class_area_km2: {
    'Tree cover': 90.0,
    'Cropland unresolved': 0.04,
    'Winter cereals': 0.11,
    'Grassland / pasture proxy': 12.5,
  },
  display_cleaning: { dropped_components: 7 },
};

const VALID_MODEL_ENABLE = {
  'Winter cereals': {
    available_over_aoi: true,
    confident_area_km2: 0.11,
    median_confidence: 74,
    dedicated_3d_model: true,
    in_legend: true,
  },
  Maize: {
    available_over_aoi: false,
    confident_area_km2: 0,
    median_confidence: 0,
    dedicated_3d_model: false,
    in_legend: false,
  },
};

describe('parseJsonWithSchema + ClassAreaStatsSchema', () => {
  it('accepts a valid stats/class_area.json', () => {
    const parsed = parseJsonWithSchema(
      JSON.stringify(VALID_CLASS_AREA),
      ClassAreaStatsSchema,
      'stats/class_area.json',
    );
    expect(parsed.unit).toBe('km2');
    expect(parsed.display_class_area_km2['Winter cereals']).toBeCloseTo(0.11, 5);
  });

  it('throws a readable error on invalid JSON (names the asset)', () => {
    expect(() =>
      parseJsonWithSchema('{not json', ClassAreaStatsSchema, 'stats/class_area.json'),
    ).toThrowError(/stats\/class_area\.json: invalid JSON/i);
  });

  it('throws a readable error on schema violations (names asset + path)', () => {
    const bad = JSON.stringify({ ...VALID_CLASS_AREA, display_class_area_km2: 'oops' });
    expect(() =>
      parseJsonWithSchema(bad, ClassAreaStatsSchema, 'stats/class_area.json'),
    ).toThrowError(/schema validation failed.*display_class_area_km2/s);
  });

  it('rejects missing required fields', () => {
    const bad = JSON.stringify({ unit: 'km2' });
    expect(() =>
      parseJsonWithSchema(bad, ClassAreaStatsSchema, 'stats/class_area.json'),
    ).toThrowError(/class_area/);
  });
});

describe('CropModelEnableSchema', () => {
  it('accepts the generate_reports.py shape', () => {
    const parsed = parseJsonWithSchema(
      JSON.stringify(VALID_MODEL_ENABLE),
      CropModelEnableSchema,
      'stats/crop_model_enable.json',
    );
    expect(parsed['Winter cereals']?.dedicated_3d_model).toBe(true);
    expect(parsed['Maize']?.in_legend).toBe(false);
  });

  it('throws a readable error when an entry is malformed', () => {
    const bad = JSON.stringify({
      'Winter cereals': { available_over_aoi: 'yes' },
    });
    expect(() =>
      parseJsonWithSchema(bad, CropModelEnableSchema, 'stats/crop_model_enable.json'),
    ).toThrowError(/crop_model_enable\.json: schema validation failed/);
  });
});

describe('buildLegend (fake stats JSON via zod)', () => {
  const stats = parseJsonWithSchema(
    JSON.stringify(VALID_CLASS_AREA),
    ClassAreaStatsSchema,
    'stats/class_area.json',
  );
  const enable = parseJsonWithSchema(
    JSON.stringify(VALID_MODEL_ENABLE),
    CropModelEnableSchema,
    'stats/crop_model_enable.json',
  );

  it('joins areas + counts onto class-table entries (coarse view)', () => {
    const legend = buildLegend('coarse', stats, enable);
    const winter = legend.entries.find((e) => e.label === 'Winter cereals');
    expect(winter).toBeDefined();
    expect(winter?.areaKm2).toBeCloseTo(0.11, 5);
    expect(winter?.countPx).toBe(1100);
    expect(winter?.color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('derives the cropland total for the binary view', () => {
    const legend = buildLegend('cropland', stats, enable);
    const crop = legend.entries.find((e) => e.label === 'Cropland');
    // 0.04 (unresolved) + 0.11 (winter) = 0.15
    expect(crop?.areaKm2).toBeCloseTo(0.15, 5);
    expect(legend.entries.map((e) => e.label)).toContain('Non-cropland');
  });

  it('gives the confidence view a single ramp entry', () => {
    const legend = buildLegend('confidence', stats, enable);
    expect(legend.entries).toHaveLength(1);
    expect(legend.entries[0]?.label).toMatch(/confidence/i);
  });

  it('hides spring cereals from display when crop_model_enable says not in legend', () => {
    const legend = buildLegend('display', stats, { ...enable, 'Spring cereals': {
      available_over_aoi: false,
      confident_area_km2: 0,
      median_confidence: 0,
      dedicated_3d_model: false,
      in_legend: false,
    } });
    expect(legend.entries.find((e) => e.id === 24)).toBeUndefined();
  });

  it('degrades to legend without areas when stats are null', () => {
    const legend = buildLegend('coarse', null, null);
    expect(legend.entries.length).toBeGreaterThan(5);
    for (const entry of legend.entries) {
      expect(entry.areaKm2).toBeNull();
      expect(entry.countPx).toBeNull();
    }
  });
});
