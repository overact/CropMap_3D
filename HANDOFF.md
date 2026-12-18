# Handoff — wagga-crop-3d (state of 2026-12)

## Architecture
- Class registry: `wagga-crop-3d/src/crops/CropGeometryFactory.ts` — CROP_CLASS_REGISTRY (7 classes; MAP_LAYER_GROUPS = 4 map classes; tree default-off; maize/canola/pulses catalogue-only).
- Instance pipeline: `CropInstanceManager` — whole-AOI clump field (99 × 5 km tiles, ~4 MB), altitude-driven stride/scale, terrain gluing via baked DTM elevations, view-dependent lazy tile window + local/fringe marker LOD.
- Terrain: 5 m bare-earth DTM (GA LiDAR 42.8 % + NSW 5 m fill 57.3 %, <2 % GLO-30 touch-up), uint16 quantised tiles with Uint16 indices; LOD05 only <1.2 km & alt <1.5 km (never LOW_POWER).
- Hover: `PickingController.onHover` (50 ms throttle + 120 ms grace) → `pngDecode` lossless thematic decode (A=0 pixels keep RGB) → `classTooltip` + `BoundaryHighlight` + `infoColumn`.
- Depth: `logarithmicDepthBuffer` is ON — every custom shader MUST include the logdepthbuf chunks; ground lift `groundLift() = 0.5 × (terrainScale / 8)`.
- Removed: canopy colour-patch layer. Defaults: regional-overview camera, 40 % mask opacity, crop instance layer OFF.

## Loading / performance (updated 2026-12)
- Initial transfer ≈ 6.9 MB: RGB + thematic textures + terrain overview + JS.
- Lazy: field GeoJSON/attributes (first toggle/pointer), hillshade (first switch), raw-class (first raw view), crop instances (toggle, then local tiles by view window; overview covers the AOI with sparse markers).
- Thematic/raw PNGs decode once; CPU buffer + GPU DataTexture share it.
- Render-on-demand for all profiles; overlay material applied via `onMeshCreated` callback (no per-frame traverse).
- Crop meshes merged per class (12 InstancedMeshes, 9 visible), far markers 4-tri/one clump, marker refills throttled 160 ms; close-up loads ~4–8 local tiles.
- Presets: terrain-aware cubic-Bezier transitions; field view 520 above ground, close-up 60 above ground; distinct compositions for city / crop focus / field / close-up / QA.
- Uint16 terrain indices; LRU cache 256 MB; stale LOD responses dropped.
- Repo hygiene: old QA screenshot directories removed; `test-results/` ignored; unused public textures removed.

## Toolchain
- Node 24.22, npm 12.2. Vite 8.4.4 (Rolldown), TypeScript 7.1.2, Vitest 5.1.2, Three.js 0.187.0, zod 4.6.7, proj4 2.23.0.
- Data-prep Python: 3.14 (`data-prep/environment.yml` / `requirements-lock.txt`; rasterio bundles GDAL).
- Playwright 1.66.0 with bundled Chromium 160 (`npx playwright install chromium`); tests no longer depend on host Chrome.

## Data pipeline (`wagga-crop-3d/data-prep/.venv`)
- `.venv/bin/python build_instance_placements.py` (focus dense + AOI-wide flood baseline)
- `build_canopy_patches.py` retired (patch layer removed).
- `build_textures.py` now ships only RGB, hillshade, thematic RGBA and raw class PNGs.

## Verify / run
- `npx tsc --noEmit && npx vitest run && npm run build && npm run test:e2e`
- Remote preview: `npx vite preview --host 0.0.0.0 --port 4173` (allowedHosts open)

## Budgets & known edges
- Instance budget 220 k (STANDARD) / 60 k (LOW_POWER); LOW_POWER disables wind sway.
- Classification mask is 10 m/pixel raster (ESA native resolution) — pixel stairsteps are data precision, not a bug.
- Precomposed LOW_POWER material path is not implemented (profile reports `overlay-shader`).
- TODO: temporal data (2021 growing-season 12-frame RGB sequence most feasible); optional LOD05 coverage/compression work.

## Deploy
- GitHub Pages: push `wagga-crop-3d/dist` to the `gh-pages` branch (orphan), Pages serves `https://overact.github.io/CropMap_3D/`.
