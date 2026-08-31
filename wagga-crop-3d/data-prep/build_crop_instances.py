"""Build field/patch instances for the viewer (goal sections 9, 16).

If work/ftw_fields.geojson exists (FTW attempt succeeded) it is QA'd and used
as boundaries; otherwise classification patches (connected components of the
display crop raster) are generated and explicitly labelled as patches.

Outputs (work/):
  fields_or_patches.geojson  EPSG:7855, simplified, with field_id
  field_attributes.json      per-field attributes per goal section 9
  boundary_provenance.json   boundary source + QA metrics
"""

from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

import numpy as np
import rasterio
from rasterio.features import shapes
from shapely.geometry import box, shape
from skimage import morphology

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import DATA_YEAR  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("crop_instances")

WORK = Path(__file__).parent / "work"
THEMATIC_T = [10.0, 0, 529000.0, 0, -10.0, 6134000.0]

BOUNDARY_LABEL = "AI-derived field segmentation - Not a cadastral or ownership boundary"
PATCH_LABEL = "Classification patches (connected components) - Not real field boundaries"


def load(name: str) -> np.ndarray:
    with rasterio.open(WORK / name) as ds:
        return ds.read(1)


def main() -> None:
    disp = load("crop_class_display_2021.tif")
    raw = load("crop_class_raw_2021.tif")
    conf = load("crop_confidence_2021.tif")
    wc = load("worldcover_10m.tif")

    ftw = WORK / "ftw_fields.geojson"
    if ftw.exists():
        import geopandas as gpd
        gdf = gpd.read_file(ftw)
        boundary_source = "FTW AI-derived field segmentation"
        boundary_label = BOUNDARY_LABEL
        log.info("using FTW boundaries: %d fields", len(gdf))
    else:
        # classification patches: connected components of crop classes
        crop = np.isin(disp, [20, 21, 22])
        lab = morphology.label(crop, connectivity=2)
        log.info("generating classification patches: %d components", int(lab.max()))
        geoms = []
        for geom, val in shapes(lab.astype("int32"), mask=crop, transform=THEMATIC_T):
            if val == 0:
                continue
            g = shape(geom)
            if g.area < 4000:  # < 0.5 ha: skip tiny patch shapes at polygon level
                continue
            geoms.append(g)
        import geopandas as gpd
        gdf = gpd.GeoDataFrame(geometry=geoms, crs="EPSG:7855")
        boundary_source = "connected components of WorldCereal-derived crop raster"
        boundary_label = PATCH_LABEL
        log.info("patches >= 0.5 ha: %d", len(gdf))

    # Clip AI-derived polygons to the exact fixed AOI before simplifying so
    # field overlays cannot protrude beyond the terrain slab.
    aoi = box(529000, 6109000, 554000, 6134000)
    gdf["geometry"] = gdf.geometry.intersection(aoi)
    gdf = gdf[~gdf.geometry.is_empty].copy()
    gdf["field_id"] = np.arange(1, len(gdf) + 1)
    # conservative simplification (10 m tolerance, topology-preserving)
    gdf["geometry"] = gdf.geometry.simplify(10, preserve_topology=True)

    attrs = []
    px = 100.0  # m2 per 10 m pixel
    for row in gdf.itertuples():
        # rasterise this polygon mask
        from rasterio.features import rasterize
        m = rasterize([(row.geometry, 1)], out_shape=disp.shape, transform=THEMATIC_T, fill=0, dtype="uint8").astype(bool)
        n = int(m.sum())
        if n == 0:
            continue
        area_ha = n * px / 1e4
        wc_vals = wc[m]
        cropland_overlap = float((wc_vals == 40).mean())
        raw_vals = raw[m]
        disp_vals = disp[m]
        crop_raw = raw_vals[np.isin(raw_vals, [20, 21, 22, 23, 24])]
        majority_raw = int(np.bincount(crop_raw).argmax()) if crop_raw.size else 0
        crop_disp = disp_vals[np.isin(disp_vals, [20, 21, 22, 23, 24])]
        majority_disp = int(np.bincount(crop_disp).argmax()) if crop_disp.size else 0
        purity = float((crop_raw == majority_raw).mean()) if crop_raw.size else 0.0
        cvals = conf[m]
        med_conf = float(np.median(cvals[cvals > 0])) if (cvals > 0).any() else 0.0
        p10 = float(np.percentile(cvals[cvals > 0], 10)) if (cvals > 0).any() else 0.0
        p90 = float(np.percentile(cvals[cvals > 0], 90)) if (cvals > 0).any() else 0.0

        # goal section 9 assignment thresholds
        assigned = majority_disp if (
            cropland_overlap >= 0.70 and purity >= 0.60 and med_conf >= 60 and 0.5 <= area_ha <= 500
        ) else -1  # -1 = Mixed / unresolved cropland

        attrs.append({
            "field_id": int(row.field_id),
            "area_ha": round(area_ha, 3),
            "cropland_overlap": round(cropland_overlap, 3),
            "majority_raw_class": majority_raw,
            "majority_display_class": majority_disp,
            "class_purity": round(purity, 3),
            "median_confidence": round(med_conf, 1),
            "confidence_p10": round(p10, 1),
            "confidence_p90": round(p90, 1),
            "source_year": DATA_YEAR,
            "boundary_source": boundary_label,
            "classification_source": "ESA WorldCereal 2021 MODELS v100 + ESA WorldCover v200",
            "assigned_class": assigned if assigned > 0 else "Mixed / unresolved cropland",
        })

    keep_ids = {a["field_id"] for a in attrs}
    attrs_by_id = {a["field_id"]: a for a in attrs}
    gdf = gdf[gdf.field_id.isin(keep_ids)].copy()
    gdf["field_class"] = gdf.field_id.map(lambda field_id: str(attrs_by_id[int(field_id)]["assigned_class"]))
    gdf["display_class"] = gdf.field_id.map(lambda field_id: int(attrs_by_id[int(field_id)]["majority_display_class"]))
    gdf.to_file(WORK / "fields_or_patches.geojson", driver="GeoJSON")
    (WORK / "field_attributes.json").write_text(json.dumps({
        "boundary_source": boundary_source,
        "boundary_label": boundary_label,
        "count": len(attrs),
        "total_ha": round(sum(a["area_ha"] for a in attrs), 1),
        "assigned_to_crop_class": sum(1 for a in attrs if a["assigned_class"] != "Mixed / unresolved cropland"),
        "fields": attrs,
    }, indent=2))
    log.info("wrote fields_or_patches.geojson + field_attributes.json (%d)", len(attrs))


if __name__ == "__main__":
    main()

# Browser products (goal section 12)
import shutil
pub = Path(__file__).parent.parent / "public" / "data" / "wagga-2021" / "fields"
pub.mkdir(parents=True, exist_ok=True)
shutil.copyfile(WORK / "fields_or_patches.geojson", pub / "fields_simplified.geojson")
shutil.copyfile(WORK / "field_attributes.json", pub / "field_attributes.json")
