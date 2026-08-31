# Terrain subsystem

CPU-meshed terrain for the Wagga 25 km AOI. Binding data contract:
`docs/data-formats.md` — EPSG:7855 AOI (west 529000, south 6109000, east
554000, north 6134000), scene origin (541500, 6121500), `localX = easting -
541500`, `localZ = -(northing - 6121500)` (north = −Z), `localY = elevation -
baseElevation`.

## Files

| File | Role |
| --- | --- |
| `TerrainBackend.ts` | `TerrainBackend` interface + shared types (payload, worker protocol, thresholds) |
| `coordinates.ts` | Pure EPSG:7855 <-> local X/Z + global AOI UV conversion |
| `manifest.ts` | Zod schema + parsing for `terrain_manifest.json` |
| `tileDecode.ts` | `DecompressionStream('deflate')` inflate + uint16 LE -> metres |
| `meshBuilder.ts` | Pure tile meshing (positions/normals/UVs/indices/skirts), reusable index templates, bilinear sampling |
| `lod.ts` | Pure LOD selection + hysteresis + box-distance helpers |
| `TerrainCache.ts` | LRU payload cache with byte budget (default 256 MB) |
| `TerrainTileManager.ts` | Priority queue, worker plumbing, overview/children state machine, `sampleHeight` |
| `CpuMeshTerrainBackend.ts` | `TerrainBackend` implementation; real worker factory |
| `CameraPresetManager.ts` | 5 named presets, EPSG:7855 authored, animated transitions |
| `index.ts` | `createTerrainLayer(scene, manifestUrl, opts)` integration entry |
| `../workers/terrain.worker.ts` | Decode + mesh building off the main thread (transfers back) |

## Usage (App integration)

```ts
import * as THREE from 'three';
import { createTerrainLayer, CameraPresetManager } from './terrain';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';

// after scene + camera + controls exist:
const terrain = await createTerrainLayer(scene, './data/wagga-2021/terrain/terrain_manifest.json', {
  budgetBytes: 256 * 1024 * 1024, // LRU budget (default)
  concurrency: 6,                 // max tile builds in flight (default)
});

// per frame, before renderer.render:
terrain.update(camera, renderProfile); // 'LOW_POWER' never requests lod05

// picking:
const h = terrain.sampleHeight(localX, localZ); // bilinear, finest loaded LOD

// camera presets (MapControls-driven):
const presets = new CameraPresetManager(camera, controls);
presets.applyPreset('regional-overview', { immediate: true }); // initial camera
// ...on keypress/UI click:
presets.applyPreset('city-farmland');        // animated ~1.5 s, ease in-out
presets.update(deltaSeconds);                // call each frame while animating

// teardown:
terrain.dispose(); // terminates worker, disposes geometries/material, clears cache
```

`App.ts` keeps ownership of renderer/scene/camera/MapControls; the terrain
layer only needs the scene object and the camera position per frame.

## Terrain hierarchy & LOD policy

- **Base**: 25 overview blocks (5×5 of 5 km, 40 m grid, 126×126 vertices).
  Requested first, distance-prioritised.
- **Children**: below 4.5 km to a block (box distance), its 25 child 1 km
  tiles start loading (lod20/lod10/lod05, 51/101/201 vertices). The overview
  block is **hidden entirely** only once **all 25 children** are ready.
  Children are unloaded again above 5.5 km (hysteresis band 4.5–5.5 km).
- **Child LOD** (`lod.ts`, tunable in `TerrainBackend.ts`):
  - lod05 when distance < 1.2 km **and** altitude < 1.5 km,
  - lod10 when distance < 3.5 km,
  - else lod20. `LOW_POWER` never requests lod05 (clamps to lod10).
- **Skirts**: every tile (overview + children) carries a downward-extruded
  border ring so cracks between different-LOD neighbours are never visible —
  neighbour LOD differences are deliberately *not* enforced. Skirt depth =
  2% of tile size, min 3 m (`skirtDepthFor`); each edge duplicates all N
  border vertices (4N skirt vertices/tile), wound to face outward, with
  normals/UVs copied from the border source.

## Performance notes

- Reusable index templates per (vertices) size: surface + skirt indices are
  identical for every tile of a level; only a cheap `slice()` copy per mesh.
- LRU cache of decoded payloads (positions/normals/UVs/indices/heights) with
  byte budget → re-entering an area re-meshes without a worker round trip;
  geometry dispose only frees GPU buffers.
- Worker returns typed arrays via transferables (zero-copy); UVs are global
  AOI UVs (`u = (easting-529000)/25000`, `v = 1 - (6134000-northing)/25000`)
  so the 2500×2500 RGB texture maps seamlessly across tiles.
- Failed tiles are recorded and not retried automatically; call
  `manager.clearFailures()` to allow a retry.

## Testing

`tests/terrain/*` covers: coordinate round trip, tile decode (real
zlib/DecompressionStream round trip), mesh vertex/UV/skirt correctness,
global-UV monotonicity across tile borders, LRU eviction, pure LOD table,
manager end-to-end with synthetic manifest + zlib tiles (mocked fetch +
fake worker), camera presets and the `createTerrainLayer` path.
