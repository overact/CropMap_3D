import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { CropInstanceManager, type InstanceManifest } from "./CropInstanceManager";

async function compressRecords(records: number[][]): Promise<ArrayBuffer> {
  const data = new Float32Array(records.flat());
  const stream = new Blob([data.buffer]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Response(stream).arrayBuffer();
}

function response(body: ArrayBuffer | string, json = false): Response {
  return new Response(body, {
    status: 200,
    headers: json ? { "content-type": "application/json" } : undefined,
  });
}

function deferredResponse(): {
  promise: Promise<Response>;
  resolve: (response: Response) => void;
} {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeManifest(
  key: string,
  instances: number,
  tileRow = 7,
  tileCol = 17,
): InstanceManifest {
  return {
    focusArea: { blockRow: 3, blockCol: 8 },
    recordBytes: 20,
    totalInstances: instances,
    tiles: { [key]: { instances, tileRow, tileCol } },
  };
}

function visibleCounts(manager: CropInstanceManager): number[] {
  return manager.root.children.map((child) => (child as THREE.InstancedMesh).count);
}

async function settleTiles(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 30));
}

describe("CropInstanceManager", () => {
  it("switches a vertically-dollied camera from near blades to sparse markers", async () => {
    const key = "cereal/tile_7_17.bin.zlib";
    const manifest = makeManifest(key, 4);
    const records = await compressRecords([
      [4500, -5500, 8, 0, 1],
      [4510, -5500, 8, 0.5, 1],
      [4520, -5500, 8, 1, 1],
      [4530, -5500, 8, 1.5, 1],
    ]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith("manifest.json")
        ? response(JSON.stringify(manifest), true)
        : response(records)) as typeof fetch;

    try {
      const manager = new CropInstanceManager({ sampleTerrainHeight: () => 8 });
      await manager.load("/instances");
      manager.setEnabled(true);
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(4515, 20, -5490);
      camera.lookAt(4515, 0, -5500);
      await manager.update(camera, new THREE.Vector3(4515, 0, -5500));
      await settleTiles();
      expect(visibleCounts(manager)).toContain(20);
      const nearMeshes = manager.root.children.filter(
        (child) => (child as THREE.InstancedMesh).count > 0,
      ) as THREE.InstancedMesh[];
      const nearOutline = nearMeshes.find((mesh) => mesh.name.includes("crop-outline"));
      expect(nearOutline).toBeDefined();
      expect(nearOutline!.instanceMatrix).toBe(
        nearMeshes.find((mesh) => !mesh.name.includes("crop-outline"))!.instanceMatrix,
      );

      camera.position.y = 1200;
      camera.lookAt(4515, 0, -5500);
      await manager.update(camera, new THREE.Vector3(4515, 0, -5500));
      expect(visibleCounts(manager)).not.toContain(20);
      expect(manager.instanceCount).toBeGreaterThan(0);
      expect(manager.instanceCount).toBeLessThanOrEqual(4);
      manager.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("loads and retains the viewed crop tile when the camera is far behind the target", async () => {
    const key = "broadleaf/tile_7_17.bin.zlib";
    const manifest = makeManifest(key, 3);
    const records = await compressRecords([
      [4500, -5500, 8, 0, 1],
      [4510, -5500, 8, 0.5, 1],
      [4520, -5500, 8, 1, 1],
    ]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith("manifest.json")
        ? response(JSON.stringify(manifest), true)
        : response(records)) as typeof fetch;

    try {
      const manager = new CropInstanceManager({ sampleTerrainHeight: () => 8 });
      await manager.load("/instances");
      manager.setEnabled(true);
      const target = new THREE.Vector3(4510, 0, -5500);
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(4510, 1500, -8500);
      camera.lookAt(target);
      await manager.update(camera, target);
      await settleTiles();
      expect(manager.loadedTileCount).toBe(1);
      expect(manager.instanceCount).toBeGreaterThan(0);
      // Far views use one global marker mesh per crop group; the outline is
      // reserved for near-range stands to keep far draw calls low.
      const marker = manager.root.children.find(
        (child) => (child as THREE.InstancedMesh).count > 0,
      ) as THREE.InstancedMesh;
      expect(marker).toBeDefined();
      expect(marker.name).not.toContain("crop-outline");
      manager.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("keeps the latest profile when an older manifest request finishes late", async () => {
    const key = "cereal/tile_7_17.bin.zlib";
    const manifest = makeManifest(key, 3);
    const oldManifest = deferredResponse();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("manifest.json")) return oldManifest.promise;
      throw new Error("tile fetch not expected");
    }) as typeof fetch;

    try {
      const manager = new CropInstanceManager();
      const loading = manager.load("/instances", false);
      manager.setLowPower(true);
      oldManifest.resolve(response(JSON.stringify(manifest), true));
      await loading;
      expect(manager.isLowPower).toBe(true);
      manager.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not mix a pending tile from an older successful load into a replacement manifest", async () => {
    const oldKey = "cereal/tile_7_17.bin.zlib";
    const newKey = "grass/tile_7_17.bin.zlib";
    const oldManifest = makeManifest(oldKey, 1);
    const newManifest = makeManifest(newKey, 1);
    const oldTile = deferredResponse();
    const newRecords = await compressRecords([[4510, -5500, 8, 0, 1]]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/old/manifest.json") return response(JSON.stringify(oldManifest), true);
      if (url === "/new/manifest.json") return response(JSON.stringify(newManifest), true);
      if (url === `/old/${oldKey}`) return oldTile.promise;
      if (url === `/new/${newKey}`) return response(newRecords);
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;

    try {
      const manager = new CropInstanceManager({ sampleTerrainHeight: () => 8 });
      await manager.load("/old");
      manager.setEnabled(true);
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(4510, 20, -5490);
      const target = new THREE.Vector3(4510, 0, -5500);
      camera.lookAt(target);
      await manager.update(camera, target);
      await manager.load("/new");
      await manager.update(camera, target);
      await settleTiles();
      oldTile.resolve(response(newRecords));
      await settleTiles();
      expect(manager.loadedTileCount).toBe(1);
      const visibleGeometries = manager.root.children
        .filter((child) => (child as THREE.InstancedMesh).count > 0)
        .map((child) => (child as THREE.InstancedMesh).geometry);
      // Exactly two geometries may render: the grass stand silhouette and the
      // cheap grass far-marker silhouette. A late-arriving cereal tile must
      // never join them.
      expect(new Set(visibleGeometries.map((geometry) => geometry.uuid)).size).toBe(2);
      manager.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not install models or manifest after dispose during load", async () => {
    const manifest = makeManifest("grass/tile_7_17.bin.zlib", 1);
    const late = deferredResponse();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => late.promise) as typeof fetch;

    try {
      const manager = new CropInstanceManager();
      const loading = manager.load("/instances");
      manager.dispose();
      late.resolve(response(JSON.stringify(manifest), true));
      await loading;
      expect(manager.isLoaded).toBe(false);
      expect(manager.root.children).toHaveLength(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("respects one global near-blade budget and low-power matrix capacities", async () => {
    const keys = [
      "cereal/tile_7_17.bin.zlib",
      "cereal/tile_7_18.bin.zlib",
    ];
    const manifest: InstanceManifest = {
      focusArea: { blockRow: 3, blockCol: 8 },
      recordBytes: 20,
      totalInstances: 8,
      tiles: {
        [keys[0]!]: { instances: 4, tileRow: 7, tileCol: 17 },
        [keys[1]!]: { instances: 4, tileRow: 7, tileCol: 17 },
      },
    };
    const records = await compressRecords([
      [4500, -5500, 8, 0, 1],
      [4510, -5500, 8, 0.5, 1],
      [4520, -5500, 8, 1, 1],
      [4530, -5500, 8, 1.5, 1],
    ]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith("manifest.json")
        ? response(JSON.stringify(manifest), true)
        : response(records)) as typeof fetch;

    try {
      const manager = new CropInstanceManager({
        sampleTerrainHeight: () => 8,
        maxNearBladesStandard: 10,
      });
      await manager.load("/instances", true);
      manager.setEnabled(true);
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(5000, 20, -5490);
      camera.lookAt(5000, 0, -5500);
      await manager.update(camera, new THREE.Vector3(5000, 0, -5500));
      await settleTiles();
      expect(manager.nearInstanceCount).toBeLessThanOrEqual(10);
      expect(manager.allocatedNearCapacity).toBe(16); // 8 records × 2 low-power blades
      manager.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("loads altitude-normalised, vertically capped crop markers in the regional overview", async () => {
    const key = "cereal/tile_7_17.bin.zlib";
    const manifest = makeManifest(key, 4);
    const records = await compressRecords([
      [4500, -5500, 8, 0, 1],
      [4510, -5500, 8, 0.5, 1],
      [4520, -5500, 8, 1, 1],
      [4530, -5500, 8, 1.5, 1],
    ]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith("manifest.json")
        ? response(JSON.stringify(manifest), true)
        : response(records)) as typeof fetch;

    try {
      const manager = new CropInstanceManager({ sampleTerrainHeight: () => 8 });
      await manager.load("/instances", true);
      manager.setDensity(0.3);
      manager.setEnabled(true);
      const camera = new THREE.PerspectiveCamera(50, 1.6, 1, 100000);
      camera.position.set(0, 14000, 21000);
      const target = new THREE.Vector3(0, 0, -1500);
      camera.lookAt(target);
      await manager.update(camera, target);
      await settleTiles();
      expect(manager.loadedTileCount).toBe(1);
      expect(manager.instanceCount).toBeGreaterThan(0);
      const marker = manager.root.children
        .map((child) => child as THREE.InstancedMesh)
        .find((mesh) => mesh.count > 0);
      expect(marker?.boundingBox).not.toBeNull();
      // Amendment 2025-08: markers track camera altitude (~140 m target at
      // 14 km) and the applied scale is clamped so height never exceeds the
      // 150 m cap — clearly visible from far, never unbounded needles.
      const markerHeight = marker!.boundingBox!.max.y - marker!.boundingBox!.min.y;
      expect(markerHeight).toBeGreaterThan(110);
      expect(markerHeight).toBeLessThanOrEqual(150.5);
      manager.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("renders zero crop instances when density is zero", async () => {
    const key = "grass/tile_7_17.bin.zlib";
    const manifest = makeManifest(key, 2);
    const records = await compressRecords([
      [4500, -5500, 8, 0, 1],
      [4510, -5500, 8, 0.5, 1],
    ]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith("manifest.json")
        ? response(JSON.stringify(manifest), true)
        : response(records)) as typeof fetch;

    try {
      const manager = new CropInstanceManager({ sampleTerrainHeight: () => 8 });
      await manager.load("/instances");
      manager.setDensity(0);
      manager.setEnabled(true);
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(4500, 20, -5490);
      camera.lookAt(4500, 0, -5500);
      await manager.update(camera, new THREE.Vector3(4500, 0, -5500));
      await settleTiles();
      expect(manager.instanceCount).toBe(0);
      manager.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("lazily loads only local tiles in a zoomed view and expands at overview", async () => {
    const nearKey = "cereal/tile_7_17.bin.zlib";
    const farKey = "cereal/tile_0_0.bin.zlib";
    const manifest: InstanceManifest = {
      focusArea: { blockRow: 3, blockCol: 8 },
      recordBytes: 20,
      totalInstances: 8,
      tiles: {
        [nearKey]: { instances: 4, tileRow: 7, tileCol: 17 },
        [farKey]: { instances: 4, tileRow: 0, tileCol: 0 },
      },
    };
    const nearRecords = await compressRecords([
      [4500, -5500, 8, 0, 1],
      [4510, -5500, 8, 0.5, 1],
      [4520, -5500, 8, 1, 1],
      [4530, -5500, 8, 1.5, 1],
    ]);
    const farRecords = await compressRecords([
      [-12000, -12000, 8, 0, 1],
      [-11990, -12000, 8, 0.5, 1],
      [-11980, -12000, 8, 1, 1],
      [-11970, -12000, 8, 1.5, 1],
    ]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("manifest.json")) return response(JSON.stringify(manifest), true);
      return response(url.includes("tile_0_0") ? farRecords : nearRecords);
    }) as typeof fetch;

    try {
      const manager = new CropInstanceManager({ sampleTerrainHeight: () => 8 });
      await manager.load("/instances");
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(4515, 20, -5490);
      const target = new THREE.Vector3(4515, 0, -5500);
      camera.lookAt(target);
      // Track the close-up view while disabled, then enable there.
      await manager.update(camera, target);
      manager.setEnabled(true);
      await manager.update(camera, target);
      await settleTiles();
      expect(manager.loadedTileCount).toBe(1);
      const closeupInstances = manager.instanceCount;
      expect(closeupInstances).toBeGreaterThan(0);

      camera.position.set(0, 14000, 21000);
      const overviewTarget = new THREE.Vector3(0, 0, -1500);
      camera.lookAt(overviewTarget);
      await manager.update(camera, overviewTarget);
      await settleTiles();
      expect(manager.loadedTileCount).toBe(2);
      expect(manager.instanceCount).toBeLessThan(closeupInstances);
      manager.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
