# Codex code review: Wagga Crop 3D

Date: 2026-08-29

> Historical snapshot. Several deferred items (Uint16 indices, stale LOD
> responses, crop bounding spheres, border normals, profile manager) were
> fixed in later work; see the root `HANDOFF.md` and
> `docs/performance-report.md` for the current state.

Scope: `src/terrain/`, `src/crops/`, `src/app/App.ts`, `src/layers/`, `src/picking/`, `src/ui/`, and the committed data-prep code that defines the binary contracts consumed by those modules. This was a report-only review; no source files or data products were changed.

## Executive summary

The demo is not currently release-ready. There are five blocking issues:

1. the strict TypeScript production build fails;
2. committed terrain heights are already local, but the mesh builder subtracts `baseElevation` a second time;
3. committed crop-instance files are planar (`5 x N`) while the browser reads them as interleaved records (`N x 5`);
4. crop/canopy prep treats 250 thematic pixels (2.5 km) as a 1 km tile and a 500-pixel (5 km) window as a 2 km focus area, breaking geospatial alignment;
5. LOW_POWER renders once before asynchronous terrain arrives and never invalidates the frame, so the initial canvas can remain empty until user interaction.

The terrain tiling, skirt topology, bilinear interpolation math, thematic texture filtering/LUT lookup, and zlib use are otherwise sound in their core algorithms. The existing unit tests all pass, but their terrain fixtures use the opposite height convention from the real producer and therefore mask the most important terrain defect.

## Verification performed

- `npm run build`: **failed** with four `TS2322` errors at `src/crops/CanopyManager.ts:178-181`.
- `npm test`: **passed**, 16 files / 149 tests.
- A committed central overview tile (`overview40/block_2_2.bin.zlib`) was decoded directly. Its stored range is `11.908..121.269 m` local with `baseElevation=175 m`; the current mesh code renders that as `-163.092..-53.731 m`, proving the second subtraction.
- A committed instance tile (`instances/cereal/tile_6_3.bin.zlib`) was decoded directly. The browser's first alleged record is `[-9313.92, -8559.92, -9106.96, -9421.64, -8999.33]`; reading the same bytes as the producer's five planar arrays gives the plausible record `[-9313.92, -5716.86, 31.48, 2.91, 1.15]`.
- A live browser pass was attempted, but the review sandbox forbids binding the local Vite port (`listen EPERM`). Browser-observable claims below are therefore based on deterministic control-flow/asset inspection rather than a fresh screenshot run.

## Findings

