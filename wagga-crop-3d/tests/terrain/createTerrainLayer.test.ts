import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createTerrainLayer } from '../../src/terrain';
import { FakeTerrainWorker, MANIFEST, MANIFEST_URL, fixtureFetch, syntheticElevation } from './fixtures';

function makeLayerOptions(): {
  options: Parameters<typeof createTerrainLayer>[2];
  workers: FakeTerrainWorker[];
} {
  const workers: FakeTerrainWorker[] = [];
  return {
    options: {
      fetchImpl: fixtureFetch(),
      workerFactory: () => {
        const w = new FakeTerrainWorker();
        workers.push(w);
        return w;
      },
      concurrency: 3,
      onLoadError: () => undefined,
    },
    workers,
  };
}

describe('createTerrainLayer (mocked fetch, fake worker)', () => {
  it('loads + validates the manifest and wires the backend', async () => {
    const scene = new THREE.Group();
    const { options, workers } = makeLayerOptions();
    const layer = await createTerrainLayer(scene, MANIFEST_URL, options);
    expect(layer.manifest.baseElevation).toBe(MANIFEST.baseElevation);
    expect(scene.children).toContain(layer.object);
    expect(workers.length).toBe(1);
    layer.dispose();
  });

  it('rejects manifests that fail zod validation', async () => {
    const scene = new THREE.Group();
    const { options } = makeLayerOptions();
    const broken = { ...MANIFEST, levels: { ...MANIFEST.levels, lod20: { res: 20 } } };
    await expect(
      createTerrainLayer(scene, MANIFEST_URL, {
        ...options,
        fetchImpl: fixtureFetch(broken),
      }),
    ).rejects.toThrow(/failed schema validation/);
  });

  it('rejects when the manifest fetch fails', async () => {
    const scene = new THREE.Group();
    const { options } = makeLayerOptions();
    await expect(
      createTerrainLayer(scene, MANIFEST_URL, {
        ...options,
        fetchImpl: (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/manifest fetch failed/);
  });

  it('loadBlock returns a parented, ready terrain mesh; sampling works', async () => {
    const scene = new THREE.Group();
    const { options } = makeLayerOptions();
    const layer = await createTerrainLayer(scene, MANIFEST_URL, options);

    const block = await layer.backend.loadBlock('0:0', 0);
    expect(block).toBeInstanceOf(THREE.Mesh);
    expect(block.parent).toBe(layer.object);
    const mesh = block as THREE.Mesh;
    expect(mesh.geometry.getAttribute('position').count).toBe(126 * 126 + 4 * 126);
    expect(mesh.geometry.getIndex()).not.toBeNull();
    // overview (0,0) corner.
    expect(block.position.x).toBeCloseTo(-12500, 6);
    expect(block.position.z).toBeCloseTo(-12500, 6);

    // Height sampling against the loaded block.
    const local = { x: 529500 - 541500, z: -(6133500 - 6121500) };
    expect(layer.sampleHeight(local.x, local.z)).toBeCloseTo(
      syntheticElevation(529500, 6133500),
      1,
    );
    layer.dispose();
  });

  it('update() drives auto loading and dispose() cleans everything up', async () => {
    const scene = new THREE.Group();
    const { options, workers } = makeLayerOptions();
    const layer = await createTerrainLayer(scene, MANIFEST_URL, options);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 14000, 21000);

    layer.update(camera, 'STANDARD');
    await layer.backend.manager.whenIdle();
    expect(layer.backend.stats().meshes).toBe(25);

    layer.dispose();
    expect(scene.children).not.toContain(layer.object);
    expect(workers.every((w) => w.terminated)).toBe(true);
    expect(layer.backend.stats().meshes).toBe(0);
  });
});
