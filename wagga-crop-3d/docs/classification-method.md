# Classification method (coarse 2021 map)

Implemented in `data-prep/build_classification.py`. Raw map is preserved
unchanged; only the display map is cleaned.

## Inputs (all on the exact 10 m AOI grid, EPSG:7855)

- `worldcover_10m.tif` — ESA WorldCover v200 2021, band `Map`
- `wc_temporarycrops_10m.tif` — WorldCereal 2021 `classification` (0/100) + `confidence` (1–99)
- `wc_wintercereals_10m.tif`, `wc_maize_10m.tif` — same band layout
- springcereals: no product over the AOI in 2021

## Class ids

```text
0 NoData      1 Water       2 Built-up    3 Tree cover  4 Shrubland
5 Grassland / pasture proxy 6 Bare/sparse 7 Wetland/other
10 Cropland unresolved      20 Winter cereals   21 Maize
22 Other temporary crops    23 Low-confidence crop
24 Spring cereals (reserved — product absent over this AOI)
30+ fine classes (reserved — not enabled in this build)
```

## Construction

1. Background classes initialised from WorldCover via the legend map
   (10→3, 20→4, 30→5, 40→10, 50→2, 60→6, 80→1, 90/95/100→7); unrecognised
   values → NoData and logged.
2. WorldCover cropland (40) → **10 Cropland unresolved**.
3. WorldCereal `temporarycrops`: classification==100 defines the raw
   temporary-crop mask.
   - confidence ≥ 60 → 22 **Other temporary crops** (default), refined below
   - confidence < 60 → 23 **Low-confidence crop**
4. Confident winter cereals (class==100 ∧ confidence ≥ 60) → **20 Winter
   cereals**; same rule for maize → **21 Maize**. Applied on top of 22.
5. Spring cereals would follow the same rule (→ 24) if a product existed.
6. `Other temporary crops = confident temporarycrops ∧ ¬confident winter
   cereals ∧ ¬confident spring cereals ∧ ¬confident maize` (by construction above).
7. Per-product masks and `crop_confidence_2021` (max of product confidences
   where valid) are exported alongside.

## Display cleaning (never touches raw)

- 3×3 majority (mode) filter applied **only within crop-class zones** (20–24
  or their majority neighbours), so non-crop background is untouched.
- Isolated crop components < 0.5 ha (50 px @ 10 m) reverted to
  **10 Cropland unresolved**.
- Effect in this build: 85,448 px (≈ 854 ha) reverted, mostly noisy
  low-confidence fragments.

## Measured outcome (exact, EPSG:7855 grid)

| class | confident/display area km² |
|---|---|
| Winter cereals | 91.5 |
| Other temporary crops | 85.1 |
| Cropland unresolved | 50.5 |
| Low-confidence crop | 14.7 |
| Maize | 0.28 |
| (non-crop background) | grass 298.9, tree 50.0, built-up 29.2, water 3.6, bare 1.25 |

## Crop-model enable decision (goal §6 rules)

`confident area ≥ 0.5 km² ∧ median confidence ≥ 60`:

- **Winter cereals: 92.2 km², median 82 → dedicated 3D model ENABLED**
- **Maize: 0.30 km² (< 0.5) → NO dedicated model** (legend + raw data only)
- **Spring cereals: product absent → not enabled**

## Why wheat/barley/canola/pulses are NOT claimed

WorldCereal winter cereals is a *class group*, not a species map. Splitting it
into wheat/barley requires field-level Australian labels, which do not exist
for this AOI in open data (see `docs/fine-label-search.md` — 0 labelled fields
within 30 km of the AOI in WorldCereal RDM / EWOC-VAL; government sources are
coarse or licence-restricted). The same applies to canola/pulses inside "other
temporary crops". The viewer therefore labels these groups exactly as the
source products define them.