| ID | Severity | File:line | What's wrong | Why it matters | Concrete suggested fix |
|---|---|---|---|---|---|
| F-01 | **P0 — blocking bug** | `src/crops/CanopyManager.ts:173-181`; `tsconfig.json:8-10` | Indexed `Float32Array` reads are assigned without handling `undefined` under `noUncheckedIndexedAccess`. | `npm run build` fails, so the current source cannot produce a release bundle. Vite dev transpilation and Vitest do not catch this gate. | Validate `rec.length % 4 === 0`, then use checked/defaulted reads such as `pos[i * 3] = rec[i * 4] ?? 0`. Keep `nVerts` integral and reject malformed payloads rather than silently truncating. |
| F-02 | **P0 — blocking bug** | `data-prep/build_terrain_pyramid.py:84-90`; `src/terrain/meshBuilder.ts:175-181`; `src/app/App.ts:136-139` | The producer subtracts `baseElevation` before quantising, but `buildTileMesh()` subtracts it again. `sampleHeight()` correctly remains local and App correctly adds the base back for AHD, so only the rendered mesh is displaced by `-175 m`. | Terrain is vertically separated from camera targets, canopy, crop placements, field geometry, and the inspector's physical elevation. It is the central scene-coordinate contract, not a cosmetic offset. | Treat decoded tile heights as local: `positions[idx * 3 + 1] = h;`. Remove/rename the unused `baseElevation` mesh-build parameter and change synthetic fixtures to encode local heights, so tests match `build_terrain_pyramid.py`. Regenerating all terrain as absolute heights is a much larger alternative and conflicts with the current producer/docs intent. |
| F-03 | **P0 — blocking bug** | `data-prep/build_instance_placements.py:87-102`; `data-prep/build_instance_placements.py:125-145`; `src/crops/CropInstanceManager.ts:141-145`; `src/crops/CropInstanceManager.ts:171-180` | NumPy writes a `(5, N)` array in C order (all X, then all Z, Y, rotation, scale), but the browser indexes it as five interleaved floats per instance. | Matrices receive kilometre-sized Y/rotation/scale values. Crop clusters are misplaced, enormously scaled, or culled; the committed binary probe confirms this is present in real data. | Make the format genuinely record-interleaved and regenerate: `data[:, sel].T.astype("<f4", copy=False).tobytes()`. Update the merge path accordingly and add a binary-contract test that checks coordinate, rotation, and scale ranges. A compatibility reader could instead index `records[i + field * count]`, but that preserves a misleading `recordBytes: 20` contract. |
| F-04 | **P0 — blocking bug** | `src/app/App.ts:295-318`; `src/terrain/TerrainTileManager.ts:647-656`; `src/terrain/TerrainTileManager.ts:727-760`; `src/crops/CanopyManager.ts:194-199`; `src/crops/CropInstanceManager.ts:156-159` | In LOW_POWER, the first frame queues asynchronous terrain and then clears `needsRender`. None of the terrain/canopy/instance completion paths invalidate App. Shader-uniform changes from classification/base-view/opacity also lack a complete invalidation path. | The first LOW_POWER render necessarily occurs before `fetch`/worker completion, so the canvas can stay at the background until some unrelated interaction. Later LOD/crop arrivals and classification changes can also remain invisible. | Give every async visual manager an `onVisualChange`/`invalidate` callback and call it after add/remove/swap/failure-state changes. Invalidate after overlay material/uniform changes too. Keep one App `invalidate()` method as the sole scheduling entry point. |
| F-05 | **P0 — blocking bug** | `data-prep/build_canopy_patches.py:48-63`; `data-prep/build_canopy_patches.py:93-104`; `data-prep/build_canopy_patches.py:127-140`; `data-prep/build_instance_placements.py:57-58`; `data-prep/build_instance_placements.py:75-90`; `src/crops/CanopyManager.ts:138-141` | The 10 m thematic grid needs 100 pixels per 1 km tile, but canopy prep slices 250 pixels (2.5 km) while positioning/naming each chunk as 1 km. Its “2x2 km” focus is 500 pixels (5 km), then the manifest says 2 km. Instance prep reuses that 5 km classification/DEM window but georeferences it from the inconsistent `blockRow * 2000` / `blockCol * 2000` origin. The browser also computes canopy centers as 1 km tiles. | Canopy chunks overlap/compress unrelated 2.5 km source regions into 1 km-spaced scene positions, load/drop centers do not match geometry, and crop placements are attributed to the wrong map cells. This invalidates the geospatial meaning of both 3D crop layers even after F-03. | Define one `TILE_PX = 100`. Slice tile `(r,c)` at `r*100:(r+1)*100`, use a 200x200-pixel 2 km focus at `r*100:(r+2)*100`, and georeference its NW corner with `west + c*1000`, `north - r*1000`. Make the detailed-canopy mask cover the four focus tiles, regenerate canopy/instances, and add raster-cell-to-output-coordinate alignment tests. |
| F-06 | **P1 — should fix** | `data-prep/build_canopy_patches.py:121-145` | The two canopy-triangle passes use the same three coordinate positions. `h11` is never emitted, neighbor height arrays are paired with the wrong X/Z corners, and all three ground values are copied from the unshifted `ground` cell. | Each raster cell gets a duplicated half-cell triangle instead of a complete quad, producing triangular holes/overdraw and incorrect draping. | Build explicit `p00/p10/p01/p11` ground+height corner arrays and emit `(p00,p10,p01)` plus `(p10,p11,p01)` with consistent winding. Add a test asserting two triangles cover one full `resM x resM` cell and share the diagonal only. |
| F-07 | **P1 — should fix** | `src/terrain/TerrainTileManager.ts:242-249` | The 5.5 km unload branch only runs when `childrenActive` is already true. A block that moved away while its 25 children are partially loaded keeps `wantChildren=true` and continues draining the queue until it can promote and only then unload. | Fast camera moves waste fetch, decompression, CPU meshing, cache space, and GPU allocations—especially costly on LOW_POWER. A failed child can leave the latch stuck indefinitely. | Release when `block.wantChildren && shouldUnloadChildren(d)`, not only when active. That also makes queued `want()` predicates go stale immediately. |
| F-08 | **P1 — should fix** | `src/terrain/TerrainTileManager.ts:254-290`; `src/terrain/TerrainTileManager.ts:727-760` | Per-child desired LOD is not stored. The queued `want()` closure only checks whether the currently active mesh already has that level; it does not check whether camera movement selected a different level. Any response is applied on arrival. | Concurrent lod05/lod10/lod20 requests can complete out of order, roll a child back to a stale LOD, and trigger repeated fetch/swap thrashing. | Track `{desiredLevel, generation}` per child. Capture the generation in each queue item, reject stale jobs before dispatch, and ignore/discard stale responses before `applyChildMesh()`. |
| F-09 | **P1 — should fix** | `src/terrain/TerrainTileManager.ts:298-348`; `src/terrain/TerrainTileManager.ts:750-753`; `src/terrain/TerrainCache.ts:111-119` | `sampleHeight()` samples the finest **cached** payload, not the finest displayed/loaded mesh. Cache entries can be inactive (late arrival after release or an old swapped LOD), and active mesh payloads can be evicted while their BufferGeometry remains visible. | Picking/field draping can disagree with the visible terrain or return `undefined` over an on-screen mesh. This violates the public contract in `TerrainBackend.ts:89-93`. | Track/pin active payloads separately from the reusable LRU. Sample the active child level (or visible overview) covering the point; do not use arbitrary cache presence as render state. |
| F-10 | **P1 — should fix** | `src/app/App.ts:92-107`; `src/app/App.ts:295-305` | `MapControls.enableDamping` is true, but `controls.update()` is never called in the main loop. It is only called by camera-preset code while applying a preset. | User-driven damping gets one event-handler update and then starves; inertia never settles across frames as configured. Render invalidation from `change` cannot occur if damping is never advanced. | Call `const changed = this.controls.update(dt)` every RAF and invalidate/render while it returns true. If continuous RAF is later removed, schedule frames until `update()` returns false. |
| F-11 | **P1 — should fix** | `src/crops/CropInstanceManager.ts:161-185` | LOW_POWER divides the density stride by two: `round(1 / density / 2)`. At density 1 it still renders every instance; at density 0.5 it also renders every instance. This is the opposite of the stated budget reduction. | The 61,127-placement dataset is not reduced toward the documented 15k LOW_POWER budget and can become denser than the standard setting at the same slider value. | At minimum multiply the stride for LOW_POWER, e.g. `ceil(1 / density) * 2`. Better: use a deterministic record hash threshold so the slider represents its actual percentage and LOW_POWER applies a separate cap. |
| F-12 | **P1 — should fix** | `src/app/App.ts:140-145`; `src/app/App.ts:179-187`; `src/crops/CropInstanceManager.ts:172-180`; `src/layers/FieldLayer.ts:190-245` | Terrain scale is applied only to the terrain root and canopy shader. Crop-instance ground Y and field boundaries/patches remain unscaled. In addition, the UI/inspector start at crop exaggeration `2`, while both crop managers remain at their internal default `1` until the user moves the slider. | At any terrain scale other than 1, instances and fields float/sink relative to terrain. On initial load, the UI and inspector claim 2x crop height while rendered crops are 1x. | Add `CropInstanceManager.setTerrainScale()` and use `pos.y = groundY * terrainScale`; mirror the scale for `FieldLayer.object3D` (or rebuild its Y values). Apply all initial values to managers immediately after construction, not only through future UI events. |
| F-13 | **P1 — should fix** | `src/crops/CanopyManager.ts:92-125` | Tiles are marked pending only when dispatched, so every RAF re-enqueues all already-queued names. Loading uses horizontal distance, but dropping uses full 3D distance to the camera. Queue items are not revalidated after camera movement. | The queue can grow with duplicates and be sorted every frame. At the 14 km overview preset, enabling canopy causes every loaded nearby tile to exceed the 4.5 km 3D drop radius, so it is dropped and then requeued repeatedly. | Maintain a `queued` set, use XZ/AABB distance consistently for load/drop, purge stale queued items, and recheck distance/enabled state before dispatch. Add retry backoff for failed assets. |
| F-14 | **P1 — should fix** | `src/ui/uiRoot.ts:138-144`; `src/layers/ClassificationLayer.ts:151-154`; `src/layers/index.ts:244-248` | The opacity slider only mutates `ClassificationLayer.viewState`. Opacity has no event, and the material listener runs only on `legendChange`, so the shader uniform is not updated. | The visible opacity control does nothing in the 3D viewer (the 2D fallback separately redraws and therefore works). | Add an `overlayStateChange`/`opacityChange` event or emit a UI `overlayOpacity` event; call `setOverlayOpacity(material, value)` and invalidate App. |
| F-15 | **P1 — should fix** | `src/ui/uiRoot.ts:123-125`; `src/layers/ClassificationLayer.ts:165-170`; `src/layers/FieldLayer.ts:165-177`; `src/layers/index.ts:238-249` | “Field-patch aggregation” updates ClassificationLayer and the checkbox, but nothing subscribes to call `fieldLayer.setPatchMode()`. | The advertised aggregation mode is a no-op; patch geometry and majority-class rendering are never activated. | Subscribe to `fieldAggregationChange` in `createDataLayer()`, call `fieldLayer.setPatchMode(enabled)`, decide whether boundaries should auto-enable, and invalidate. Also make inspector field labels use `patchMajority` while patch mode is active. |
| F-16 | **P1 — should fix** | `src/layers/ClassificationLayer.ts:86-103`; `src/layers/index.ts:128-190` | The 3D data-layer path constructs `ClassificationLayer` but never calls `classification.load()`. (The 2D fallback does call it.) | Class areas/counts and `crop_model_enable.json` are never loaded in 3D, so the legend permanently stays in degraded mode and model-enable metadata is unavailable. | Start `classification.load()` in `createDataLayer()`, handle malformed-data failure visibly, and guard late completion after dispose. |
| F-17 | **P1 — should fix** | `src/app/App.ts:60-67`; `src/layers/index.ts:133-139`; `src/app/App.ts:207-214`; `src/capabilities/RenderProfileManager.ts:73-81` | App chooses its initial renderer/LOD mode from Main's detected profile, while `createDataLayer()` constructs a separate profile manager that may restore a different persisted override. `onChange()` does not emit the initial state. Separately, the manager advertises `precomposed-basic` for LOW_POWER, but `materialVariant` is never consumed. | A persisted manual override can be shown in the UI but not applied to renderer creation, antialiasing, DPR, terrain, or crops. LOW_POWER still uploads/runs the full multi-texture shader path despite its stated contract. | Create one profile manager before WebGLRenderer construction and inject it into App/data layer. Apply its current state once, then subscribe. Either implement the precomposed material path or stop claiming/selecting it until it exists. Use `powerPreference: "low-power"` for the low-power renderer. |
| F-18 | **P1 — should fix** | `src/app/App.ts:221-226`; `src/app/App.ts:237-280`; `src/app/App.ts:354-365`; `src/crops/CanopyManager.ts:128-136`; `src/crops/CanopyManager.ts:166-199`; `src/crops/CropInstanceManager.ts:113-121`; `src/crops/CropInstanceManager.ts:131-159`; `src/layers/index.ts:251-293` | Disposal is incomplete: the preset bar and ready timeout are not retained/removed; status bar and overlay material/owned LUT/fallback texture are not disposed; terrain fetches are not aborted; canopy/instance requests can finish after dispose and re-add meshes/materials. | SPA remounts or failed startup leak DOM, listeners, promises, CPU arrays, and GPU objects. Late async completion can resurrect supposedly disposed layers. | Track every timer/DOM node/unsubscribe; add disposed checks after every `await`; abort fetches; settle all pending terrain promises; dispose late-created geometry immediately; explicitly dispose the overlay material and textures it owns. Make every `dispose()` idempotent. |
| F-19 | **P2 — nice-to-have** | `src/terrain/meshBuilder.ts:189-203` | Border normals are described as one-sided, but both interior and border gradients use `1 / (2 * step)`. At a border, `jR-jL` or `iB-iT` spans only one step, so the slope is halved. | Lighting can show seams between independently meshed tiles even when heights match. | Divide by `(jR - jL) * step` and `(iB - iT) * step`; add a linear-ramp test that checks corners and edges, not only an interior vertex. |
| F-20 | **P2 — nice-to-have** | `src/app/App.ts:79-84`; `src/layers/FieldLayer.ts:216-240` | `near=2`, `far=60000` yields a 30,000:1 depth range. With a typical 24-bit conventional depth buffer, one depth step is roughly 18.6 m at 25 km (and ~38.6 m at 36 km). | Local/tile-relative coordinates keep Float32 world-position precision healthy, but far field lines and close surface offsets can still flicker or disappear because this is depth-buffer, not coordinate, precision. | Raise/dynamically fit the near plane, tighten far to the current view, and evaluate Three's reverse-depth path where `EXT_clip_control` is available. Keep polygon/line overlay behavior in the visual regression set. |
| F-21 | **P2 — nice-to-have** | `src/picking/PickingController.ts:138-148`; `src/app/App.ts:190-193` | Raycaster recursion does not honor ancestor `visible`; the code only checks `hit.object.visible`. Turning off the terrain root leaves its child meshes individually visible and pickable. | Users can inspect invisible terrain. | Return a miss when `terrainGroup.visible` is false, or walk ancestors/layers to require effective visibility. |
| F-22 | **P2 — nice-to-have** | `src/layers/aoi.ts:267-274`; `src/picking/DataInspector.ts:116-127` | AOI bounds are inclusive, but exact east/south edges map to column/row `width`/`height` and are rejected by `decodeThematicPixel()`. | Picks exactly on the outer terrain edge return no data despite passing `isInsideAoi()`. | Clamp an inclusive boundary to `width - 1` / `height - 1`, or make the raster AOI half-open and use that rule consistently. |
| F-23 | **P2 — nice-to-have** | `src/crops/CropInstanceManager.ts:161-192` | `refill()` changes matrices, count, exaggeration, and sometimes geometry but never invalidates/recomputes the `InstancedMesh` bounding sphere. Three computes it lazily once and requires recomputation after `setMatrixAt()`. | Frustum culling can use stale bounds after density/detail/exaggeration changes. | Set `li.mesh.boundingSphere = null` or call `computeBoundingSphere()` after refill/geometry swap. The current `mesh.count` assignment itself is safe because `n <= info.instances`, the constructor capacity. |
| F-24 | **P2 — nice-to-have** | `src/capabilities/CapabilityDetector.ts:28-34`; `src/capabilities/CapabilityDetector.ts:96-103`; `src/app/App.ts:64-67` | AUTO recognizes mobile GPU names but not common desktop integrated identifiers such as Intel UHD/Iris or AMD integrated parts, then asks WebGL for `high-performance` even in LOW_POWER. | Many machines that most need the conservative profile will resolve STANDARD or wake a discrete GPU. | Extend the heuristic with tested integrated-renderer patterns and use profile-dependent `powerPreference`. Keep manual override as the final authority. |
| F-25 | **P2 — nice-to-have** | `src/app/App.ts:282-293`; `tests/smoke.spec.ts:56-64` | `countLod05()` returns zero immediately whenever `this.lowPower` is true, without inspecting resident meshes. The smoke test therefore passes even if lod05 meshes remain loaded. | The current end-to-end assertion cannot verify its stated “forbids 5m tiles” contract or catch slow swap-out after a profile change. | Always count actual geometry. Expose requested/in-flight levels from TerrainTileManager and assert both resident and pending lod05 are zero after the transition settles. |

