# Handoff — wagga-crop-3d (state of 2025-08)

## Architecture
- Class registry: `wagga-crop-3d/src/crops/CropGeometryFactory.ts` — CROP_CLASS_REGISTRY (7 classes; MAP_LAYER_GROUPS = 4 map classes; tree default-off; maize/canola/pulses catalogue-only).
- Instance pipeline: `CropInstanceManager` — whole-AOI 215,941 clumps (99 × 5 km tiles), altitude-driven stride/scale (clump height = alt/100, hard-capped 150 m), terrain gluing via baked DTM elevations (no live sampling on the hot path).
- Hover: `PickingController.onHover` (50 ms throttle + 120 ms grace) → `pngDecode` lossless thematic decode (A=0 pixels keep RGB) → `classTooltip` (class + area + confidence) + `BoundaryHighlight` (FTW field polygons / flood-filled class patches, terrain-hugging outlines) + `infoColumn` (legend + readout).
- Depth: `logarithmicDepthBuffer` is ON — every custom shader MUST include the logdepthbuf chunks; ground lift `groundLift() = 0.5 × (terrainScale / 8)`.
- Removed: canopy colour-patch layer (user decision). Defaults: regional-overview camera, 40 % mask opacity, crop instance layer OFF.

## Data pipeline (`wagga-crop-3d/data-prep/.venv`)
- `.venv/bin/python build_instance_placements.py` (focus dense + AOI-wide flood baseline)
- `build_canopy_patches.py` retired (patch layer removed).

## Verify / run
- `npx tsc --noEmit && npx vitest run && npm run build && npm run test:e2e`
- Remote preview: `npx vite preview --host 0.0.0.0 --port 4173` (allowedHosts open)

## Budgets & known edges
- Instance budget 220 k (STANDARD) / 60 k (LOW_POWER); LOW_POWER disables wind sway.
- Classification mask is 10 m/pixel raster (ESA native resolution) — pixel stairsteps are data precision, not a bug.
- TODO: BatchedMesh + LOD + BVH migration (ref: threejs webgl_batch_lod_bvh); temporal data (2021 growing-season 12-frame RGB sequence most feasible).

## Deploy
- GitHub Pages: push `wagga-crop-3d/dist` to the `gh-pages` branch (orphan), Pages serves `https://overact.github.io/CropMap_3D/`.
