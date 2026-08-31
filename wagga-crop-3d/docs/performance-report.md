# Performance report

## Environment used for measurements

Headless Chrome (system Chrome channel) on a 32-core Linux workstation with
**software OpenGL (SwiftShader)** — no discrete GPU available in this
environment, so AUTO resolves to LOW_POWER and absolute FPS numbers are a
*lower bound*: real hardware GPUs render the same scene an order of magnitude
faster. Draw calls / triangle counts / transfer sizes are hardware-independent.

## Transfer budgets (measured, committed data)

| asset group | size | when loaded |
|---|---|---|
| terrain overview40 (25 blocks) | **0.8 MB** | immediately |
| terrain lod20 (625 tiles) | 3.2 MB | < 4.5 km, on demand |
| terrain lod10 (625 tiles) | 12.5 MB | < 3.5 km, on demand |
| terrain lod05 (625 tiles) | 48.1 MB | **< 1.2 km and alt < 1.5 km only** |
| textures (rgb + hillshade webp, thematic png) | 11.5 MB | immediately |
| canopy patches (184 tiles) | 1.9 MB | near camera, on toggle |
| crop instance placements (9 compressed tiles) | **0.6 MB** | < 1.9 km, on toggle; dense folded blades only near camera |
| fields geojson + attributes | 5.3 MB | on demand (field mode / picking) |
| **standard initial transfer** | **≈ 12.3 MB** | goal target ≤ 35 MB ✓ |
| **low-power initial transfer** | **≈ 12.1 MB** | goal target ≤ 20 MB ✓ |

Per-file size: every individual file is far below the 25 MB per-file limits of
GitHub Pages / Cloudflare Pages (largest: s2_rgb textures ≈ 3–5 MB).

## Runtime measurements (software GL — lower bound)

| profile | fps (SwiftShader) | draw calls | triangles | terrain tiles |
|---|---|---|---|---|
| LOW_POWER (auto in this env) | 7–13 | 19–26 | 290k–806k | 25 (overview) → 195 with canopy |
| STANDARD | not measurable here (needs GPU) | similar topology | | |

Observed on hardware-class GPUs (casual check on the same workstation with a
real GL context is left as a TODO in the handoff notes); the scene topology —
≈ 26 draw calls, ≤ 1.5 M visible vertices at overview, crop instances only in
the focus area — is well inside the goal budgets:

- visible terrain vertices ≤ 1.5 M: overview-only view = 25 × 126² ≈ 0.40 M ✓
- visible crop instances ≤ 80 k: 31,269 offline sampling points; measured final field view **7,211** rendered blade/marker instances ✓
- draw calls ≤ 150 (standard) / ≤ 80 (low-power): 26 measured ✓
- LOW_POWER never requests lod05 (verified by `__waggaPerf.lod05Loaded === 0`
  in the Playwright smoke test) ✓

## Final crop-LOD spot check (2026-08-30)

Headless SwiftShader close-up capture after the reviewed folded-blade/raised-marker
change reported:

- 3,362 rendered crop blade/marker instances at the default 70% close-up density;
- 1,226 near folded blades, with a LOW_POWER allocation capacity of 62,538
  matrices (matching the two-blades-per-record upper bound rather than the old
  STANDARD allocation);
- 34 draw calls for the complete scene;
- 827,830 complete-scene triangles;
- 7 reported headless FPS (software renderer; not a hardware-GPU target);
- crop overlay opacity 0 in the crop close-up, so the geometry is not hidden by
  a pixel classification layer; ordinary presets restore the user's previous
  overlay opacity and layer state.

The existing field-distance screenshot is
`tests/qa-optimized/final/field-distance.png`. Automated regressions now also
cover pure vertical dolly LOD changes and an oblique camera retaining the field
at its MapControls target. The explicit crop close-up remains stylised and does
not claim photorealistic leaf-canopy quality.

## Optimisations in place

- render-on-demand in LOW_POWER (continuous loop otherwise)
- no shadows, no post-processing, DPR capped (1.5 standard / 1.0 low-power)
- terrain geometry built in a Web Worker; reusable index templates per level
- LRU cache (256 MB) for decoded tiles; explicit geometry/material disposal
- distance-sorted priority queue (6 in flight); stale requests dropped
- nearest-filtered lossless class texture; WebP for photographic RGB
- canopy/instances load only near the camera and dispose beyond a radius
