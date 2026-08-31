/**
 * ClassificationLayer: view-mode switching, legend refresh and events with
 * injected (zod-parsed) fake stats — no network involved.
 */

import { describe, expect, it, vi } from 'vitest';
import { ClassificationLayer } from '../../src/layers/ClassificationLayer';
import { ClassAreaStatsSchema, CropModelEnableSchema, parseJsonWithSchema } from '../../src/layers/stats';

const STATS = parseJsonWithSchema(
  JSON.stringify({
    unit: 'km2',
    pixel_area_m2: 100,
    display_class_counts_px: { 20: 4321, 3: 999999 },
    display_class_area_km2: {
      'Winter cereals': 0.4321,
      'Tree cover': 99.9999,
    },
  }),
  ClassAreaStatsSchema,
  'stats/class_area.json',
);

const ENABLE = parseJsonWithSchema(
  JSON.stringify({
    'Winter cereals': {
      available_over_aoi: true,
      confident_area_km2: 0.4321,
      median_confidence: 74,
      dedicated_3d_model: true,
      in_legend: true,
    },
  }),
  CropModelEnableSchema,
  'stats/crop_model_enable.json',
);

describe('ClassificationLayer', () => {
  it('starts in the configured (default display) view mode', () => {
    const layer = new ClassificationLayer({ stats: STATS, modelEnable: ENABLE });
    expect(layer.getOverlayState().view).toBe('display');
    expect(layer.getOverlayState().overlayOpacity).toBeCloseTo(0.85, 6);
    layer.dispose();
  });

  it('setView switches mode and refreshes the legend', () => {
    const layer = new ClassificationLayer({ stats: STATS, modelEnable: ENABLE });
    const viewListener = vi.fn();
    const legendListener = vi.fn();
    layer.on('viewChange', viewListener);
    layer.on('legendChange', legendListener);

    layer.setView('cropland');
    expect(layer.getOverlayState().view).toBe('cropland');
    expect(layer.getLegend().entries.map((e) => e.label)).toEqual(
      expect.arrayContaining(['Cropland', 'Non-cropland']),
    );
    expect(viewListener).toHaveBeenCalledWith('cropland');
    expect(legendListener).toHaveBeenCalledTimes(1);

    // Same mode again: no events.
    layer.setView('cropland');
    expect(viewListener).toHaveBeenCalledTimes(1);
    layer.dispose();
  });

  it('legend areas come from the fake stats JSON (winter cereals 0.4321 km²)', () => {
    const layer = new ClassificationLayer({ stats: STATS, modelEnable: ENABLE });
    const winter = layer.getLegend('coarse').entries.find((e) => e.label === 'Winter cereals');
    expect(winter?.areaKm2).toBeCloseTo(0.4321, 6);
    expect(winter?.countPx).toBe(4321);
    layer.dispose();
  });

  it('getLegend(mode) can query other modes without switching', () => {
    const layer = new ClassificationLayer({ stats: STATS, modelEnable: ENABLE });
    expect(layer.getOverlayState().view).toBe('display');
    expect(layer.getLegend('confidence').mode).toBe('confidence');
    expect(layer.getOverlayState().view).toBe('display');
    layer.dispose();
  });

  it('overlay opacity + confidence modulation + field aggregation', () => {
    const layer = new ClassificationLayer({ stats: STATS, modelEnable: ENABLE });
    const aggListener = vi.fn();
    layer.on('fieldAggregationChange', aggListener);

    layer.setOverlayOpacity(0.3);
    expect(layer.getOverlayState().overlayOpacity).toBeCloseTo(0.3, 6);
    layer.setOverlayOpacity(2); // clamped
    expect(layer.getOverlayState().overlayOpacity).toBe(1);

    layer.setConfidenceModulation(true);
    expect(layer.getOverlayState().confidenceModulation).toBe(true);

    layer.setFieldAggregation(true);
    expect(layer.isFieldAggregationEnabled()).toBe(true);
    expect(aggListener).toHaveBeenCalledWith(true);
    layer.setFieldAggregation(true); // no duplicate event
    expect(aggListener).toHaveBeenCalledTimes(1);
    layer.dispose();
  });

  it('exposes dedicated 3D model decisions from crop_model_enable', () => {
    const layer = new ClassificationLayer({ stats: STATS, modelEnable: ENABLE });
    expect(layer.hasDedicated3dModel('Winter cereals')).toBe(true);
    expect(layer.hasDedicated3dModel('Maize')).toBe(false);
    layer.dispose();
  });

  it('load() rebuilds the cached legend so areas arrive without a view switch', async () => {
    // Regression: load() used to emit legendChange WITHOUT rebuilding
    // legendCache, so getLegend() kept returning the stats-less constructor
    // cache (every areaKm2 null) until the user manually switched views.
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const body = url.includes('class_area.json')
        ? JSON.stringify({
            unit: 'km2',
            pixel_area_m2: 100,
            display_class_area_km2: { 'Winter cereals': 91.453, Water: 3.598 },
          })
        : JSON.stringify({});
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const layer = new ClassificationLayer({ baseUrl: '/data/wagga-2021/' });
      // Before load: constructor cache without stats → no areas.
      expect(
        layer.getLegend('display').entries.find((e) => e.label === 'Winter cereals')?.areaKm2,
      ).toBeNull();
      await layer.load();
      const winter = layer.getLegend('display').entries.find((e) => e.label === 'Winter cereals');
      expect(winter?.areaKm2).toBeCloseTo(91.453, 3);
      const water = layer.getLegend('display').entries.find((e) => e.label === 'Water');
      expect(water?.areaKm2).toBeCloseTo(3.598, 3);
      layer.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
