# CropMap 3D — Wagga Wagga Crop Classification Demo

**Live demo: https://overact.github.io/CropMap_3D/**

Interactive Three.js visualization of a 25 × 25 km agricultural AOI north-east of
Wagga Wagga, Australia (2021): 5 m bare-earth terrain, Sentinel-2 RGB imagery,
ESA WorldCover + WorldCereal classification masks, and a 3D "field of clumps"
crop layer (winter cereals, other temporary crops, pasture, tree cover) that
follows the terrain at every viewing distance — from a 14 km regional overview
down to raised field-level and crop close-up views, with view-dependent lazy
crop loading.

Highlights: class registry with per-class layer toggles, hover info cards
(class, area, confidence) with field-boundary highlighting, neon-tinted
classification masks, adaptive render profiles (STANDARD / LOW_POWER / 2D
fallback), deterministic offline data pipeline (`data-prep/`).

Data: GA/NSW 5 m DEM, Copernicus Sentinel-2 (2021-08-10), ESA WorldCover v200,
ESA WorldCereal 2021, FTW AI-derived field boundaries. All heights are fixed
visual presets — not field-measured. Classification classes are as mapped;
no species-level relabelling.
