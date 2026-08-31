# Data lineage

All thematic layers target year **2021**. AOI: 25 km × 25 km, EPSG:7855
(west 529000, south 6109000, east 554000, north 6134000). Measured, never
assumed — see `public/data/wagga-2021/preflight_report.json` for numbers.

## Terrain (5 m bare-earth DTM)

| step | source | result |
|---|---|---|
| primary | `AU/GA/AUSTRALIA_5M_DEM` (GA 5 m SRS DEM) via Earth Engine | measured **42.93 %** valid coverage (southern half; northern 10 km empty — LiDAR acquisition gap) |
| official track | verified programmatically (see `docs/dtm-official-source.md`) | **GA `DEM_LiDAR_5m_2025` WCS** (bare-earth LiDAR, 42.75 %, MAE 1.7 m vs NSW SpotHeight AHD points) + **NSW Spatial Services `NSW_5M_Elevation`** stereo 5 m (100 % coverage, MAE 1.4 m via the documented native-EPSG:3857 workaround) |
| **final DTM in this build** | merge: GA LiDAR 5 m where valid + NSW 5 m stereo fill (`data-prep/merge_official_dtm.py`) | **100 % coverage from two genuine official 5 m sources** — no 30 m data anywhere in the final terrain |
| ELVIS 1 m LiDAR | `WAGGA WAGGA 202009/202412`, `COOLAMON 202009` exist over the AOI | not obtainable programmatically right now: `downloadables` API returns HTTP 500 (server-side outage, 2026-08) and S3 buckets are Requester-Pays; manual steps documented in `docs/dtm-official-source.md` §7 |

Caveat (disclosed): the NSW stereo 5 m product includes canopy over forested
hills; the GA product is bare-earth. The canopy-height bias is confined to the
northern forested areas where GA LiDAR has no coverage.

Acquisition period: GA LiDAR surveys 2001–2015 (236 national surveys); NSW
stereo DEM (DFSI 2019). The DTM may legitimately be older than 2021
(bare-earth surface); both vintages are disclosed in
`stats/source_manifest.json`.

## Sentinel-2 RGB

- Source `COPERNICUS/S2_SR_HARMONIZED`, bands B4/B3/B2, 10 m.
- 24 scenes Aug–Nov 2021 intersect the AOI (16 in the preferred Aug 15–Oct 31 window).
- **Cloud Score+ available for all 24** (`GOOGLE/CLOUD_SCORE_PLUS/V1/S2_HARMONIZED`), combined with SCL cloud/shadow/cirrus masking.
- Selection: per-scene clear fraction scored at 60 m; **single clearest scene 2021-08-10 (S2B_MSIL2A_20210810T001109, 100 % clear)** exceeded the 95 % threshold, so no composite was needed — field texture is preserved by construction.

## Land cover / cropland

- `ESA/WorldCover/v200` 2021 (CC-BY 4.0): full background classification.
- `ESA/WorldCereal/2021/MODELS/v100` (CC-BY 4.0): temporarycrops + wintercereals + maize + irrigation available over the AOI (1 mosaic each; irrigation 2 scenes). **springcereals has no product over this AOI** ⇒ class 24 reserved but empty.
- Classification + confidence bands both exported; confidence threshold 60/100.
- Coarse map construction and display cleaning are documented in `docs/classification-method.md`.

## Optional layers

- `GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL` 2021: available (1 tile). Used only by the optional fine-classifier experiment — **not enabled** (see `docs/fine-classifier-experiment.md`).
- Field boundaries: FTW attempt documented in `docs/ftw-attempt.md`; otherwise classification patches (connected components of the crop raster), explicitly labelled as patches, not cadastral boundaries.

## Exact raster grids

```text
DTM      5000 x 5000 @ 5 m   transform [5,0,529000, 0,-5,6134000]
thematic 2500 x 2500 @ 10 m  transform [10,0,529000, 0,-10,6134000]
```

Alignment is verified by `data-prep/verify_alignment.py` (CRS, bounds, size,
transform, half-pixel, orientation checks + visual overlay `work/alignment_qa_overlay.png`).

## Licenses (summary)

| dataset | license |
|---|---|
| GA 5 m SRS DEM | CC-BY 4.0, © Commonwealth of Australia (Geoscience Australia) |
| Copernicus DEM GLO-30 | free/open, contains modified Copernicus data |
| Sentinel-2 | Copernicus Sentinel data 2021 (ESA), free/open |
| WorldCover v200 | CC-BY 4.0, © ESA WorldCover project |
| WorldCereal 2021 | CC-BY 4.0, © ESA WorldCereal project |
| Google Satellite Embedding | Earth Engine catalog terms |

Full strings: `public/data/wagga-2021/attribution.json`.