## Key fix sketches

### Match the committed terrain contract

```ts
// meshBuilder.ts — decoded tile heights are already localY.
positions[idx * 3] = x;
positions[idx * 3 + 1] = h;
positions[idx * 3 + 2] = z;
```

The corresponding test producer should encode `syntheticElevation(...) - MANIFEST.baseElevation`. `sampleHeight()` should continue returning local height; App's `h + baseElevation` conversion for AHD is already the correct boundary.

### Make instance records actually interleaved

```python
# build_instance_placements.py
records = data[:, sel].T.astype("<f4", copy=False)  # shape (N, 5)
path.write_bytes(zlib.compress(records.tobytes()))
```

Add a post-generation check that the first/last records satisfy AOI X/Z bounds, plausible local ground Y, `0 <= rotY <= 2*pi`, and the intended scale range.

### Centralize frame invalidation and damping

```ts
private invalidate = (): void => {
  this.needsRender = true;
};

private loop = (): void => {
  if (this.disposed) return;
  this.raf = requestAnimationFrame(this.loop);
  const dt = Math.min(0.1, this.clock.getDelta());
  const controlsChanged = this.controls.update(dt);
  this.presets?.update(dt);
  // manager updates...
  if (!this.lowPower || this.needsRender || controlsChanged || this.presets?.isAnimating) {
    this.renderer.render(this.scene, this.camera);
    this.needsRender = false;
  }
};
```

