# Data formats (public/data/wagga-2021)

All grid data covers the fixed AOI: west=529000, south=6109000, east=554000, north=6134000,
EPSG:7855 (GDA2020 / MGA Zone 55), units metres. 25 km x 25 km.

## Scene coordinates (Three.js)

```text
localX = easting - 541500      (ORIGIN_E)
localZ = -(northing - 6121500) (ORIGIN_N)   // north -> -Z; initial camera south of AOI looking north (-Z direction is far/north)
localY = elevation - baseElevation
```

`baseElevation` comes from `terrain/terrain_manifest.json` (first DTM percentile rounded down to 5 m).

proj4 with `proj4.defs("EPSG:7855", ...)` converts EPSG:7855 <-> WGS84 for the inspector display.

## Terrain

`terrain/terrain_manifest.json`:

```jsonc
{
  "aoi": {...}, "origin": {"easting": 541500, "northing": 6121500},
  "baseElevation": 175,            // example
  "firstPercentileElevation": 176.4,
  "levels": {
    "overview40": {"res": 40, "vertices": 126, "tiles": "5x5", "tileSizeM": 5000},
    "lod20": {"res": 20, "vertices": 51, "tiles": "25x25", "tileSizeM": 1000},
    "lod10": {"res": 10, "vertices": 101, "tiles": "25x25", "tileSizeM": 1000},
    "lod05": {"res": 5,  "vertices": 201, "tiles": "25x25", "tileSizeM": 1000}
  },
  "overview": { "block_r_c.bin.zlib": {"elevationOffset": ..., "elevationScale": ..., "nodata": -9999, "encoding": "delta-shuffle"} },
  "lodTiles": { "lod20": {...}, "lod10": {...}, "lod05": {...} }
}
```

Tile binaries: `overview40/block_<row>_<col>.bin.zlib`, `lodXX/tile_<row>_<col>.bin.zlib`.
Row 0 = northernmost, col 0 = westernmost. Current tiles use `encoding:
"delta-shuffle"`: row 0 stores the quantised Uint16 as-is, row i stores
`(row i - row i-1) mod 65536` per column, then all low bytes are followed by
all high bytes and the result is zlib-compressed. Legacy tiles without the
`encoding` field are zlib-compressed little-endian Uint16, row-major. In both
cases the decoded grid is `vertices x vertices`, vertex (i, j) is the grid
point at

```text
easting  = tileWestE  + j * (tileSizeM / (vertices-1))
northing = tileNorthN - i * (tileSizeM / (vertices-1))
```

Decode: `height_m = u16 * elevationScale + elevationOffset` (per-tile metadata from manifest).
Overview tiles 126x126 (625 intervals of 40 m over 5 km — note: 5 km/40 m = 125 intervals = 126 vertices).
LOD tiles are 1 km: 51/101/201 vertices (50/100/200 intervals).

Meshing: positions on this grid, shared reusable index buffers per LOD, skirts around each
tile to prevent cracks, per-tile computeVertexNormals or precomputed normals.

## Textures

All 2500 x 2500 pixels, one pixel = 10 m grid cell of the AOI, north-up
(pixel (0,0) = NW corner at easting 529000, northing 6134000). UV mapping on terrain:
`u = (easting - 529000)/25000`, `v = 1 - (6134000 - northing)/25000` (Three.js v grows upward
from the south edge). Textures use `THREE.NearestFilter` for class data, linear OK for RGB.

- `textures/s2_rgb_2021.webp` — Sentinel-2 RGB, stretched 2-98%, sRGB
- `textures/s2_rgb_hillshade_2021.webp` — RGB pre-multiplied by hillshade
- `textures/thematic_2021.png` — packed lossless RGBA8:
  - R = display crop class id (see class table)
  - G = WorldCereal confidence 0-100 (0 where no crop info)
  - B = WorldCover 2021 class id (10 tree, 20 shrub, 30 grass, 40 cropland, 50 built, 60 bare, 80 water)
  - A = flags stored as 255/0 (bit0 = raw temporary-crop detection; 255 keeps RGB canvas-decode-safe)
  - Read with `texelFetch`-style nearest sampling; NO colour-space conversion (keep as raw data; use `texture.colorSpace = NoColorSpace` and a custom shader path or manual decode in worker).
- `textures/crop_class_raw_2021.png` (grayscale ids) — raw-class view / inspector.
  Confidence/display/WorldCover/mask rasters stay in `data-prep/work/` for QA;
  the packed thematic RGBA already carries the channels the browser needs.

## Class ids (R = display class)

```text
0 NoData            1 Water           2 Built-up        3 Tree cover
4 Shrubland         5 Grassland/pasture proxy           6 Bare or sparse
7 Wetland/other     10 Cropland unresolved              20 Winter cereals
21 Maize            22 Other temporary crops            23 Low-confidence crop
24 Spring cereals (NOT present in this AOI in 2021 - reserved id, must not appear)
30+ fine classes (NOT enabled in this build)
```

## JSON assets

- `metadata.json` — project/year/sources/labels-visible
- `preflight_report.json` — measured coverage, decisions, provenance summary
- `stats/class_area.json`, `stats/confidence_stats.json`, `stats/coverage_stats.json`,
  `stats/source_manifest.json`, `stats/crop_model_enable.json`
- `attribution.json` — display strings for the about panel

## Fixed crop-height presets (goal 17)

```ts
const CROP_HEIGHTS_M = { winterCereals: 0.90, springCereals: 0.90, maize: 2.20,
  otherTemporary: 0.75, canola: 1.20, pulses: 0.60, grassland: 0.25, unresolvedCropland: 0.12 };
```

Canola/pulses are NOT enabled in this build (fine classification not validated).
Maize has no dedicated 3D model layer unless `stats/crop_model_enable.json` says
`dedicated_3d_model: true` for it.

Height labels: "Height source: Fixed visual preset — Not field-measured".
Boundary labels: "Boundary source: AI-derived field segmentation — Not a cadastral or ownership boundary".
