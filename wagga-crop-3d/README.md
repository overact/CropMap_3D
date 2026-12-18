# wagga-crop-3d

Interactive 3D visualization of a 25 km × 25 km agricultural area northeast of
Wagga Wagga, NSW, Australia (EPSG:7855), combining:

- a bare-earth terrain source at 5 m nominal resolution (see honest status below),
- a 2021 Sentinel-2 RGB surface texture (single clear scene, 2021-08-10),
- 2021 cropland vs non-cropland (ESA WorldCover v200),
- 2021 coarse crop classes with confidence (ESA WorldCereal v100):
  **Winter cereals · Maize · Other temporary crops · Low-confidence crop ·
  Cropland unresolved**,
- AI-derived classification patches / optional field boundaries,
- fixed crop-height presets (clearly labelled *not* field-measured),
- distance-based crop representation (classification overlay → low-poly clump field + near folded-blade clusters),
- click/hover inspection with full data provenance,
- a low-power profile (no discrete GPU/CUDA/WebGPU required) and a 2D fallback
  when WebGL 2 is unavailable.

## Honest scope (scientific claims)

The displayed crop classes are exactly what the open 2021 products support:

- **Winter cereals** is a WorldCereal class group — it is **not** split into
  wheat/barley (no Australian field labels exist for this AOI; see
  `docs/fine-label-search.md`).
- **Other temporary crops** is **not** relabelled as canola/pulses.
- Spring cereals have no WorldCereal product over this AOI (reserved id, empty).
- Fine crop classes are **not enabled** — the label/validation gates
  (`docs/fine-classifier-experiment.md`) cannot be met from open data.
- Maize confidence is high but its confident area (0.30 km²) is below the
  0.5 km² gate, so it gets **no dedicated 3D model** — legend and raw data only.
- Every height is a **fixed visual preset**; every boundary is AI-derived,
  **not** a cadastral or ownership boundary. The UI states both.

## Terrain status

The terrain is a 5 m bare-earth DTM merged from official sources: Geoscience
Australia 5 m LiDAR (42.8 % of the AOI) plus NSW Spatial Services 5 m elevation
(57.3 % fill); small voids (< 2 %) are touched up from Copernicus GLO-30.
The NSW stereo product includes canopy over forested hills while the GA LiDAR
is bare-earth. See `terrain/terrain_manifest.json`,
`docs/data-lineage.md` and `docs/dtm-official-source.md`.

## Run

```bash
npm install
npm run dev        # http://127.0.0.1:5173
npm run build      # production build (static, deployable to GH Pages / CF Pages)
npm run test       # vitest unit tests
npm run preview    # serve the production build
```

## Data pipeline (data-prep/)

Python 3.14 env: `data-prep/environment.yml` (mamba) or
`data-prep/requirements-lock.txt` (pip; rasterio bundles GDAL, no separate
GDAL/osgeo install needed). Earth Engine authentication:

```bash
earthengine authenticate     # one-time, interactive (opens browser)
```

Then, in order:

```bash
python gee_preflight.py                    # measure availability (writes reports/)
python export_dtm.py                       # 5 m DTM (as-is, with gaps)
python export_s2_rgb.py                    # 2021 S2 RGB (scene selection inside)
python export_worldcover_worldcereal.py    # 10 m thematic rasters
python export_dtm_official.py              # official GA LiDAR + NSW 5 m DTM
python merge_official_dtm.py               # merge official DTM pieces
python build_classification.py             # coarse class maps (raw + display)
python verify_alignment.py                 # fail-loud grid checks + QA overlay
python build_terrain_pyramid.py            # uint16 quantised terrain tiles
python build_textures.py                   # webp/png browser textures
python build_crop_instances.py             # fields or classification patches
python run_ftw_fields.py                   # optional FTW boundary attempt
python build_instance_placements.py        # AOI-wide crop placement tiles
python query_crop_labels.py                # label audit (fine classifier gates)
python extract_alphaearth_features.py      # optional experiment features
python train_field_classifier.py           # optional, refuses without labels
python generate_reports.py                 # preflight_report.json + stats/
```

Every download is measured and recorded — nothing is fabricated. Data year
policy: all thematic layers 2021; DTM acquisition disclosed separately.

## Layout

```text
data-prep/          # acquisition + processing scripts (Python)
public/data/wagga-2021/   # browser data products (json, tiles, textures)
src/                # Vite + TypeScript + Three.js app
docs/               # data lineage, methods, decisions, experiments
tests/              # integration tests; unit tests colocated in src
```

## Deployment

`npm run build` emits a fully static `dist/` (relative base path) suitable for
GitHub Pages or Cloudflare Pages; no server component, no API keys, no
client-side ML. Large directories (`public/data/wagga-2021/terrain`) are
~45 MB total (delta-shuffle + zlib terrain tiles); individual files are well
under hosting per-file limits.

## Documentation

- `docs/data-formats.md` — file formats and coordinate contract
- `docs/data-lineage.md` — sources, coverage measurements, licenses
- `docs/classification-method.md` — class construction + measured areas
- `docs/architecture-decisions.md` — versions and design decisions
- `docs/fine-label-search.md` / `docs/fine-classifier-experiment.md`
- `docs/ftw-attempt.md` / `docs/dtm-official-source.md`
- `docs/performance-report.md` — measured budgets (Phase F)
- `docs/crop-3d-assets.md` — production crop LOD strategy and free-asset references
- `THIRD_PARTY_NOTICES.md` — attribution strings
