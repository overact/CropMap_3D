# Performance report

## Environment used for measurements

Headless Chromium 160 (Playwright bundled, SwiftShader software GL) on a
32-core Linux workstation, viewport 1440×900, DPR 1. No discrete GPU is
available in this environment, so AUTO resolves to LOW_POWER and absolute FPS
numbers are a *lower bound*: real hardware GPUs render the same scene an order
of magnitude faster. Draw calls / triangle counts / transfer sizes are
hardware-independent.

## Transfer budgets (measured, committed data)

| asset group | size | when loaded |
|---|---|---|
| terrain overview40 (25 blocks) | **0.6 MB** | immediately |
| terrain lod20 (625 tiles) | 3.8 MB | < 4.5 km, on demand |
| terrain lod10 (625 tiles) | 10 MB | < 3.5 km, on demand |
| terrain lod05 (625 tiles) | 30 MB | **< 1.2 km and alt < 1.5 km only** (never in LOW_POWER) |
| textures: s2 RGB + thematic (default) | **5.8 MB** | immediately |
| hillshade texture | 1.94 MB | on first RGB+hillshade switch |
| raw-class texture | 0.60 MB | on first raw view |
| fields geojson + attributes | 4.6 MB (7.4 MB decoded) | on first field toggle / pointer interaction |
| crop instance placements (99 tiles) | 4.0 MB | on toggle |
| **initial transfer (default overview)** | **≈ 6.7 MB** | measured 2026-12-18 (was 14.0 MB) |
| **low-power initial transfer** | **≈ 6.7 MB** | goal target ≤ 20 MB ✓ |

Per-file size: every individual file is far below the 25 MB per-file limits of
GitHub Pages / Cloudflare Pages.

Thematic and raw PNGs are fetched/decoded once; the same RGBA buffer feeds both
CPU picking and the GPU `DataTexture` (no second decode).

## Runtime measurements (software GL — lower bound)

| profile | fps (SwiftShader) | draw calls | triangles | terrain tiles |
|---|---|---|---|---|
| LOW_POWER (auto in this env) | ~8 | 50 | 806k | 25 (overview) |
| LOW_POWER + crop instances, overview | ~1 (one redraw) | 53 | 901k | 25 |
| LOW_POWER + crop instances, field view | ~3–4 | 55 | 917k | ~30–60 |
| LOW_POWER + crop instances, crop close-up | ~2–5 | 105 | 1.36M | ~65–104 |
| STANDARD + crop instances, overview | not measurable (needs GPU) | 53 | 976k | 25 |
| STANDARD + crop instances, field view | not measurable (needs GPU) | 57 | 1.08M | ~30 |
| STANDARD + crop instances, crop close-up | not measurable (needs GPU) | 59 | 965k | ~44 |

The scene topology — 50 draw calls, ≈ 0.8 M triangles at overview, crop
instances only loaded after the user enables them — is inside the goal budgets:

- visible terrain vertices ≤ 1.5 M: overview-only view = 25 × 126² ≈ 0.40 M ✓
- draw calls ≤ 150 (standard) / ≤ 80 (low-power): 50 measured ✓
- LOW_POWER never requests lod05 (verified by `__waggaPerf.lod05Loaded === 0`
  in the Playwright smoke test) ✓

Crop instances add only 3 draw calls at the regional overview (one merged
`InstancedMesh` per visible crop group; outlines are near-range only) and 7
at field view. At crop close-up the terrain LOD (65–104 tiles) dominates the
draw-call count; crop instances contribute ~6–9 calls. Before the crop
refactor, enabling instances created four meshes per 1 km tile (≈176–250
visible draw calls, 1.1 M+ triangles) and re-filled every loaded tile on each
camera move and each tile arrival (99 tiles ≈ 30 s in software GL). After:

- one `InstancedMesh` per crop group for stands and markers (12 meshes total,
  9 visible with tree default-off), matrices packed from slot 0;
- far markers depend only on altitude/marker settings (baked DTM heights), so
  horizontal pans/zooms no longer rebuild them;
- near stands scan only tiles intersecting the near radius and stop at the
  global blade budget;
- tile-arrival refills are coalesced (400 ms) and render-on-demand is now
  truly idle (0 renders/s when nothing changes); 99 tiles load in ≈0.3 s
  (LOW_POWER) / ≈0.6 s (STANDARD) in headless SwiftShader;
