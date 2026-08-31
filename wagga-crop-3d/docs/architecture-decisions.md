# Architecture decisions

## Package versions (locked at execution time)

| package | version | note |
|---|---|---|
| vite | 7.3.6 | pinned rather than 8.x (2.x major newer available; 7 verified with all plugins in use) |
| typescript | 5.9.3 | pinned rather than 7.x (7.0.2 exists; 5.9 is the verified-stable line for this toolchain) |
| three | 0.185.1 | WebGLRenderer path (WebGPU not used per goal §13) |
| proj4 | 2.21.0 | EPSG:7855 conversions |
| zod | 4.4.3 | JSON schema validation |
| three-mesh-bvh | 0.9.14 | available for terrain picking acceleration (native raycast first) |
| vitest | 3.2.7 | unit tests |
| python (data-prep) | 3.12.14 | `data-prep/environment.yml` + `requirements-lock.txt` (GDAL 3.13.2, rasterio 1.5.1, geopandas 1.1.4, earthengine-api 1.7.41, geedim 2.0.0, lightgbm 4.7.0) |

## Key decisions

1. **Static-only deployment**: `vite.config.ts` uses `base: './'` so the built app
   works from GitHub Pages subpaths and Cloudflare Pages; all data is fetched
   from `public/data/`; no server component.
2. **CPU terrain backend**: `CpuMeshTerrainBackend` builds BufferGeometry in a
   Vite Web Worker from zlib-compressed uint16 tiles (goal §15). No GPU
   height-texture requirement; an experimental texture-displacement path may
   exist behind a flag but is not needed for acceptance.
3. **Exact-grid data acquisition**: rasters are exported from Earth Engine via
   `getDownloadURL` with explicit `crs_transform` + `dimensions` per tile
   (`data-prep/gee_download.py`), guaranteeing pixel-exact alignment to the
   AOI grids; `verify_alignment.py` fails the pipeline on any mismatch.
4. **Single clear S2 scene over composite**: 2021-08-10 was 100 % clear, so the
   medoid/median path (which blurs field texture) was not needed.
5. **Class data as packed RGBA PNG** (`thematic_2021.png`) sampled with
   NEAREST and `NoColorSpace` — lossless, no KTX2/basis dependency.
6. **WebP for RGB textures** (compatibility default); KTX2 optional, not required.
7. **Terrain quantisation**: per-tile uint16 with `elevationScale/Offset`
   recorded in `terrain_manifest.json`; global `baseElevation` = first DTM
   percentile floored to 5 m (175 m in this build).
8. **Coarse-class honesty**: class ids 24 (spring cereals — no product) and 30+
   (fine classes — no labels) are reserved schema slots that must never appear
   in this build; enforced by tests.
9. **Maize gating**: confident maize area measured 0.30 km² < 0.5 km² ⇒ no
   dedicated 3D maize model (goal §6), despite high median confidence (97).
10. **FTW time-boxed**: the FTW attempt is bounded (~1 h); on failure the
    pipeline falls back to classification patches with explicit labelling.
11. **Crop geometry remains procedural for production**: the free-asset reference
    was audited, but the broad scientific classes do not justify species-specific
    wheat/barley/canola meshes. Map-linked crops therefore use single-material
    original low-poly geometries: dense four-triangle folded blades near the
    camera and sparse raised 3D markers farther away. External CC0/CC-BY models
    remain catalogue/hero-view candidates and require a manifest plus visible
    attribution before import (`docs/crop-3d-assets.md`).

## Renderer profiles

- STANDARD: DPR cap 1.5, LODs 5/10/20/40 m, Lambert lighting, no shadows/post.
- LOW_POWER: DPR cap 1.0, no 5 m tiles, MeshBasicMaterial + pre-shaded texture,
  reduced crop density, render-on-demand.
- No-WebGL2: functional 2D canvas fallback (goal §14), never a blank page.
