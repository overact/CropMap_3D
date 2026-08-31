import { describe, expect, it } from 'vitest';
import {
  buildTileMesh,
  getMergedIndexTemplate,
  sampleHeightGrid,
  skirtDepthFor,
  tileIndexCount,
} from '../../src/terrain/meshBuilder';
import type { BuildTileMeshInput } from '../../src/terrain/meshBuilder';

const AOI = { west: 529000, south: 6109000, east: 554000, north: 6134000 };
const BASE_ELEVATION = 175;

function rampInput(vertices: number, tileSizeM: number, row = 0, col = 0): BuildTileMeshInput {
  const step = tileSizeM / (vertices - 1);
  const west = 529000 + col * tileSizeM;
  const north = 6134000 - row * tileSizeM;
  const heights = new Float32Array(vertices * vertices);
  for (let i = 0; i < vertices; i += 1) {
    for (let j = 0; j < vertices; j += 1) {
      // Linear ramp: h = 1.5 * x + 0.5 * z (metres, x = j*step, z = i*step).
      heights[i * vertices + j] = 1.5 * j * step + 0.5 * i * step;
    }
  }
  return {
    heights,
    vertices,
    tileSizeM,
    west,
    north,
    originE: 541500,
    originN: 6121500,
    baseElevation: BASE_ELEVATION,
    aoi: AOI,
  };
}

describe('skirt depth rule', () => {
  it('is 2% of tile size with a 3 m floor', () => {
    expect(skirtDepthFor(1000)).toBeCloseTo(20, 9);
    expect(skirtDepthFor(5000)).toBeCloseTo(100, 9);
    expect(skirtDepthFor(100)).toBeCloseTo(3, 9);
  });
});