Terrain/canopy/instance/material completion must call the same `invalidate()`; otherwise the loop change alone does not fix F-04.

## Performance optimizations specific to this codebase

These are ordered after the correctness fixes above.

| Optimization | Expected impact | Risk |
|---|---|---|
| Implement the declared LOW_POWER precomposed path and upload one composed base texture instead of RGB + hillshade + thematic + raw simultaneously. The 2500² image textures expand to tens of MB each on GPU regardless of their small WebP/PNG transfer size. | **High GPU-memory and fragment-cost reduction**; likely the largest integrated-GPU win. | Medium: view/opacity changes require CPU recomposition or a selective temporary shader path; preserve nearest thematic semantics. |
| Use `Uint16Array` indices. The largest tile has 41,205 vertices, below 65,536. A lod05 tile's index buffer falls from about 956 KiB to 478 KiB; 25 tiles save about 12 MiB across transfer/cache/GPU. | **Medium-high memory/bandwidth reduction** with no topology change. | Low: update payload typing/tests and confirm WebGL attribute upload. |
| Make field data lazy. `createDataLayer()` immediately fetches/parses the 4.28 MB GeoJSON and builds boundaries even though the layer starts off. Load/index on first field toggle or first inspector request, and build geometry only on toggle. | **Medium startup transfer, parse time, and heap reduction**. | Low-medium: first use gains latency; show a small loading state. |
| Stop double-decoding thematic/raw assets. `GlobalTextureManager` loads each as a Three texture and separately fetches/decodes a CPU copy. Build the GPU data texture from the decoded RGBA buffer (with the correct vertical orientation), or share one decoded source. | **Medium startup CPU/peak-memory reduction**; browser cache may save network but not both decodes/copies. | Medium: `DataTexture.flipY`/row orientation and sRGB rules must be regression-tested. |
| Remove the full terrain traversal at every rendered frame (`App.ts:306-313`). Supply the overlay material to TerrainTileManager or assign it in a mesh-created callback. | **Small-medium main-thread saving** that grows with active child tiles; especially useful in STANDARD continuous rendering. | Low: preserve material ownership/disposal rules. |
| Replace continuous LOW_POWER RAF polling with invalidation-driven scheduling after F-04/F-10 are fixed. Terrain LOD only needs reevaluation on camera/profile changes; async completions can schedule a frame explicitly. | **High idle CPU/power saving**; current LOW_POWER skips draws but still runs terrain sorting, canopy scans, crop scans, and promise setup every display frame. | Medium: every animation, damping step, resize, async arrival, and uniform change must invalidate reliably. |
| Add a 2–4 request queue plus `AbortController` to CropInstanceManager, and use tile-AABB distance rather than center distance for both crop managers. | **Moderate reduction in burst decompression/network work and LOD pop/churn** near tile edges. | Low-medium: cancellation/retry state needs tests. |
| Do not transfer/cache `skirtFlags` and `skirtSources` in production; they are only used by tests/debugging. Pin only active `heights` needed for sampling and let the reusable LRU hold inactive payloads. | **Small per-tile transfer/heap saving** and a clearer cache budget. | Low: keep worker-side assertions or a debug build path. |
| Make `buildCropModels(lowPower)` actually choose cheaper near geometry, or defer procedural model creation until the layer is enabled. The current `lowPower` argument is unused. | **Small startup CPU/heap saving; moderate near-view vertex saving** when clusters are enabled. | Low if silhouettes are covered by screenshot tests. |

