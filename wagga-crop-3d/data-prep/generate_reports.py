"""Assemble final browser-facing reports (goal section 6).

Reads reports/*.json + work rasters, writes into public/data/wagga-2021/:
  preflight_report.json
  stats/class_area.json
  stats/confidence_stats.json
  stats/coverage_stats.json
  stats/source_manifest.json
  metadata.json
  attribution.json
"""

from __future__ import annotations

import json
import logging
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import rasterio

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import AOI_BBOX_EEPSG, AOI_WGS84, CONFIDENCE_THRESHOLD  # noqa: E402

ROOT = Path(__file__).parent.parent
PUB = ROOT / "public" / "data" / "wagga-2021"
WORK = Path(__file__).parent / "work"
REPORTS = Path(__file__).parent / "reports"

log = logging.getLogger("reports")


def load(p: Path) -> dict:
    return json.loads(p.read_text())


def main() -> None:
    PUB.mkdir(parents=True, exist_ok=True)
    (PUB / "stats").mkdir(exist_ok=True)

    raw = load(REPORTS / "preflight_gee_raw.json")
    mapping = load(REPORTS / "class_mapping.json") if (REPORTS / "class_mapping.json").exists() else {}
    areas = load(REPORTS / "class_area_exact.json") if (REPORTS / "class_area_exact.json").exists() else {}
    s2sel = load(REPORTS / "s2_selection.json") if (REPORTS / "s2_selection.json").exists() else {}
    thematic = load(REPORTS / "thematic_selection.json") if (REPORTS / "thematic_selection.json").exists() else {}
    dtmprov = load(WORK / "dtm_provenance.json") if (WORK / "dtm_provenance.json").exists() else {}

    # ---- coverage stats ----
    dem_cov = raw["dem_5m"]["coverage_ratio_at_5m"]
    if dem_cov >= 0.98:
        dtm_decision = "use_5m_gee_dtm_directly"
    elif dem_cov >= 0.95:
        dtm_decision = "fill_gaps_with_official_lidar_5m"
    else:
        dtm_decision = "rebuild_from_official_lidar_or_marked_dev_fallback"
    with rasterio.open(WORK / "dtm_final.tif") as ds:
        dem = ds.read(1)
    valid = dem != -9999
    v = dem[valid]
    pct = np.percentile(v, [1, 5, 25, 50, 75, 95, 99])
    coverage_stats = {
        "aoi": {**AOI_BBOX_EEPSG, "wgs84": AOI_WGS84, "crs": "EPSG:7855", "size_m": 25000, "area_km2": 625.0},
        "dtm_5m_gee_coverage_ratio": round(dem_cov, 4),
        "dtm_decision_rule": dtm_decision,
        "dtm_final_source": dtmprov.get("source", "unknown"),
        "dtm_final_valid_ratio": round(float(valid.mean()), 4),
        "dtm_nodata_count": int((~valid).sum()),
        "dtm_min": round(float(v.min()), 2), "dtm_max": round(float(v.max()), 2),
        "dtm_percentiles_1_5_25_50_75_95_99": [round(float(x), 2) for x in pct],
        "s2_selected": s2sel.get("chosen_scenes", []),
        "s2_mode": s2sel.get("mode"),
        "s2_mask": s2sel.get("mask"),
        "s2_clear_coverage_of_selected": s2sel.get("chosen_scenes", [{}])[0].get("clear_frac") if s2sel.get("chosen_scenes") else None,
        "worldcereal_available_products": [k for k, val in raw["worldcereal"].items() if val.get("scenes_over_aoi", 0)],
        "satellite_embedding_2021_tiles": raw["satellite_embedding"]["tiles_over_aoi_2021"],
    }
    (PUB / "stats" / "coverage_stats.json").write_text(json.dumps(coverage_stats, indent=2))

    # ---- class areas ----
    class_names = {
        0: "NoData", 1: "Water", 2: "Built-up", 3: "Tree cover", 4: "Shrubland",
        5: "Grassland / pasture proxy", 6: "Bare or sparse", 7: "Wetland / other natural cover",
        10: "Cropland unresolved", 20: "Winter cereals", 21: "Maize", 22: "Other temporary crops",
        23: "Low-confidence crop", 24: "Spring cereals",
    }
    display_areas = areas.get("display_class_area_km2", {})
    class_area = {
        "unit": "km2",
        "pixel_area_m2": 100,
        "grid": "10 m EPSG:7855",
        "raw_class_counts_px": mapping.get("raw_class_counts", {}),
        "display_class_counts_px": mapping.get("display_class_counts", {}),
        "display_class_area_km2": {class_names.get(int(k), f"class_{k}"): val for k, val in display_areas.items()},
        "display_cleaning": mapping.get("display_cleaning", {}),
    }
    (PUB / "stats" / "class_area.json").write_text(json.dumps(class_area, indent=2))

    # ---- confidence stats (from GEE measurement) ----
    conf_stats = {}
    for product in ["temporarycrops", "wintercereals", "springcereals", "maize"]:
        e = raw["worldcereal"].get(product, {})
        if e.get("confidence_stats_10m"):
            conf_stats[product] = e["confidence_stats_10m"]
    conf_out = {
        "threshold": CONFIDENCE_THRESHOLD,
        "note": "measured on GEE at 10m over the AOI (WGS84-default-projection units); exact local stats in class_area.json",
        "products": conf_stats,
    }
    (PUB / "stats" / "confidence_stats.json").write_text(json.dumps(conf_out, indent=2))

    # ---- crop-model enable decision (goal section 6 rules) ----
    def conf_area(product: str) -> float:
        """Confident area km2 computed locally from exported rasters."""
        f = WORK / f"wc_{product}_10m.tif"
        if not f.exists():
            return 0.0
        with rasterio.open(f) as ds:
            cls = ds.read(1)
            c = ds.read(2)
        crop_vals = {100} if 100 in np.unique(cls[cls != 255]) else {1}
        px = int(((np.isin(cls, list(crop_vals))) & (c >= CONFIDENCE_THRESHOLD) & (cls != 255)).sum())
        return round(px * 100 / 1e6, 3)

    enable = {}
    for product, class_id in [("wintercereals", 20), ("springcereals", 24), ("maize", 21)]:
        area = conf_area(product)
        med = conf_stats.get(product, {}).get("median", 0)
        available = raw["worldcereal"].get(product, {}).get("scenes_over_aoi", 0) > 0
        enable[class_names[class_id]] = {
            "available_over_aoi": available,
            "confident_area_km2": area,
            "median_confidence": med,
            "dedicated_3d_model": bool(available and area >= 0.5 and med >= 60),
            "in_legend": bool(area > 0),
        }
    (PUB / "stats" / "crop_model_enable.json").write_text(json.dumps(enable, indent=2))

    # ---- source manifest ----
    manifest = {
        "generated": datetime.now(timezone.utc).isoformat(),
        "dem": {**raw["dem_5m"], "final": dtmprov},
        "s2": {**raw["s2"], "selection": s2sel},
        "worldcover": {**raw["worldcover"], "export": thematic.get("worldcover", {})},
        "worldcereal": {**raw["worldcereal"], "export": thematic.get("worldcereal", {})},
        "satellite_embedding": raw["satellite_embedding"],
        "licenses": raw["licenses"],
    }
    (PUB / "stats" / "source_manifest.json").write_text(json.dumps(manifest, indent=2))

    # ---- preflight report (top-level summary) ----
    crop_labels_found = None
    lab = ROOT / "docs" / "fine-label-search.md"
    if lab.exists():
        crop_labels_found = "see docs/fine-label-search.md"
    preflight = {
        "aoi": coverage_stats["aoi"],
        "year": 2021,
        "generated": manifest["generated"],
        "dtm": {
            "gee_5m_coverage_ratio": round(dem_cov, 4),
            "decision": dtm_decision,
            "final": coverage_stats["dtm_final_source"],
            "final_valid_ratio": coverage_stats["dtm_final_valid_ratio"],
            "percentiles": coverage_stats["dtm_percentiles_1_5_25_50_75_95_99"],
            "acquisition_note": dtmprov.get("acquisition", "not documented"),
        },
        "sentinel2": {
            "scenes_scored": len(raw["s2"].get("scenes", [])),
            "selected": coverage_stats["s2_selected"],
            "mode": coverage_stats["s2_mode"],
            "mask": coverage_stats["s2_mask"],
            "cloud_score_plus_available": raw["s2"]["cloud_score_plus_scenes_in_window"] > 0,
        },
        "worldcover_class_areas_km2_gee_units": raw["worldcover"]["class_areas_km2"],
        "worldcereal": {
            k: {"scenes": v.get("scenes_over_aoi", 0),
                "crop_px_gee_units": v.get("classification_hist_10m", {}).get("100", 0)}
            for k, v in raw["worldcereal"].items()
        },
        "crop_model_enable": enable,
        "field_boundaries": {"ftw": "attempted in Phase D with time-boxed fallback to classification patches"},
        "australian_crop_labels": crop_labels_found,
        "licenses": raw["licenses"],
        "unavailable_or_substituted": [
            {
                "item": "DTM northern AOI",
                "issue": "GA 5m SRS DEM covers only 42.93% of the AOI (northern 10 km absent)",
                "substitute": "Copernicus GLO-30 (30 m) upsampled to the 5 m grid - marked DEVELOPMENT FALLBACK",
            },
            {
                "item": "WorldCereal springcereals",
                "issue": "no product over this AOI in 2021",
                "substitute": "class id 24 reserved but empty",
            },
            {
                "item": "fine crop classes (wheat/barley/canola/pulses)",
                "issue": "no open Australian field labels within 30 km (docs/fine-label-search.md)",
                "substitute": "not enabled; coarse classes only",
            },
            {
                "item": "FTW field boundaries",
                "issue": "time-boxed attempt; see docs/ftw-attempt.md",
                "substitute": "classification patches (connected components), explicitly labelled",
            },
        ],
    }
    (PUB / "preflight_report.json").write_text(json.dumps(preflight, indent=2))

    # ---- metadata + attribution ----
    metadata = {
        "project": "wagga-crop-3d",
        "thematic_year": 2021,
        "aoi": coverage_stats["aoi"],
        "terrain": {
            "source": coverage_stats["dtm_final_source"],
            "nominal_resolution_m": 5,
            "encoding": "uint16 quantised, elevation = encoded*elevationScale + elevationOffset",
            "acquisition": dtmprov.get("acquisition", "per-tile LiDAR acquisition, see source_manifest.json"),
        },
        "rgb": {
            "source": "Copernicus Sentinel-2 (S2_SR_HARMONIZED)",
            "scene": s2sel.get("chosen_scenes", []),
            "mask": s2sel.get("mask"),
        },
        "classification": {
            "source": ["ESA WorldCover v200 2021", "ESA WorldCereal 2021 MODELS v100"],
            "confidence_threshold": CONFIDENCE_THRESHOLD,
            "raw_and_display_preserved": True,
        },
        "labels_visible": {
            "height_source": "Fixed visual preset - Not field-measured",
            "boundary_source": "AI-derived field segmentation - Not a cadastral or ownership boundary",
        },
    }
    (PUB / "metadata.json").write_text(json.dumps(metadata, indent=2))

    attribution = {
        "terrain": ["(c) Commonwealth of Australia (Geoscience Australia) - Australian 5m SRS DEM (CC-BY 4.0)"]
                   + dtmprov.get("attribution", []),
        "sentinel2": ["Copernicus Sentinel data 2021 processed by ESA (via Google Earth Engine)"],
        "landcover": ["(c) ESA WorldCover project / ESA 2021 v200 (CC-BY 4.0)"],
        "cropland": ["(c) ESA WorldCereal project 2021 (CC-BY 4.0)"],
        "embedding": ["Google Satellite Embedding V1 ANNUAL (Earth Engine catalog terms)"],
        "note": "See docs/data-lineage.md for full provenance.",
    }
    (PUB / "attribution.json").write_text(json.dumps(attribution, indent=2))

    log.info("wrote preflight_report.json + stats + metadata + attribution")


if __name__ == "__main__":
    main()