- marker outlines were removed; the near-stand outline still shares its
  instance matrix (one extra draw call only when near blades exist);
- far markers use a 4-triangle flat crossed-quad silhouette (was 8), one
  clump per record, and a 1.5× STANDARD stride (≈42k markers at overview vs
  144k originally; LOW_POWER ≈24k); marker matrices are rebuilt at most every
  160 ms while zooming/descending instead of every frame, and marker bounds
  are computed once (frustumCulled=false). STANDARD field-transition refill
  cost fell from 267 ms total / 28.9 ms max to 100 ms / 16.7 ms;
- near stand geometry keeps the detailed class silhouettes because the
  near-radius scan only touches a few hundred instances.

## View-dependent lazy loading

Crop tiles are loaded around the current view instead of all 99 tiles at
once. The focus window is centred on the look-at target with radius
`clamp(cameraAltitude × 1.4, 800 m, 30 km)` and a 1.35× keep hysteresis;
tiles outside it are dropped/aborted and only missing tiles inside it are
queued. Marker LOD is view-dependent too:

- tiles inside the focus window render at the normal (or 0.5× denser stride
  below 3 km altitude);
- fringe tiles (outside focus, inside keep) render at 3× the marker stride;
- tiles beyond the keep radius are not loaded/rendered.

At the regional overview the window covers the AOI, so all 99 tiles are
loaded but markers stay globally sparse (23.6k LOW_POWER / 42.4k STANDARD).
Zooming in loads only the local tiles. Measured LOW_POWER tile counts:

| view | loaded tiles | crop instances |
|---|---|---|
| Regional overview | 99 | 23.6k |
| City–farmland (5.2 km) | ~58 | ~14.3k |
| Crop focus (2.4 km) | ~36 | ~17.2k |
| Field view (520 above ground) | ~12 | ~9.0k |
| Crop close-up (60 above ground) | ~8 | ~4.8k |

Crop close-up enables its layers only after the camera settles, so the lazy
loader starts from the close-up window (not the previous overview). Lazy
window updates are cheap (99 manifest bounds checks + loaded-tile drops).

## Camera safety

Preset transitions are terrain-aware rather than clamped per frame. Low-level
presets resolve their final pose against local scaled terrain (field view:
camera 520 above ground; crop close-up: camera 60 / target 2.5), and the
whole transition follows a cubic-Bezier vertical arc solved at 192 samples
(with ridge ray checks) so it clears hills smoothly without touching the
surface. `ensureCameraClearance()` remains a cheap per-frame safety net for
terrain LOD swaps, manual panning and the terrain-scale slider (up to 15×);
during preset transitions it records no clamps (only sub-centimetre epsilon
after a LOD swap). The old linear trajectory + per-frame ground clamp was
what made the camera hug and jitter over hills.

The camera buttons now cover distinct scales/compositions: regional overview
(14 km), city–farmland oblique from the south-east (5.2 km), crop-diversity
focus (2.4 km), field view oblique from the south-west (520 above ground),
crop close-up on a dense crop patch (60 above ground), stylised catalogue,
and top-down QA (15 km).

## Optimisations in place

- render-on-demand for **every** profile (camera changes, async arrivals,
  UI/material changes and preset animations invalidate the loop)
- terrain overlay material is assigned on mesh creation (no per-frame traverse)
- lazy loading of field geometry/attributes, hillshade and raw-class textures
- single PNG decode for thematic/raw (CPU + GPU share one buffer)
- terrain geometry built in a Web Worker; reusable Uint16 index templates per level
- LRU cache (256 MB) for decoded tiles; explicit geometry/material disposal
- distance-sorted priority queue (6 in flight); stale LOD responses dropped
- nearest-filtered lossless class texture; WebP for photographic RGB
- crop instances are opt-in and load only when the layer is enabled
- merged per-group crop instancing, split stand/marker refills, near-radius
  tile rejection, coalesced tile-arrival refills, no marker outlines
- view-dependent lazy tile window + local/fringe marker LOD, close-up enables
  crops after camera settle
- 4-tri flat-quad far markers, single clump per record, sparser STANDARD
  stride, 160 ms marker-refill throttle, one-time marker bounds
- render-on-demand actually idles (the old `isAnimating` method reference kept
  the loop rendering every frame)
- terrain-aware Bezier preset trajectories with safe endpoints + per-frame
  camera/target/ridge clearance safety net
- no shadows, no post-processing, DPR capped (1.5 standard / 1.0 low-power)