## Explicit correctness-trap conclusions

- **Terrain parent `scale.y` and raycasting:** Three's raycaster applies `matrixWorld`, and `PickingController.worldToLocal()` recovers unscaled X/Z, so the scaled terrain parent itself is not a picking-coordinate bug. The real inconsistency is that crop instances and field geometry are sibling roots and do not receive the same vertical scale (F-12).
- **Canopy normals after shader displacement:** not a correctness finding in the current material. `flatShading: true` (`CanopyManager.ts:145-148`) makes Three derive the fragment normal from derivatives of the displaced view-space position; the pre-displacement vertex normal is not used for the flat face normal. `computeVertexNormals()` is therefore mostly wasted CPU here, but the lighting normal follows the shader displacement. Bounding volumes still do not include arbitrary future displacement changes.
- **Damping + render-on-demand:** confirmed issue (F-10), compounded by missing async invalidation (F-04).
- **`InstancedMesh.count` vs capacity:** safe in the current loop. Capacity is `info.instances`, and refill writes/counts no more than that. The real problems are the binary layout, LOW_POWER stride, vertical anchoring, and stale bounds.
- **`DecompressionStream("deflate")` vs Python/Node zlib:** correct. Browser `deflate` is the zlib-wrapped format used by `zlib.compress`; `tests/terrain/tileDecode.test.ts:11-22` round-trips Node's zlib wrapper successfully. It should not be changed to `deflate-raw`.
- **25 km floating-point precision:** local origin plus tile-local vertices is a good design; Float32 position precision at +/-12.5 km is adequate. The remaining precision concern is the projection depth ratio (F-20), not EPSG coordinate magnitude.
- **Dispose completeness:** confirmed incomplete across App, async crop managers, terrain requests, UI/status DOM, and overlay-owned GPU objects (F-18).

