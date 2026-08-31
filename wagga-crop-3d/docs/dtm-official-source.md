# Official high-resolution DEM sources for the Wagga Wagga (NE) AOI

**Date:** 2026-08-28 · **Task:** obtain a genuine high-resolution (1 m / 5 m) bare-earth
DEM covering the rural box NE of Wagga Wagga, NSW, programmatically.

**AOI (EPSG:7855, GDA2020 / MGA zone 55):** west=529 000, south=6 109 000,
east=554 000, north=6 134 000 (25 × 25 km).
In GDA94/WGS84 degrees: 147.318429, −35.161505 → 147.591294, −34.935063.

---

## 1. Verdict (TL;DR)

| # | Source | Resolution | AOI coverage | Programmatic access | Status (verified 2026-08) |
|---|--------|-----------|--------------|---------------------|---------------------------|
| 1 | **GA WCS `DEM_LiDAR_5m_2025`** — DEM of Australia derived from LiDAR 5 m grid | 5 m, LiDAR | **~43 % of AOI** (southern half only) | ✅ full (OGC WCS 1.0.0/2.0.1) | ✅ **works** — `dtm_official_ga_lidar5m_partial.tif` written, 42.75 % valid |
| 2 | **NSW ImageServer `NSW_5M_Elevation`** (Spatial Services, maps.six.nsw.gov.au) | 5 m, stereo-photogrammetry (not LiDAR) | **100 % of AOI** | ✅ full (ArcGIS `exportImage`) | ✅ **works** — `dtm_official.tif` written (with a critical workaround, see §5.2) |
| 3 | **ELVIS 1 m LiDAR DEM tiles** (`WAGGA WAGGA 202009`, `WAGGA WAGGA 202412`, `COOLAMON 202009`…) | 1 m (also 2 m/5 m products) | 100 % (per ELVIS `identify`) | ⚠️ API exists, **server broken** | ❌ `downloadables` endpoint returns HTTP 500 for any AOI (see §4); S3 buckets are Requester-Pays, anonymous access blocked |

**Bottom line:** a complete official 5 m DEM for the whole AOI is obtainable
programmatically **today** (NSW ImageServer, source 2), and the genuinely
LiDAR-derived 5 m bare-earth product covers the southern ~43 % (source 1 —
matches the GEE `AU/GA/AUSTRALIA_5M_DEM` gap exactly). 1 m LiDAR for the
northern half *exists* in ELVIS (Wagga Wagga 2020/2024 captures) but cannot be
pulled programmatically until GA fixes the ELVIS download API; the web-UI
fallback is in §7.

**Recommendation for the CropMap_3D pipeline:** use `dtm_official_ga_lidar5m_partial.tif`
(genuine LiDAR bare-earth) for the southern part, and `dtm_official.tif` (NSW
stereo 5 m) to fill the northern half, or use NSW-only if a single homogeneous
vintage is preferred. Both files are EPSG:7855 @ 5 m with `-9999` nodata.

---

## 2. What was researched (leads a–e)

### a. ELVIS direct download URLs (nswtopo `docs/relief.md`)

