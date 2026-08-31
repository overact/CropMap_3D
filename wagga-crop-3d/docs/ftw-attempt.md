# FTW field-boundary attempt — Wagga 25 km box, year 2021

**Date:** 2025-09-01 (UTC) · **Result: SUCCESS** (full 25 km × 25 km AOI, CPU-only)
**Time taken:** ~60 min wall-clock (inside the 60–75 min budget; no fallback needed)

AOI: west=529000, south=6109000, east=554000, north=6134000 (EPSG:7855;
WGS84 147.3184288,-35.1615050 → 147.5912996,-34.9350503). Target year 2021.

## Outputs

| File | Description |
|---|---|
| `data-prep/work/ftw_fields.geojson` | **5,369 field polygons, EPSG:7855** (main deliverable) |
| `data-prep/work/ftw_fields_qa.png` | QA overlay: polygons (cyan) on S2 RGB quicklook (2021-09-24) |
| `data-prep/work/ftw_attempt/` | all intermediates (stack, inference rasters, raw geojson, ckpt, scripts) |

## What was installed (into `wagga-crop3d` env, via pip)

- `torch 2.13.0+cpu` + `torchvision 0.28.0+cpu` (CPU wheels from download.pytorch.org — avoids the ~2.5 GB CUDA wheel)
- `ftw-tools 1.4.3` (PyPI stable; the GitHub repo is `fieldsoftheworld/ftw-baselines` — plural; note the installed package imports as `ftw`/`ftw_cli`, not `ftw_tools`)
- `torchgeo` **downgraded 0.10.0 → 0.7.2**: ftw-tools 1.4.3 does `from torchgeo.transforms import AugmentationSequential`, which moved in torchgeo 0.8 (first inference attempt crashed with ImportError)
- GOTCHA: `/etc/pip.conf` adds unreachable `pypi.ngc.nvidia.com` as extra-index; all pip commands here need `PIP_CONFIG_FILE=/dev/null`

Version note: the task mentioned "3-window" inference — that is the unreleased 2.0.x line
(PyPI betas `2.0.0b*`). The stable 1.4.3 CLI uses the published **2-window** model
(Window A/B, 8-band stack: B04,B03,B02,B08 × 2). We used the stable path.

## Commands run (all CPU, `--gpu -1` is the tool's default)

```bash
# 1. imagery: 2-window S2 L2A stack for the bbox (both scenes MGRS 55HEB, baseline 03.00)
ftw inference download \
  --win_a S2B_MSIL2A_20210711T001109_R073_T55HEB_20210711T082339 \   # 2021-07-11, cloud 1.0% (winter sowing window)
  --win_b S2A_MSIL2A_20210924T001111_R073_T55HEB_20210924T182628 \   # 2021-09-24, cloud 0.04% (peak canopy)
  -o wagga_2021_AB.tif \
  --bbox 147.3184288,-35.1615050,147.5912996,-34.9350503
# → 2500×2524 px, 8 bands uint16, 10 m, EPSG:32755 (24 s)

# 2. model: GitHub release asset (ftw-tools 1.4.3 needs a local .ckpt; no auto-download)
#    https://github.com/fieldsoftheworld/ftw-baselines/releases/download/v1/3_Class_FULL_FTW_Pretrained.ckpt (204.5 MB)
#    EfficientNet-b3 U-Net, 8 in-channels, 3 classes (other/boundary/field)

# 3. inference (see "stitching bug" below — final run used a 1024 px replicate-padded stack)
OMP_NUM_THREADS=32 ftw inference run wagga_2021_AB_pad1024.tif \
  -m 3_Class_FULL_FTW_Pretrained.ckpt -o wagga_2021_inference_pad1024.tif --gpu -1 -f
# → 123 s on 32 CPU threads (the unpadded 2500×2524 run itself is only ~48 s)

# 4. polygonize (defaults: simplify 15 m, min_size 500 m²) → output CRS 32755, then reprojected to 7855
ftw inference polygonize wagga_2021_inference_v2.tif -o ftw_fields_32755.geojson -f   # 1.2 s
# geopandas .to_crs(7855) → work/ftw_fields.geojson
```