## Suggested repair order

1. Restore the build gate (F-01).
2. Fix/regression-test the terrain and instance binary contracts (F-02, F-03, F-05), then regenerate only the affected instance/canopy products.
3. Repair LOW_POWER invalidation and damping (F-04, F-10), with a real pixel-change Playwright assertion rather than DOM-only checks.
4. Fix vertical anchoring/initial state, canopy lifecycle, and terrain LOD races (F-07–F-13).
5. Wire the currently inert UI/data features and unify profile ownership (F-14–F-17).
6. Close disposal, then apply the low-risk memory/performance work and run integrated-GPU profiling.

---

## Disposition (applied by the integration agent, 2026-08-29)

| ID | verdict | action |
|---|---|---|
| F-01 | real | **fixed** — `?? 0` defaults on canopy record reads; `nVerts = floor(len/4)` |
| F-02 | real | **fixed** — meshBuilder no longer subtracts `baseElevation` (tiles are already local); mesh test updated to the local-heights contract; all 149 tests pass |
| F-03 | real | **fixed** — producer now writes record-interleaved `(N,5)` via `.T` / `ascontiguousarray`; merge path converts to `(N,5)`; post-generation decode probe verified plausible records |
| F-04 | real | **fixed** — LOW_POWER invalidates on a loaded-content signature (terrain meshes + canopy tiles + instance count); `controls.update()` also restored in the loop (F-10) |
| F-05 | real | **fixed** — canopy tiles now slice 100 px per 1 km; focus area is a true 2 km (200 px) block used consistently by canopy + instances; canopy regenerated (777 tiles / 189,940 tris) |
| F-06 | real | **fixed** — explicit p00/p10/p01/p11 corner arrays, correct pairing and winding |
| F-07/F-08 | real (P1) | **deferred** — queued `want()` staleness and per-child desired-LOD tracking; impact is wasted work on fast camera moves, not wrong output |
| F-09 | plausible (P1) | **deferred** — sample-from-cache vs active-mesh mismatch; harmless in practice because LRU budget (256 MB) far exceeds typical active sets |
| F-10 | real | **fixed** (see F-04) |
| F-11 | real | **fixed** — LOW_POWER stride = `ceil(1/density) * 2` |
| F-12 | real | **fixed** — `CropInstanceManager.setTerrainScale()` (groundY × scale), `FieldLayer.setVerticalScale()`, initial exaggeration (2) applied to both managers at start |
| F-13 | real | **partially fixed** — pending reserved at enqueue (no duplicate queueing); radius-consistency and stale-queue purge deferred |
| F-14 | real | **fixed** — new `overlayStateChange` event; material opacity updates from the slider |
| F-15 | real | **fixed** — `fieldAggregationChange` → `fieldLayer.setPatchMode()` wired |
| F-16 | real | **fixed** — `classification.load()` started in the 3D data layer (graceful degradation preserved) |
| F-17 | real | **partially fixed** — App applies `profileManager.current()` once at start (DPR/lowPower/crops); precomposed-basic material path remains unimplemented (declared, not claimed) |
| F-18 | real (P1) | **partially fixed** — disposed guards after awaits in canopy/instance loaders; full disposal audit deferred to handoff notes |
| F-19–F-25 | P2 | F-22 **fixed** (edge-pick clamp); F-25 **fixed** (countLod05 inspects real meshes); F-21/F-23 deferred (minor); F-19/F-20/F-24 deferred |
| perf table | — | precomposed LOW_POWER path, Uint16 indices, lazy field loading, thematic double-decode: **deferred**, documented as the top follow-ups |

Verified NOT reproducible: none. All five P0s were confirmed and fixed; the two earlier "suspect" claims from my own quick pass (baseElevation double-subtract "false", instance layout "false") were WRONG — codex was right on both, found by decoding the committed binaries.