describe('buildTileMesh vertex correctness', () => {
  const vertices = 51;
  const tileSizeM = 1000;
  const step = tileSizeM / (vertices - 1); // 20 m
  const payload = buildTileMesh(rampInput(vertices, tileSizeM));
  const surfaceCount = vertices * vertices;
  const skirtCount = 4 * vertices;

  it('produces surface + skirt vertex counts', () => {
    expect(payload.positions.length).toBe((surfaceCount + skirtCount) * 3);
    expect(payload.skirtFlags.length).toBe(surfaceCount + skirtCount);
    expect(payload.skirtSources.length).toBe(skirtCount);
    expect(payload.indices.length).toBe(tileIndexCount(vertices));
    expect(tileIndexCount(vertices)).toBe(6 * ((vertices - 1) ** 2 + 4 * (vertices - 1)));
  });

  it('places vertex (i, j) at (j*step, h, i*step) - heights are already local', () => {
    const i = 2;
    const j = 3;
    const idx = i * vertices + j;
    const expectedH = 1.5 * j * step + 0.5 * i * step;
    expect(payload.positions[idx * 3]).toBeCloseTo(j * step, 6);
    expect(payload.positions[idx * 3 + 1]).toBeCloseTo(expectedH, 6);
    expect(payload.positions[idx * 3 + 2]).toBeCloseTo(i * step, 6);
  });

  it('reports the scene-space corner offsets', () => {
    // lod tile (0,0): west 529000, north 6134000.
    expect(payload.cornerX).toBe(529000 - 541500);
    expect(payload.cornerZ).toBe(-(6134000 - 6121500));
  });

  it('assigns global AOI UVs from easting/northing', () => {
    // Vertex (0, 0) sits at easting 529000, northing 6134000.
    expect(payload.uvs[0]).toBeCloseTo(0, 6);
    expect(payload.uvs[1]).toBeCloseTo(1, 6);
    // Vertex (0, 50) sits at easting 530000 -> u = 1000/25000.
    const idx = 50;
    expect(payload.uvs[idx * 2]).toBeCloseTo(1000 / 25000, 6);
    // Vertex (50, 0): northing 6133000 -> v = 1 - 1000/25000.
    const idxV = 50 * vertices;
    expect(payload.uvs[idxV * 2 + 1]).toBeCloseTo(1 - 1000 / 25000, 6);
  });

  it('marks exactly the skirt vertices and pushes them down by the skirt depth', () => {
    let flagged = 0;
    for (let v = 0; v < payload.skirtFlags.length; v += 1) {
      if (payload.skirtFlags[v] === 1) {
        flagged += 1;
      } else {
        expect(v).toBeLessThan(surfaceCount);
      }
    }
    expect(flagged).toBe(skirtCount);
    expect(payload.skirtDepth).toBeCloseTo(skirtDepthFor(tileSizeM), 9);

    for (let s = 0; s < skirtCount; s += 1) {
      const dst = surfaceCount + s;
      const src = payload.skirtSources[s] ?? 0;
      expect(src).toBeLessThan(surfaceCount);
      expect(payload.positions[dst * 3]).toBeCloseTo(payload.positions[src * 3] ?? 0, 6);
      expect(payload.positions[dst * 3 + 2]).toBeCloseTo(payload.positions[src * 3 + 2] ?? 0, 6);
      expect(payload.positions[dst * 3 + 1]).toBeCloseTo(
        (payload.positions[src * 3 + 1] ?? 0) - payload.skirtDepth,
        6,
      );
      // Skirts inherit the border UVs and normals.
      expect(payload.uvs[dst * 2]).toBeCloseTo(payload.uvs[src * 2] ?? 0, 9);
      expect(payload.normals[dst * 3]).toBeCloseTo(payload.normals[src * 3] ?? 0, 6);
    }
  });

  it('computes analytic normals for a linear ramp at interiors and borders', () => {
    // heights = 1.5*x + 0.5*z (metres per metre) -> normal ∝ (-1.5, 1, -0.5).
    const a = 1.5;
    const b = 0.5;
    const len = Math.hypot(-a, 1, -b);
    for (const idx of [10 * vertices + 20, 0, vertices - 1, (vertices - 1) * vertices]) {
      expect(payload.normals[idx * 3]).toBeCloseTo(-a / len, 6);
      expect(payload.normals[idx * 3 + 1]).toBeCloseTo(1 / len, 6);
      expect(payload.normals[idx * 3 + 2]).toBeCloseTo(-b / len, 6);
    }
  });

  it('winds surface triangles counter-clockwise seen from +Y', () => {
    // Flat tile: the first triangle is (a, c, b); its geometric normal from
    // the right-hand rule must point +Y.
    const flat = buildTileMesh({
      ...rampInput(vertices, tileSizeM),
      heights: new Float32Array(vertices * vertices).fill(10),
    });
    const a = 0;
    const c = vertices;
    const b = 1;
    const ux = flat.positions[c * 3]! - flat.positions[a * 3]!; // x of (c - a)
    const uz = flat.positions[c * 3 + 2]! - flat.positions[a * 3 + 2]!; // z of (c - a)
    const vx = flat.positions[b * 3]! - flat.positions[a * 3]!; // x of (b - a)
    const vz = flat.positions[b * 3 + 2]! - flat.positions[a * 3 + 2]!; // z of (b - a)
    // y-component of (c - a) x (b - a) = uz*vx - ux*vz; a=(0,0), c=(0,s),
    // b=(s,0) gives s*s > 0, i.e. the normal points up.
    const normalY = uz * vx - ux * vz;
    expect(normalY).toBeGreaterThan(0);
    expect(flat.indices[0]).toBe(a);
    expect(flat.indices[1]).toBe(c);
    expect(flat.indices[2]).toBe(b);
  });

  it('keeps all indices inside the vertex range', () => {
    for (const index of payload.indices) {
      expect(index).toBeLessThan(surfaceCount + skirtCount);
    }
  });

  it('reuses compact Uint16 index templates because every tile stays under 65k vertices', () => {
    const t1 = getMergedIndexTemplate(51);
    const t2 = getMergedIndexTemplate(51);
    expect(t1).toBe(t2); // same instance
    expect(t1).toBeInstanceOf(Uint16Array);
    const tOther = getMergedIndexTemplate(126);
    expect(tOther).not.toBe(t1);
    expect(tOther).toBeInstanceOf(Uint16Array);
    expect(tOther.length).toBe(tileIndexCount(126));
    expect(getMergedIndexTemplate(201)).toBeInstanceOf(Uint16Array);
  });
});

