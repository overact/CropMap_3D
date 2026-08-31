/**
 * FieldIndex: static bbox grid index over the optional
 * fields_simplified.geojson with ray-casting point-in-polygon tests run only
 * on bbox candidates.
 *
 * The GeoJSON is optional infrastructure: `fromUrl` resolves to an EMPTY
 * index on 404 / network / malformed-body failures (a malformed body of an
 * existing 200 response is logged, never thrown, in the app path — use
 * `fromGeoJSON` directly when strict errors are wanted).
 *
 * Geometry is kept in EPSG:7855 map metres (rings: [[easting, northing], …]).
 */

/** Field feature reduced to what picking/aggregation need. */
export interface FieldFeature {
  id: string;
  /** Field/patch class from properties (string; numbers are stringified). */
  fieldClass: string | null;
  /** properties bag (untyped on purpose — GeoJSON is schemaless here). */
  properties: Record<string, unknown>;
  /** Rings in map metres: [outer, …holes], closing vertex removed. */
  rings: Array<Array<[number, number]>>;
  /** [minE, minN, maxE, maxN]. */
  bbox: [number, number, number, number];
}

/** Thrown by fromGeoJSON for structurally invalid input. */
export class FieldGeojsonError extends Error {}

/** Candidate bucket edge length in metres. */
const GRID_CELL_M = 2000;

interface GridCell {
  features: FieldFeature[];
}

export class FieldIndex {
  private readonly featuresInternal: readonly FieldFeature[];
  private readonly grid: Map<string, GridCell>;
  private readonly cellSize: number;
  private readonly bounds: [number, number, number, number] | null;

  private constructor(
    features: FieldFeature[],
    grid: Map<string, GridCell>,
    cellSize: number,
    bounds: [number, number, number, number] | null,
  ) {
    this.featuresInternal = features;
    this.grid = grid;
    this.cellSize = cellSize;
    this.bounds = bounds;
  }

  /** Index without any features (query always returns null). */
  static empty(): FieldIndex {
    return new FieldIndex([], new Map(), GRID_CELL_M, null);
  }

