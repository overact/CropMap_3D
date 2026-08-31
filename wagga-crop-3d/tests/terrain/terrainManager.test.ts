import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TerrainTileManager } from '../../src/terrain/TerrainTileManager';
import { FakeTerrainWorker, MANIFEST, MANIFEST_URL, fixtureFetch, syntheticElevation } from './fixtures';
import type { TerrainTileManagerOptions } from '../../src/terrain/TerrainTileManager';

function makeManager(overrides: Partial<TerrainTileManagerOptions> = {}): {
  manager: TerrainTileManager;
  workers: FakeTerrainWorker[];
} {
  const workers: FakeTerrainWorker[] = [];
  const manager = new TerrainTileManager({
    manifest: MANIFEST,
    manifestUrl: MANIFEST_URL,
    workerFactory: () => {
      const w = new FakeTerrainWorker();
      workers.push(w);
      return w;
    },
    fetchImpl: fixtureFetch(),
    concurrency: 4,
    ...overrides,
  });
  return { manager, workers };
}

describe('TerrainTileManager', () => {
  it('enables the edge skirts and keeps the surface front-side only (task 8)', () => {
    const { manager } = makeManager();
    // Skirts must render so LOD seams / the AOI near edge never expose the
    // terrain underside; DoubleSide so the wall shades from both sides.
    expect(manager.skirtMaterial.visible).toBe(true);
    expect(manager.skirtMaterial.side).toBe(THREE.DoubleSide);
    // The surface material (default when no override is injected) culls
    // backfaces — the textured underside must never be drawn.
    expect(manager.material.side).toBe(THREE.FrontSide);
    manager.dispose();
  });

  it('loadTile decodes + meshes a tile through the worker pipeline', async () => {
    const { manager } = makeManager();
    const payload = await manager.loadTile(1, 0, 0); // lod20 tile (0,0)
    expect(payload.vertices).toBe(51);
    expect(payload.step).toBeCloseTo(20, 9);
    expect(payload.heights.length).toBe(51 * 51);
    expect(payload.positions.length).toBe((51 * 51 + 4 * 51) * 3);
    expect(payload.heights[0] ?? 0).toBeCloseTo(syntheticElevation(529000, 6134000), 2);
    // lod tile (0,0): west 529000, north 6134000.
    expect(payload.cornerX).toBeCloseTo(-12500, 6);
    expect(payload.cornerZ).toBeCloseTo(-12500, 6);
    manager.dispose();
  });

  it('sampleHeight bilinearly samples the finest loaded LOD', async () => {
    const { manager } = makeManager();
    // Point inside lod tile (0,0): easting 529500, northing 6133500.
    const local = { x: 529500 - 541500, z: -(6133500 - 6121500) };
    expect(manager.sampleHeight(local.x, local.z)).toBeUndefined();
    await manager.loadTile(1, 0, 0);
    expect(manager.sampleHeight(local.x, local.z)).toBeCloseTo(
      syntheticElevation(529500, 6133500),
      1,
    );
    // Outside the AOI -> undefined.
    expect(manager.sampleHeight(13000, 0)).toBeUndefined();
    expect(manager.sampleHeight(0, -13000)).toBeUndefined();
    // Inside the AOI but in a tile that is not loaded -> undefined.
    const unloaded = { x: 553500 - 541500, z: -(6133500 - 6121500) };
    expect(manager.sampleHeight(unloaded.x, unloaded.z)).toBeUndefined();
    manager.dispose();
  });

  it('loads all 25 overview blocks distance-prioritised with a concurrency cap', async () => {
    const { manager } = makeManager();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 14000, 21000); // far south, high up
    manager.update(camera);
    const stats = manager.stats();
    expect(stats.inFlight).toBe(4); // concurrency cap
    expect(stats.queued).toBe(21); // rest of the 25 overview blocks
    await manager.whenIdle();
    expect(manager.hasMesh('overview40/0:0')).toBe(true);
    expect(manager.root.children.length).toBe(25);
    const overviewMesh = manager.root.getObjectByName('overview40/0:0') as THREE.Mesh;
    expect(overviewMesh).toBeDefined();
    expect(Array.isArray(overviewMesh.material)).toBe(true);
    expect(overviewMesh.geometry.groups.length).toBe(2);
    // Task 8: skirts render again — they plug the LOD seams / AOI near edge
    // so the terrain underside is no longer visible from below the mountains.
    expect((overviewMesh.material as THREE.Material[])[1]?.visible).toBe(true);
    // overview (0,0) corner: west 529000, north 6134000.
    expect(overviewMesh.position.x).toBeCloseTo(-12500, 6);
    expect(overviewMesh.position.z).toBeCloseTo(-12500, 6);
    // Heights now sample from the overview grid anywhere in the AOI.
    expect(manager.sampleHeight(0, 0)).toBeCloseTo(syntheticElevation(541500, 6121500), 1);
    manager.dispose();
  });

  it('swaps a 5 km block for its 25 children and picks per-tile LODs', async () => {
    const { manager } = makeManager();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 800, 0); // centre of overview block (2,2), low altitude
    manager.update(camera);
    await manager.whenIdle();

    const state = manager.getBlockState('2:2');
    expect(state?.wantChildren).toBe(true);
    expect(state?.childrenActive).toBe(true);
    expect(state?.childrenReady).toBe(25);
    // The child containing the camera: distance 0 < 1.2 km, alt 800 < 1.5 km.
    expect(state?.childLods['12:12']).toBe('lod05');
    // A child 2.1 km away: lod10.
    expect(state?.childLods['10:10']).toBe('lod10');
    // Overview block is hidden entirely once all children are ready.
    const overview = manager.root.getObjectByName('overview40/2:2');
    expect(overview?.visible).toBe(false);
    const child = manager.root.getObjectByName('lod05/12:12');
    expect(child?.visible).toBe(true);
    manager.dispose();
  });

  it('never requests lod05 under the LOW_POWER profile', async () => {
    const { manager } = makeManager();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 800, 0);
    manager.update(camera, 'LOW_POWER');
    await manager.whenIdle();
    const state = manager.getBlockState('2:2');
    expect(state?.childLods['12:12']).toBe('lod10');
    manager.dispose();
  });

  it('unloads children above 5.5 km and shows the overview again (hysteresis)', async () => {
    const { manager } = makeManager();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 800, 0);
    manager.update(camera);
    await manager.whenIdle();
    expect(manager.getBlockState('2:2')?.childrenActive).toBe(true);
    const childCountBefore = manager.stats().meshes;

    camera.position.set(0, 14000, 21000); // far away
    manager.update(camera);
    const state = manager.getBlockState('2:2');
    expect(state?.wantChildren).toBe(false);
    expect(state?.childrenActive).toBe(false);
    // Child payloads/meshes for the block were released.
    expect(manager.cache.has('lod20/12:12')).toBe(false);
    expect(manager.cache.has('lod05/12:12')).toBe(false);
    const overview = manager.root.getObjectByName('overview40/2:2');
    expect(overview?.visible).toBe(true);
    // Total meshes dropped back (only overview blocks remain).
    expect(manager.stats().meshes).toBeLessThan(childCountBefore);
    await manager.whenIdle();
    manager.dispose();
  });

  it('keeps state unchanged inside the 4.5-5.5 km hysteresis band', async () => {
    const { manager } = makeManager();
    const camera = new THREE.PerspectiveCamera();
    // ~4.8 km south of block (2,2) box: inside the band for an inactive block.
    camera.position.set(0, 500, 7300);
    manager.update(camera);
    expect(manager.getBlockState('2:2')?.wantChildren).toBe(false);
    manager.dispose();
  });

  it('unloadBlock frees mesh, geometry and payload', async () => {
    const { manager } = makeManager();
    await manager.loadTile(0, 0, 0);
    expect(manager.hasMesh('overview40/0:0')).toBe(true);
    expect(manager.cache.has('overview40/0:0')).toBe(true);
    const mesh = manager.root.getObjectByName('overview40/0:0');
    expect(mesh).toBeDefined();
    manager.unloadBlock('0:0');
    expect(manager.hasMesh('overview40/0:0')).toBe(false);
    expect(manager.cache.has('overview40/0:0')).toBe(false);
    expect(manager.root.getObjectByName('overview40/0:0')).toBeUndefined();
    // Sampling a point only covered by that block now fails.
    expect(manager.sampleHeight(-12000, -12000)).toBeUndefined();
    manager.dispose();
  });

  it('records failed tiles and allows retries after clearFailures', async () => {
    let failTile55 = true;
    const base = fixtureFetch();
    const { manager } = makeManager({
      fetchImpl: (async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (failTile55 && url.includes('lod20/tile_5_5')) {
          return new Response('boom', { status: 500 });
        }
        return base(input);
      }) as unknown as typeof fetch,
    });
    await expect(manager.loadTile(1, 5, 5)).rejects.toThrow(/tile fetch failed/);
    // Retries are blocked until failures are cleared...
    await expect(manager.loadTile(1, 5, 5)).rejects.toThrow(/tile fetch failed/);
    manager.clearFailures();
    failTile55 = false;
    const payload = await manager.loadTile(1, 5, 5);
    expect(payload.heights.length).toBe(51 * 51);
    manager.dispose();
  });

  it('dispose terminates the worker and rejects later loads', async () => {
    const { manager, workers } = makeManager();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 14000, 21000);
    manager.update(camera);
    manager.dispose();
    expect(workers.every((w) => w.terminated)).toBe(true);
    expect(manager.root.children.length).toBe(0);
    manager.update(camera); // no-op, must not throw
    await expect(manager.loadTile(1, 0, 0)).rejects.toThrow(/disposed/);
  });
});