describe('global UV monotonicity across tile borders', () => {
  it('matches u exactly at the shared border of horizontally adjacent tiles', () => {
    const left = buildTileMesh(rampInput(51, 1000, 0, 0));
    const right = buildTileMesh(rampInput(51, 1000, 0, 1));
    const n = 51;
    // Last surface column of the left tile vs first column of the right tile.
    for (let i = 0; i < n; i += 1) {
      const uLeft = left.uvs[(i * n + (n - 1)) * 2] ?? -1;
      const uRight = right.uvs[(i * n) * 2] ?? -2;
      expect(uRight - uLeft).toBeCloseTo(0, 9);
      // v must also be continuous across the border.
      expect(right.uvs[(i * n) * 2 + 1] ?? 0).toBeCloseTo(left.uvs[(i * n + (n - 1)) * 2 + 1] ?? 1, 9);
    }
  });

  it('is globally monotonic: u increases and v decreases with scene x/z', () => {
    // Sample the combined row-0 surface UVs of tiles (0,0), (0,1), (0,2).
    let lastU = -1;
    let lastV = Number.POSITIVE_INFINITY;
    for (let col = 0; col < 3; col += 1) {
      const p = buildTileMesh(rampInput(51, 1000, 0, col));
      for (let j = 0; j < 51; j += 1) {
        const u = p.uvs[j * 2] ?? 0;
        const v = p.uvs[j * 2 + 1] ?? 0;
        expect(u).toBeGreaterThanOrEqual(lastU - 1e-12);
        expect(v).toBeLessThanOrEqual(lastV + 1e-12);
        lastU = u;
        lastV = v;
      }
    }
    expect(lastU).toBeGreaterThan(0.11); // 3 km / 25 km
  });

  it('matches v exactly at the shared border of vertically adjacent tiles', () => {
    const top = buildTileMesh(rampInput(51, 1000, 0, 0));
    const bottom = buildTileMesh(rampInput(51, 1000, 1, 0));
    const n = 51;
    for (let j = 0; j < n; j += 1) {
      const vTop = top.uvs[((n - 1) * n + j) * 2 + 1] ?? -1;
      const vBottom = bottom.uvs[j * 2 + 1] ?? -2;
      expect(vBottom - vTop).toBeCloseTo(0, 9);
    }
  });
});

describe('sampleHeightGrid (bilinear)', () => {
  const vertices = 51;
  const step = 20;
  const heights = new Float32Array(vertices * vertices);
  for (let i = 0; i < vertices; i += 1) {
    for (let j = 0; j < vertices; j += 1) {
      heights[i * vertices + j] = 10 * i + 100 + j; // h(i, j) = 100 + 10i + j
    }
  }

  it('returns exact values at grid points', () => {
    expect(sampleHeightGrid(heights, vertices, step, 0, 0)).toBe(100);
    expect(sampleHeightGrid(heights, vertices, step, 3 * step, 5 * step)).toBeCloseTo(
      100 + 10 * 5 + 3,
      6,
    );
    // Edge clamping at the far corner.
    expect(sampleHeightGrid(heights, vertices, step, 1e6, 1e6)).toBeCloseTo(
      100 + 10 * (vertices - 1) + (vertices - 1),
      6,
    );
  });

  it('bilinearly interpolates between grid points', () => {
    // Centre of cell (i=0..1, j=0..1): average of 100, 101, 110, 111 = 105.5.
    expect(sampleHeightGrid(heights, vertices, step, step / 2, step / 2)).toBeCloseTo(105.5, 6);
    // Quarter point: 0.25 in i, 0.75 in j -> 100*? verify linear formula:
    expect(sampleHeightGrid(heights, vertices, step, 0.75 * step, 0.25 * step)).toBeCloseTo(
      100 + 10 * 0.25 + 0.75,
      6,
    );
  });
});
