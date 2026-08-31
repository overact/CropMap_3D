# Crop 3D asset and rendering strategy

## Production decision

The map-linked Wagga crop layer uses original procedural low-poly geometry in
`src/crops/CropGeometryFactory.ts`, repeated by
`src/crops/CropInstanceManager.ts` with `THREE.InstancedMesh`.

This is deliberate:

- the scientific map classes are **generic winter cereal**, **generic other
  temporary crop**, and **grassland**, not species-level wheat/barley/canola
  labels;
- each runtime crop LOD is a single geometry and material per class, avoiding
  multi-mesh glTF draw-call multiplication;
- there are no runtime texture allocations, transparent leaf cards, per-plant
  shadows, or third-party downloads;
- the production geometry is original project code, so no external crop-model
  attribution is required.

One offline placement is a deterministic visual sampling point, not a measured
plant. Near the camera, one point expands into several four-triangle folded
blades to form an overlapping 3D stand. At longer map distances, placements are
decimated into sparse raised 3D markers with a distance-dependent footprint.
The marker layer is true world-space geometry; it is not a pixel overlay and
does not cover the terrain as a flat mask.

## Runtime LOD and cost controls

- Near stand radius: 320 m in STANDARD, 230 m in LOW_POWER, measured using full
  3D camera-to-ground-point distance so a vertical dolly correctly changes LOD.
- Near geometry: four triangles per folded blade.
- Near density: up to five blades per source point in STANDARD, two in
  LOW_POWER; the 42,000 / 12,000 limits are global budgets across all loaded
  crop tiles, not per-tile allowances.
- Crop tiles load around the current MapControls view target, not the camera's
  ground projection. The target-to-tile load/drop radii are 1.9 / 2.15 km, so
  an oblique camera can keep the field it is looking at resident. Markers are
  small folded-leaf clusters, not mound primitives or flat cards.
- Long-range points are deterministically decimated by density/profile.
- Geometry/materials are shared; crop tiles use bounded concurrent loading,
  cancellation/generation guards, computed InstancedMesh bounds and normal
  frustum culling.
- Individual crop shadows and transparent alpha overdraw are disabled.

These thresholds keep the crop layer visible when the camera pulls back from a
field view without extending dense plant geometry across the entire 625 km²
AOI.

## External free-asset reference

The user-supplied `ThreeJS_Free_Crop_3D_Asset_Reference_for_Agent.docx` lists
useful free sources. No third-party model was imported in this implementation.
The following assets remain candidates for a future explicit model catalogue or
very limited hero close-up:

| Candidate | License | Approx. complexity | Recommended role |
|---|---|---:|---|
| [Low-poly Wheat](https://sketchfab.com/3d-models/wheat-8d2edddda3104aab8108dffa1bbab6b2) | CC-BY | ~348 triangles | limited near view after author/license re-check |
| [Low-poly Sunflower](https://sketchfab.com/3d-models/low-poly-sunflower-fea452fa30ca482da1c42cd50b106010) | CC-BY | ~276 triangles | optional species-level catalogue only |
| [Kenney Corn via Poly Pizza](https://poly.pizza/m/NaEnzEW0JQ) | CC0 | verify after download | maize catalogue candidate; AOI maize remains scientifically gated out |
| [Quaternius Crops](https://poly.pizza/m/Ro6K0Yg7mx) | CC0 | verify selected mature model | select one mature form only; no growth stages |
| [Realistic Wheat](https://sketchfab.com/3d-models/realistic-wheat-50270968690441d3ad9d2a8924c7338b) | CC-BY | ~1.3k triangles | sparse hero close-up only |

Heavy field clusters and scientific plant scans should not be mass-instanced.
Examples to avoid for production-wide repetition include the ~4.4k-triangle
Field of Wheat, ~8.4k-triangle Field of Corn, ~5.4k-triangle Barley, and the
high-poly Brassica napus scientific scan.

Any future imported model must be hosted locally and recorded with:

- crop class and display name;
- source URL and creator;
- exact license/version;
- download date;
- source/runtime format;
- triangle, mesh and material counts;
- scale factor and scientific-use note.

CC-BY assets must also be added to `THIRD_PARTY_NOTICES.md` and the visible
attribution panel before release.