  /**
   * Builds an index from GeoJSON text. Throws a readable FieldGeojsonError
   * when the payload is not a FeatureCollection of Polygon/MultiPolygon.
   */
  static fromGeoJsonText(text: string, source = 'fields.geojson'): FieldIndex {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new FieldGeojsonError(`${source}: invalid JSON — ${reason}`);
    }
    return FieldIndex.fromGeoJSON(parsed, source);
  }

  /**
   * Builds an index from a parsed GeoJSON object. Accepts FeatureCollection
   * or a bare Feature; Polygon and MultiPolygon geometries are indexed.
   */
  static fromGeoJSON(input: unknown, source = 'fields.geojson'): FieldIndex {
    if (typeof input !== 'object' || input === null) {
      throw new FieldGeojsonError(`${source}: expected a GeoJSON object`);
    }
    const container = input as { type?: unknown; features?: unknown };
    let entries: unknown[];
    if (container.type === 'FeatureCollection' && Array.isArray(container.features)) {
      entries = container.features;
    } else if (container.type === 'Feature') {
      entries = [input];
    } else {
      throw new FieldGeojsonError(
        `${source}: expected GeoJSON FeatureCollection, got type "${String(container.type)}"`,
      );
    }

    const features: FieldFeature[] = [];
    entries.forEach((entry, i) => {
      const feature = FieldIndex.toFieldFeature(entry, `${source}#features[${i}]`, i);
      if (feature) {
        features.push(feature);
      }
    });

    return FieldIndex.build(features, GRID_CELL_M);
  }

  /**
   * Fetches the GeoJSON; 404 / network / malformed responses resolve to an
   * EMPTY index (fields are optional) — failures are logged once.
   */
  static async fromUrl(url: string): Promise<FieldIndex> {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        if (response.status === 404) {
          console.info(`[wagga-crop-3d] ${url} not available (404) — field layer disabled.`);
        } else {
          console.warn(`[wagga-crop-3d] ${url} HTTP ${response.status} — field layer disabled.`);
        }
        return FieldIndex.empty();
      }
      return FieldIndex.fromGeoJsonText(await response.text(), url);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[wagga-crop-3d] ${url} could not be loaded (${reason}) — field layer disabled.`);
      return FieldIndex.empty();
    }
  }

  /** All indexed features (empty when fields are unavailable). */
  get features(): readonly FieldFeature[] {
    return this.featuresInternal;
  }

  /** Overall bbox of the index, or null when empty. */
  getBbox(): [number, number, number, number] | null {
    return this.bounds ? ([...this.bounds] as [number, number, number, number]) : null;
  }

  /**
   * Topmost field containing the point (even-odd rule across outer rings and
   * holes). Only bbox candidates from the grid cell under the point are
   * polygon-tested. Later features win (GeoJSON paint order).
   */
  query(easting: number, northing: number): FieldFeature | null {
    if (!this.bounds || this.featuresInternal.length === 0) {
      return null;
    }
    const [minE, minN, maxE, maxN] = this.bounds;
    if (
      easting < minE ||
      easting > maxE ||
      northing < minN ||
      northing > maxN
    ) {
      return null;
    }

    const candidates = this.cellAt(easting, northing)?.features;
    if (!candidates || candidates.length === 0) {
      return null;
    }

    let hit: FieldFeature | null = null;
    const seen = new Set<string>();
    for (const feature of candidates) {
      if (seen.has(feature.id)) {
        continue;
      }
      seen.add(feature.id);
      const [fMinE, fMinN, fMaxE, fMaxN] = feature.bbox;
      if (easting < fMinE || easting > fMaxE || northing < fMinN || northing > fMaxN) {
        continue;
      }
      if (pointInRings(easting, northing, feature.rings)) {
        hit = feature; // keep scanning: later features paint on top
      }
    }
    return hit;
  }

  /* ---------------------------------------------------------------------- */

  static build(features: FieldFeature[], cellSize: number): FieldIndex {
    if (features.length === 0) {
      return FieldIndex.empty();
    }
    let minE = Infinity;
    let minN = Infinity;
    let maxE = -Infinity;
    let maxN = -Infinity;
    for (const f of features) {
      minE = Math.min(minE, f.bbox[0]);
      minN = Math.min(minN, f.bbox[1]);
      maxE = Math.max(maxE, f.bbox[2]);
      maxN = Math.max(maxN, f.bbox[3]);
    }
    const grid = new Map<string, GridCell>();
    for (const feature of features) {
      const [fMinE, fMinN, fMaxE, fMaxN] = feature.bbox;
      const col0 = Math.floor(fMinE / cellSize);
      const col1 = Math.floor(fMaxE / cellSize);
      const row0 = Math.floor(fMinN / cellSize);
      const row1 = Math.floor(fMaxN / cellSize);
      for (let row = row0; row <= row1; row += 1) {
        for (let col = col0; col <= col1; col += 1) {
          const key = `${col}:${row}`;
          let cell = grid.get(key);
          if (!cell) {
            cell = { features: [] };
            grid.set(key, cell);
          }
          cell.features.push(feature);
        }
      }
    }
    return new FieldIndex(features, grid, cellSize, [minE, minN, maxE, maxN]);
  }

  private cellAt(easting: number, northing: number): GridCell | undefined {
    const col = Math.floor(easting / this.cellSize);
    const row = Math.floor(northing / this.cellSize);
    return this.grid.get(`${col}:${row}`);
  }

  private static toFieldFeature(
    entry: unknown,
    source: string,
    fallbackIndex: number,
  ): FieldFeature | null {
    if (typeof entry !== 'object' || entry === null) {
      return null;
    }
    const feature = entry as { type?: unknown; geometry?: unknown; properties?: unknown; id?: unknown };
    if (feature.type !== 'Feature') {
      return null;
    }
    const geometry = feature.geometry as { type?: unknown; coordinates?: unknown } | null;
    if (!geometry || typeof geometry !== 'object') {
      return null;
    }
    const rings: Array<Array<[number, number]>> = [];
    if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates)) {
      for (const ring of geometry.coordinates) {
        const parsed = parseRing(ring);
        if (parsed && parsed.length >= 3) {
          rings.push(parsed);
        }
      }
    } else if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
      for (const polygon of geometry.coordinates) {
        if (!Array.isArray(polygon)) {
          continue;
        }
        for (const ring of polygon) {
          const parsed = parseRing(ring);
          if (parsed && parsed.length >= 3) {
            rings.push(parsed);
          }
        }
      }
    } else {
      return null;
    }
    if (rings.length === 0) {
      return null;
    }

    let minE = Infinity;
    let minN = Infinity;
    let maxE = -Infinity;
    let maxN = -Infinity;
    for (const ring of rings) {
      for (const [e, n] of ring) {
        minE = Math.min(minE, e);
        minN = Math.min(minN, n);
        maxE = Math.max(maxE, e);
        maxN = Math.max(maxN, n);
      }
    }

    const properties =
      typeof feature.properties === 'object' && feature.properties !== null
        ? (feature.properties as Record<string, unknown>)
        : {};
    const rawClass = firstDefined(properties, ['class', 'field_class', 'fieldClass', 'crop', 'label']);
    const id = firstDefined(properties, ['id', 'field_id', 'name']) ?? feature.id ?? fallbackIndex;

    return {
      id: String(id),
      fieldClass: rawClass === null ? null : String(rawClass),
      properties,
      rings,
      bbox: [minE, minN, maxE, maxN],
    };
  }
}

function firstDefined(obj: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function parseRing(raw: unknown): Array<[number, number]> | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const ring: Array<[number, number]> = [];
  for (const point of raw) {
    if (!Array.isArray(point) || point.length < 2) {
      return null;
    }
    const e = point[0];
    const n = point[1];
    if (typeof e !== 'number' || typeof n !== 'number' || !Number.isFinite(e) || !Number.isFinite(n)) {
      return null;
    }
    ring.push([e, n]);
  }
  // Drop the duplicated closing vertex (GeoJSON rings repeat the first point).
  if (ring.length >= 2) {
    const first = ring[0] as [number, number];
    const last = ring[ring.length - 1] as [number, number];
    if (first[0] === last[0] && first[1] === last[1]) {
      ring.pop();
    }
  }
  return ring.length >= 3 ? ring : null;
}

/**
 * Even-odd ray-casting test across all rings of a feature: outer rings add
 * crossings, holes subtract — the standard parity approach handles holes
 * without explicit ring orientation.
 */
export function pointInRings(
  easting: number,
  northing: number,
  rings: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const ei = ring[i]![0];
      const ni = ring[i]![1];
      const ej = ring[j]![0];
      const nj = ring[j]![1];
      if (ni > northing !== nj > northing) {
        const intersectE = ((ej - ei) * (northing - ni)) / (nj - ni) + ei;
        if (easting < intersectE) {
          inside = !inside;
        }
      }
    }
  }
  return inside;
}
