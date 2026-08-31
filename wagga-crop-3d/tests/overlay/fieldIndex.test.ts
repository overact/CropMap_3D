/**
 * FieldIndex: bbox-grid candidate filtering + ray-casting point-in-polygon,
 * GeoJSON parsing errors and 404 graceful degradation.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  FieldGeojsonError,
  FieldIndex,
  pointInRings,
} from '../../src/picking/FieldIndex';

const FIELD_A = {
  type: 'Feature',
  properties: { id: 'A', class: 'Winter cereals' },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [540000, 6120000],
        [541000, 6120000],
        [541000, 6121000],
        [540000, 6121000],
        [540000, 6120000],
      ],
    ],
  },
};

const FIELD_B = {
  type: 'Feature',
  properties: { id: 'B', field_class: 'Maize' },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [543000, 6118000],
        [544000, 6118000],
        [544000, 6119000],
        [543000, 6119000],
        [543000, 6118000],
      ],
    ],
  },
};

function geojsonText(): string {
  return JSON.stringify({ type: 'FeatureCollection', features: [FIELD_A, FIELD_B] });
}

describe('FieldIndex.fromGeoJSON', () => {
  it('indexes Polygon features and drops the duplicated closing vertex', () => {
    const index = FieldIndex.fromGeoJSON(JSON.parse(geojsonText()));
    expect(index.features).toHaveLength(2);
    const a = index.features[0];
    expect(a?.rings[0]).toHaveLength(4); // 5 coordinates minus the closing dup
  });

  it('extracts field class from properties (class / field_class)', () => {
    const index = FieldIndex.fromGeoJSON(JSON.parse(geojsonText()));
    expect(index.features[0]?.fieldClass).toBe('Winter cereals');
    expect(index.features[1]?.fieldClass).toBe('Maize');
  });

  it('indexes MultiPolygon geometries', () => {
    const multi = {
      type: 'Feature',
      properties: { id: 'M' },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [540000, 6120000],
              [540500, 6120000],
              [540500, 6120500],
              [540000, 6120500],
              [540000, 6120000],
            ],
          ],
          [
            [
              [541000, 6120000],
              [541500, 6120000],
              [541500, 6120500],
              [541000, 6120500],
              [541000, 6120000],
            ],
          ],
        ],
      },
    };
    const index = FieldIndex.fromGeoJSON({ type: 'FeatureCollection', features: [multi] });
    expect(index.features).toHaveLength(1);
    expect(index.query(540100, 6120100)?.id).toBe('M');
    expect(index.query(541100, 6120100)?.id).toBe('M');
  });

  it('throws a readable FieldGeojsonError on non-FeatureCollection input', () => {
    expect(() => FieldIndex.fromGeoJSON({ type: 'Point', coordinates: [1, 2] })).toThrowError(
      FieldGeojsonError,
    );
    expect(() => FieldIndex.fromGeoJsonText('{broken', 'fields.geojson')).toThrowError(
      /fields\.geojson: invalid JSON/,
    );
  });
});

describe('FieldIndex.query — bbox filtering + point-in-polygon', () => {
  const index = FieldIndex.fromGeoJSON(JSON.parse(geojsonText()));

  it('finds the containing field', () => {
    const hit = index.query(540500, 6120500);
    expect(hit?.id).toBe('A');
    expect(hit?.fieldClass).toBe('Winter cereals');
    expect(index.query(543500, 6118500)?.id).toBe('B');
  });

  it('returns null outside every polygon but inside the overall bbox', () => {
    // Between the two fields, still within the index bbox.
    expect(index.query(542000, 6119500)).toBeNull();
    // In the index bbox but east of FIELD_A's own bbox.
    expect(index.query(541500, 6120500)).toBeNull();
  });

  it('returns null outside the overall bbox (no candidate scan)', () => {
    expect(index.query(100_000, 6_121_500)).toBeNull();
    expect(index.query(540_500, 7_000_000)).toBeNull();
  });

  it('later features win (paint order) when polygons overlap', () => {
    const overlapping = {
      type: 'FeatureCollection',
      features: [
        FIELD_A,
        {
          type: 'Feature',
          properties: { id: 'C', class: 'over' },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [540900, 6120400],
                [541200, 6120400],
                [541200, 6120600],
                [540900, 6120600],
                [540900, 6120400],
              ],
            ],
          },
        },
      ],
    };
    const idx = FieldIndex.fromGeoJSON(overlapping);
    expect(idx.query(541000, 6120500)?.id).toBe('C');
    expect(idx.query(540500, 6120500)?.id).toBe('A');
  });
});

describe('pointInRings (ray casting, holes via parity)', () => {
  const square = [
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ],
  ] as const;

  it('inside / outside / boundary-adjacent', () => {
    expect(pointInRings(5, 5, square)).toBe(true);
    expect(pointInRings(15, 5, square)).toBe(false);
    expect(pointInRings(-1, -1, square)).toBe(false);
  });

  it('a hole subtracts via even-odd parity', () => {
    const withHole = [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
      [
        [4, 4],
        [6, 4],
        [6, 6],
        [4, 6],
      ],
    ];
    expect(pointInRings(2, 2, withHole)).toBe(true); // ring only: inside
    expect(pointInRings(5, 5, withHole)).toBe(false); // inside the hole
    expect(pointInRings(9, 9, withHole)).toBe(true);
  });
});

describe('FieldIndex.fromUrl — graceful degradation', () => {
  it('resolves to an empty index on 404', async () => {
    const fetchMock = vi.fn(async () =>
      new Response('not found', { status: 404 }),
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as typeof fetch;
    try {
      const index = await FieldIndex.fromUrl('https://example.test/fields_simplified.geojson');
      expect(index.features).toHaveLength(0);
      expect(index.query(540500, 6120500)).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('resolves to an empty index on network failure', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    try {
      const index = await FieldIndex.fromUrl('https://example.test/fields.geojson');
      expect(index.features).toHaveLength(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('parses a successful response into features', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(geojsonText(), { status: 200 }));
    try {
      const index = await FieldIndex.fromUrl('https://example.test/fields.geojson');
      expect(index.features).toHaveLength(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