The doc ([mholling/nswtopo · docs/relief.md](https://github.com/mholling/nswtopo/blob/master/docs/relief.md))
documents that NSW ELVIS DEM tiles are delivered **doubly-zipped** (a ZIP
containing a ZIP containing the GeoTIFF) and recommends manual download via the
ELVIS web UI. It contains **no URL patterns**; `nswtopo`'s `relief` command only
reads local files. Conclusion: nswtopo is not a source of download URLs.

The legacy ELVIS FME endpoint documented in Andrew Harvey's
[“ELVIS 1m DEM bbox” gist](https://gist.github.com/andrewharvey/55714a6a90160018fca0f11c6446d8ce)
(`https://elvis-ga.fmecloud.com/fmedatastreaming/elvis_indexes/ReturnDownloadables.fmw`)
was tested: **HTTP 401, `WWW-Authenticate: Basic realm="FME Server
Authentication"`** — the anonymous 2018-era datastream is gone.

### b. nico579/lidar2map

Provider source ([au_ga.py](https://github.com/nico579/lidar2map/blob/main/providers/au_ga.py),
[au_nsw.py](https://github.com/nico579/lidar2map/blob/main/providers/au_nsw.py)) yielded two
working endpoint recipes:
- GA national 5 m LiDAR DEM via **WCS 1.0.0** at `services.ga.gov.au`, coverage
  id `1`, native CRS EPSG:4283 only, ~5.5063e-05° × 5.1601e-05° pixels;
- NSW state-wide 5 m via `maps.six.nsw.gov.au` `NSW_5M_Elevation/ImageServer`
  `exportImage` (native EPSG:3857, 5 m pixels).

### c. ELVIS ReturnDownloadables / modern API

The current ELVIS web app ([elevation.fsdf.org.au](https://elevation.fsdf.org.au)) is an Angular
bundle whose JS reveals the modern backend:

| Endpoint | Purpose | Status |
|---|---|---|
| `GET https://api.elevation.fsdf.org.au/elevation/identify?latitude=..&longitude=..` | LiDAR project footprints at a point | ✅ works |
| `GET https://api.elevation.fsdf.org.au/elevation/downloadables?polygon=POLYGON((lon lat,...))` | catalogue of downloadable tiles (per-tile **presigned S3 `file_url`**) | ❌ HTTP 500 for every polygon (2026-08) |
| `POST https://api.elevation.fsdf.org.au/elevation/initiateJob` | queue an Order-Data job (after S3 upload to `ga-elvis-uploads-prod`) | unused here |

The polygon parameter is WKT in lon/lat (the app converts from its internal
EPSG:3857 to EPSG:4326 before sending; verified from the bundle:
`datumProjection:"EPSG:3857"`, `displayProjection:"EPSG:4326"`).
Tested: tiny/large/trimmed/reversed polygons, Sydney and Wagga AOIs,
`metadata=true|false`, `+`-encoding, HTTP/2, browser header sets —
**always `500 {"message":"Unexpected error occurred"}`** while `identify` works,
i.e. a server-side outage (most plausibly the FME backend behind it, consistent
with the 401 on the legacy FME endpoint).

`identify` (working) told us exactly which projects cover the AOI:

| AOI part | ELVIS projects (source, type) |
|---|---|
| Centre | WAGGA WAGGA 202009 (NSW, LiDAR 1 m) · Wagga Wagga 2009 (GA, LiDAR) · WAGGA WAGGA 201402 (NSW, 5 m DEM) · WAGGA WAGGA 202512 (NSW LiDAR, captured 2025-12-07/10, 10 pts/m²) · WAGGA WAGGA 202412 (NSW LiDAR, 2024-12-11/18, 10 pts/m²) |
| North (−34.98) | WAGGA WAGGA 202009 (1 m) · COOLAMON 201502 (5 m) · WAGGA WAGGA 202412 (LiDAR) · COOLAMON 202009 (1 m) |
| South (−35.12) | as centre + GA “Wagga Wagga 2009” |

The tile objects come from **Requester-Pays S3 buckets** (`nsw-elvis`,
`nsw-spatial-services-elvis`); anonymous `ListObjects`/`GetObject` both return
`AccessDenied … Requester Pays buckets. Please authenticate.` (verified). So
ELVIS tiles are only reachable via presigned `file_url`s minted by the
`downloadables` API — currently down.

### d. NSW open-data portals

- `data.nsw.gov.au` (CKAN): no direct Wagga/Murrumbidgee LiDAR DEM downloads;
  the FSDF “Elevation and Depth — DEM” record defers to ELVIS. Flood-study DEMs
  exist but are small/local (Darlington Point, Jerilderie — not our AOI).
- `portal.spatial.nsw.gov.au`: `Hosted/Elevation_Index_Public` FeatureServer
  confirms official 5 m DEM products `WaggaWagga-DEM-AHD_55_5m`,
  `Coolamon-DEM-AHD_55_5m`, `Junee-…`, `Tarcutta-…` (2 m contours, slope, aspect)
  for the AOI map sheets — again distributed via ELVIS, not direct URLs.
- `NSW_Elevation_and_Depth_Theme` FeatureServer provides **SpotHeight** survey
  points — used here as independent ground truth for accuracy validation (§6).

### e. GA WCS endpoints

- **`https://services.ga.gov.au/gis/services/DEM_LiDAR_5m_2025/MapServer/WCSServer`**
  — “DEM of Australia derived from LiDAR 5 m Grid” (236 LiDAR surveys
  2001–2015, ~245 000 km², CC BY 4.0). `GetCapabilities`/`DescribeCoverage`
  OK; coverage id `Coverage1` (2.0.1) / `1` (1.0.0); native EPSG:4283;
  reprojection requests in 3857/7855 are rejected (HTTP 400) — query in 4283
  and reproject client-side.
  Metadata: [ecat record](https://ecat.ga.gov.au/geonetwork/srv/eng/catalog.search#/metadata/22be4b55-2466-4320-e053-10a3070a5236),
  [researchdata.edu.au](https://researchdata.edu.au/digital-elevation-model-grid-wcs/3426741).
- The ELVIS app also uses `https://portal.ga.gov.au/proxy/https://services.ga.gov.au/gis/services/DEM_SRTM_1Second_over_Bathymetry_Topography_2024/MapServer/WCSServer`
  for elevation profiles (1″ SRTM-based — too coarse for this task).

---

## 3. Verified AOI coverage (real HTTP requests, not catalogue claims)

GA WCS sampled on a 3-column × 22-row grid of 2 km squares across the AOI
(valid = pixels ≠ 0; GA encodes voids as `0.0`):

- Coverage is solid from the southern edge to ≈ **lat −35.05**, with a ragged
  boundary (west column reaches −35.04; centre −35.05; east ends ≈ −35.10).
- **Everything north of ≈ −35.03 is 0.0 (void).**
- Full-AOI download merged into EPSG:7855: **42.75 % of pixels valid**
  (metadata `ga_valid_fraction`) — independently matching the ~43 % GEE
  `AU/GA/AUSTRALIA_5M_DEM` coverage figure.

NSW ImageServer `NSW_5M_Elevation` returned 100 % valid elevation over the
whole 25 × 25 km box (min 157 / max 494 / mean 244 m AHD).

---

## 4. What `export_dtm_official.py` downloads

Script: [`wagga-crop-3d/data-prep/export_dtm_official.py`](../data-prep/export_dtm_official.py)

```
python export_dtm_official.py                 # full 25 km box, source=auto
python export_dtm_official.py --subset-km 2   # 2 km test square first
python export_dtm_official.py --source ga5m   # LiDAR only (partial cover)
python export_dtm_official.py --source nsw5m  # full-cover stereo DEM
python export_dtm_official.py --source elvis  # 1 m tiles (needs GA to fix API)
```

- `auto`: tries ELVIS first; on failure downloads **both** verified products.
- **nsw5m**: tiles the AOI in the service's native EPSG:3857 grid (10 km,
  2000 px tiles, ≤2 retries), saves served GeoTIFFs, merges and reprojects
  client-side to EPSG:7855 @ 5 m → `work/dtm_official.tif` (~49 MB, deflate).
- **ga5m**: WCS 1.0.0 `GetCoverage` tiles (10 km) in EPSG:4283, voids (`0.0`)
  masked to nodata, merged and reprojected to EPSG:7855 @ 5 m →
  `work/dtm_official_ga_lidar5m_partial.tif` (~23 MB).
- **elvis**: WKT polygon → `downloadables` API → presigned `file_url`s →
  doubly-zipped tiles unzipped → mosaicked/reprojected. Currently fails with
  a clear message when the endpoint 500s (documented above).
- Sidecar `work/dtm_official_metadata.json`: source(s), endpoints, tile counts,
  valid-pixel fractions, licenses, ELVIS project provenance (from `identify`),
  timestamps, per-source outcome.

**Actually downloaded in this session** (all written to `data-prep/work/`):

| File | Source | Size | Coverage |
|---|---|---|---|
| `dtm_official.tif` | NSW `NSW_5M_Elevation`, 16 tiles native-3857 → EPSG:7855 | 51.0 MB | 99.99 % of AOI (only outermost edge pixels nodata) |
| `dtm_official_ga_lidar5m_partial.tif` | GA `DEM_LiDAR_5m_2025` WCS, 9 tiles | 23.3 MB | 42.75 % of AOI (southern half) |
| `dtm_official_metadata.json` | — | ~10 kB | provenance |

(2 km test subset was run first per protocol; 1 m ELVIS data could not be
tested at scale because the API is down — see §1.)

---

## 5. Service quirks discovered (important!)

### 5.1 GA 5 m LiDAR
- Voids are **`0.0`**, not a nodata flag — must be masked or hillslopes will
  show kilometre-scale cliffs.
- WCS accepts **EPSG:4283 only**; request in degrees, reproject yourself.

### 5.2 NSW `NSW_5M_Elevation` on-the-fly reprojection is broken
Requesting `exportImage` with `bboxSR=7855&imageSR=7855` returns AOI content
**labelled with a stretched/incorrect geotransform** — validated against 51
official NSW SpotHeight survey points: **MAE 53 m**, and terrain cross-correlation
against the (accurate) GA grid shows a ~1.5 km spatially-varying displacement.
The server even returns the *same bytes* for a 3857-labelled request, i.e.
`bboxSR` is effectively ignored for the pixel grid.
**Workaround (implemented):** request native EPSG:3857 tiles
(`bboxSR=3857&imageSR=3857`, bbox computed from the AOI corners) and reproject
client-side — this validates at **MAE ≈ 1.4 m** vs spot heights (n=1 in the
first test box) and agrees with the GA LiDAR grid.

### 5.3 ELVIS
- Legacy FME `ReturnDownloadables.fmw`: HTTP 401 (Basic auth required).
- Modern `api.elevation.fsdf.org.au/elevation/downloadables`: HTTP 500 for
  every polygon (2026-08); `identify` works fine.
- `nsw-elvis` / `nsw-spatial-services-elvis` S3 buckets: Requester Pays —
  anonymous listing/download impossible; presigned URLs come only from the
  `downloadables` API (or via the web UI's Order-Data flow, which emails a
  download link).

---

## 6. Accuracy validation (independent ground truth)

NSW official **SpotHeight** survey points (Elevation & Depth Theme FeatureServer,
51 points in the AOI, AHD), sampled from the final deliverables:

| DEM | n | mean err | MAE |
|---|---|---|---|
| NSW 5 m stereo, native-3857 request → 7855 (`dtm_official.tif`) | 51 | **−0.70 m** | **1.25 m** ✅ |
| GA 5 m LiDAR → 7855 (`dtm_official_ga_lidar5m_partial.tif`) | 32 | −1.2 m | **1.7 m** ✅ |
| NSW 5 m stereo via 7855 request (broken mode — not used) | 51 | +1.1 m | **53.1 m** ❌ |

Cross-agreement in the GA-covered overlap (10.69 M pixels): GA − NSW mean
**−0.21 m**, 99.6 % of pixels within 5 m — the two independent products agree
to LiDAR accuracy on the open farmland; larger residuals concentrate over
forested hills where the stereo product includes canopy while the GA product
is bare-earth.

---

## 7. Manual fallback: ELVIS web UI (for the 1 m LiDAR)

If you need the 1 m LiDAR (northern AOI) before GA fixes the API:

1. Open **https://elevation.fsdf.org.au** (ELVIS). Pan/zoom to NE of Wagga
   Wagga, NSW.
2. Toolbar → **Order Data** (right panel) → draw the AOI polygon, or use
   *upload* with this AOI file (save as `aoi_wagga_ne.geojson`):

   ```json
   {
     "type": "Polygon",
     "coordinates": [[
       [147.318429, -35.161505],
       [147.318429, -34.935063],
       [147.591294, -34.935063],
       [147.591294, -35.161505],
       [147.318429, -35.161505]
     ]]
   }
   ```
3. In the dataset tree select **DEMs** for the NSW Government sources:
   *WAGGA WAGGA 202009* and *WAGGA WAGGA 202412* / *COOLAMON 202009* (**1 Metre**),
   and optionally *WAGGA WAGGA 201402* / *COOLAMON 201502* (**5 Metre**), plus
   Geoscience Australia “Wagga Wagga 2009” (5 m). Do **not** take point clouds
   unless you want to process LAS yourself.
4. Enter your email, choose output coordinate system
   **GDA2020 / MGA zone 55 (EPSG:7855)** (or leave native GDA94/MGA55), format
   **GeoTIFF**, and submit. ELVIS processes the job and emails a download URL
   (files arrive doubly-zipped: unzip twice to reach the GeoTIFF tiles).
5. Mosaic the tiles and reproject to EPSG:7855 (e.g. with `mosaic_to_7855()`
   from `export_dtm_official.py`, or `gdalwarp -t_srs EPSG:7855 -tr 1 1`).

---

## 8. Licenses / attribution

| Product | Attribution |
|---|---|
| GA DEM of Australia derived from LiDAR 5 m grid | © Commonwealth of Australia (Geoscience Australia) — **CC BY 4.0** |
| NSW `NSW_5M_Elevation` ImageServer (stereo 5 m) | © State of New South Wales (NSW Spatial Services / DFSI) — **CC BY 4.0** (service `copyrightText`: “DFSI 2019”) |
| ELVIS NSW LiDAR DEM tiles (1 m/5 m) | © State of New South Wales — **CC BY 4.0** (per-dataset license returned by the API) |

Any published map/DEM derived from these must carry the corresponding
attribution string.

## 9. Links

- ELVIS: https://elevation.fsdf.org.au (UI) · API: `https://api.elevation.fsdf.org.au/elevation/{identify,downloadables,initiateJob}`
- GA 5 m LiDAR WCS: `https://services.ga.gov.au/gis/services/DEM_LiDAR_5m_2025/MapServer/WCSServer`
- NSW 5 m ImageServer: `https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer`
- NSW elevation index: `https://portal.spatial.nsw.gov.au/server/rest/services/Hosted/Elevation_Index_Public/FeatureServer`
- NSW spot heights: `https://portal.spatial.nsw.gov.au/server/rest/services/NSW_Elevation_and_Depth_Theme/FeatureServer/0`
- References: [nswtopo relief.md](https://github.com/mholling/nswtopo/blob/master/docs/relief.md) ·
  [andrewharvey gist](https://gist.github.com/andrewharvey/55714a6a90160018fca0f11c6446d8ce) ·
  [lidar2map providers](https://github.com/nico579/lidar2map/blob/main/providers/au_ga.py) ·
  [GA ecat metadata](https://ecat.ga.gov.au/geonetwork/srv/eng/catalog.search#/metadata/22be4b55-2466-4320-e053-10a3070a5236)