Scene selection notes: the first pair tried (2021-06-21 + 2021-09-24) was **rejected by the
tool** ("Processing version of imagery differs") — MSPC holds those scenes at S2 processing
baselines 02.12 vs 03.00; ftw requires both windows at the same baseline. Fixed by using
2021-07-11 (baseline 03.00) for window A. `ftw inference all` (crop-calendar auto selection)
was not used; windows were picked manually via PC STAC (bbox fully inside tile 55HEB for
both dates, verified geometrically).

## Results

- **5,369 polygons** in EPSG:7855, bounds [529000, 6108880, 554000, 6134120]
- Area (ha): **median 0.63, mean 5.39, p90 16.0, max 219.9; total 28,950 ha** (≈46% of the
  62,500 ha box)
- Size distribution: <0.5 ha: 2,498 · 0.5–2: 1,076 · 2–5: 596 · 5–10: 417 · 10–20: 349 ·
  20–50: 351 · >50: 82
- Visual QA (`ftw_fields_qa.png`): boundaries trace the rectangular paddock mosaic well
  across the whole box; Wagga urban area and the Murrumbidgee corridor are mostly excluded,
  with some false positives over urban edges / woody terrain (east & south-east), which is
  a known FTW behaviour (README recommends `ftw inference filter-by-lulc` with
  io-lulc-annual-v02 as an optional post-filter — **not run**, out of time box).

## Bug found & fixed: silently missing top strip (worth knowing for reuse)

The naive full-bbox run (`ftw inference run` on the 2500×2524 stack) produced an inference
raster whose **top 668 rows (≈6.7 km × 25 km, 16.7 km²) were 100% class 0** — no error, no
warning. Diagnosis (instrumented): torchgeo 0.7's `GridGeoSampler` anchors windows to the
raster bottom and strides up by `patch−2×padding` = 896 px; when the height isn't a multiple
of the stride the topmost window starts at a **negative pixel row**, and ftw 1.4.3's stitch
loop computes `ptop = top + padding` → negative → `output_mask[ptop:pbottom]` is an empty
slice, i.e. the top patch row is silently dropped. Verified by inferring the top strip as a
standalone crop (works fine: 15.6% field). Padding to 2688 px (3×896) did NOT fix it (top
window still negative); **replicate-padding 1024 px on all four sides** does — after
cropping back, prediction coverage is complete (rows 0–2523, cols 0–2499).

## Caveats / honesty notes

- The polygonized field area (46.3% of box) equals the model's class-1 fraction — i.e. the
  tool's polygonize masks that class; per-class semantics of this checkpoint were not
  independently re-verified beyond the visual QA.
- 2,498 polygons are <0.5 ha (likely over-segmentation) and 82 are >50 ha (max 220 ha,
  likely over-merged contiguous cropping land); size-based cleaning is advisable before use.
- 4326→7855 transform via pyproj treats WGS84≈GDA2020 (no distortion grids applied;
  sub-2 m level, fine for 10 m imagery).
- GPU not used (none needed at this AOI size; CPU inference was 48 s unpadded).

## Recommended fallback (not needed — pipeline succeeded)

The contingency (connected-component patches from a classification raster) was **not**
required. If this output is cleaned up later, the practical next steps are: (1) drop or merge
components by area/compactness thresholds (handles the <0.5 ha shards and >50 ha merges),
(2) run `ftw inference filter-by-lulc` (io-lulc-annual-v02) to remove urban/woody false
positives, (3) for larger AOIs reuse the 1024 px pad-and-crop workaround until the ftw
stitcher bug (torchgeo ≤0.7 `GridGeoSampler` + ftw 1.4.3 stitch loop) is fixed upstream.
