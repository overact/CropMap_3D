"""Phase A preflight: measure real data availability for the Wagga AOI on GEE.

Produces data-prep/reports/preflight_gee_raw.json with raw measurements used by
generate_reports.py to assemble public/data/wagga-2021/preflight_report.json.

Never fabricates coverage: every number is measured server-side.
"""

from __future__ import annotations

import json
import logging
import sys
import time
from pathlib import Path

import ee

ee.Initialize()

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import AOI_BBOX_EEPSG, AOI_WGS84, DATA_YEAR  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("preflight")

OUT = Path(__file__).parent / "reports" / "preflight_gee_raw.json"

AOI = ee.Geometry.Rectangle(
    [AOI_BBOX_EEPSG["west"], AOI_BBOX_EEPSG["south"], AOI_BBOX_EEPSG["east"], AOI_BBOX_EEPSG["north"]],
    proj="EPSG:7855", evenOdd=False,
)


def retry(fn, tries=4, wait=3):
    last = None
    for i in range(tries):
        try:
            return fn()
        except Exception as e:  # noqa: BLE001
            last = e
            log.warning("attempt %d failed: %s", i + 1, e)
            time.sleep(wait * (2**i))
    raise RuntimeError(f"all {tries} attempts failed: {last}")


def reduce_hist(img: ee.Image, band: str, scale: float, tile_scale: int = 4) -> dict:
    d = retry(lambda: img.select(band).reduceRegion(
        reducer=ee.Reducer.frequencyHistogram(),
        geometry=AOI,
        scale=scale,
        maxPixels=1e9,
        tileScale=tile_scale,
    ).getInfo())
    raw = d.get(band, {})
    return {str(int(float(k))): int(v) for k, v in raw.items()}


def reduce_stats(img: ee.Image, band: str, scale: float, tile_scale: int = 4) -> dict:
    red = ee.Reducer.mean().combine(ee.Reducer.median(), sharedInputs=True).combine(
        ee.Reducer.percentile([10, 25, 75, 90]), sharedInputs=True
    ).combine(ee.Reducer.minMax(), sharedInputs=True)
    d = retry(lambda: img.select(band).reduceRegion(
        reducer=red, geometry=AOI, scale=scale, maxPixels=1e9, tileScale=tile_scale
    ).getInfo())
    return {k.replace(f"{band}_", ""): v for k, v in d.items() if k.startswith(band)}


def coverage_ratio(img: ee.Image, scale: float, tile_scale: int = 4) -> tuple[float, int]:
    """Fraction of AOI pixels with a valid (unmasked) value, measured in EPSG:7855."""
    el = img.select(0).reproject(crs="EPSG:7855", scale=scale)
    total_img = ee.Image(1).reproject(crs="EPSG:7855", scale=scale)
    d = retry(lambda: total_img.rename("t").addBands(el.mask().rename("m"))
              .reduceRegion(
        reducer=ee.Reducer.sum(),
        geometry=AOI,
        scale=scale,
        maxPixels=1e10,
        tileScale=tile_scale,
    ).getInfo())
    if "t" in d and "m" in d:
        t, m = float(d["t"]), float(d["m"])
    elif isinstance(d.get("sum"), list) and len(d["sum"]) == 2:
        t, m = float(d["sum"][0]), float(d["sum"][1])
    else:
        raise RuntimeError(f"unexpected reduceRegion output: {d}")
    return m / t, int(round(t))


def main() -> None:
    report: dict = {"aoi": {**AOI_BBOX_EEPSG, "wgs84": AOI_WGS84, "crs": "EPSG:7855",
                            "size_m": 25000, "area_km2": 625.0}, "year": DATA_YEAR}

    # ---------------- 5 m DEM ----------------
    log.info("=== AU/GA/AUSTRALIA_5M_DEM ===")
    dem_ic = ee.ImageCollection("AU/GA/AUSTRALIA_5M_DEM").filterBounds(AOI)
    dem_ids = retry(lambda: dem_ic.limit(50).aggregate_array("system:id").getInfo())
    dem_times = retry(lambda: dem_ic.limit(50).aggregate_array("system:time_start").getInfo())
    dem = dem_ic.mosaic()
    cov5, n5 = coverage_ratio(dem, 5, tile_scale=8)
    log.info("DEM tiles=%d coverage@5m=%.4f (n=%d)", len(dem_ids), cov5, n5)
    dem_stats = reduce_stats(dem, "elevation", 10)
    report["dem_5m"] = {
        "asset": "AU/GA/AUSTRALIA_5M_DEM",
        "type": "ImageCollection",
        "tiles_over_aoi": len(dem_ids),
        "tile_ids": dem_ids,
        "tile_time_starts": dem_times,
        "coverage_ratio_at_5m": cov5,
        "pixels_at_5m": n5,
        "stats_at_10m": dem_stats,
        "note": "GA 5m SRS DEM (LiDAR-derived); per-tile acquisition dates not exposed in EE catalog",
    }

    # ---------------- Sentinel-2 ----------------
    log.info("=== Sentinel-2 ===")
    s2 = ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED").filterBounds(AOI)
    report["s2"] = {}
    for label, d0, d1 in [("preferred_2021-08-15_2021-10-31", "2021-08-15", "2021-10-31"),
                          ("expanded_2021-08-01_2021-11-30", "2021-08-01", "2021-11-30")]:
        n = retry(lambda: s2.filterDate(d0, d1).size().getInfo())
        report["s2"][label] = n
        log.info("S2 %s: %d scenes", label, n)

    # per-scene clear fraction using SCL (mask clouds + shadows + cirrus)
    scenes = s2.filterDate("2021-08-01", "2021-11-30").sort("system:time_start")

    def add_meta(im: ee.Image) -> ee.Image:
        good = (im.select("SCL").neq(3).And(im.select("SCL").neq(8))
                .And(im.select("SCL").neq(9)).And(im.select("SCL").neq(10)))
        cf = good.reduceRegion(ee.Reducer.mean(), AOI, 60, maxPixels=1e9, tileScale=4).get("SCL")
        return im.set({"cf": cf})

    meta = scenes.map(add_meta)
    sids = ee.List(meta.aggregate_array("PRODUCT_ID"))
    cfs = ee.List(meta.aggregate_array("cf"))
    tss = ee.List(meta.aggregate_array("system:time_start"))
    info = retry(lambda: sids.zip(cfs).zip(tss).getInfo())
    import datetime as dt
    scene_rows = []
    for pair, ts in info:
        sid, cf = pair
        scene_rows.append({"product_id": sid,
                           "date": dt.datetime.utcfromtimestamp(ts / 1000).strftime("%Y-%m-%d"),
                           "clear_frac_scl60m": None if cf is None else float(cf)})
    scene_rows.sort(key=lambda r: -(r["clear_frac_scl60m"] or -1))
    report["s2"]["scenes"] = scene_rows
    report["s2"]["top5_by_clear_fraction"] = scene_rows[:5]

    cs_plus = ee.ImageCollection("GOOGLE/CLOUD_SCORE_PLUS/V1/S2_HARMONIZED").filterBounds(AOI).filterDate("2021-08-01", "2021-11-30")
    report["s2"]["cloud_score_plus_scenes_in_window"] = retry(lambda: cs_plus.size().getInfo())
    log.info("CloudScore+ scenes in window: %s", report["s2"]["cloud_score_plus_scenes_in_window"])

    # ---------------- WorldCover ----------------
    log.info("=== ESA WorldCover v200 ===")
    wc = ee.Image("ESA/WorldCover/v200/2021")
    hist = reduce_hist(wc, "Map", 10)
    total = sum(hist.values())
    report["worldcover"] = {
        "asset": "ESA/WorldCover/v200/2021",
        "classes_10m_counts": hist,
        "class_areas_km2": {k: round(v * 1e-4, 3) for k, v in hist.items()},
        "total_px": total,
        "coverage_px_expected": 6_250_000,
        "valid_ratio": total / 6_250_000,
    }
    log.info("WorldCover classes: %s", hist)

    # ---------------- WorldCereal ----------------
    log.info("=== ESA WorldCereal 2021 v100 ===")
    report["worldcereal"] = {}
    for product in ["temporarycrops", "wintercereals", "springcereals", "maize", "irrigation"]:
        ic = (ee.ImageCollection("ESA/WorldCereal/2021/MODELS/v100")
              .filter(ee.Filter.eq("product", product)).filterBounds(AOI))
        n = retry(lambda: ic.size().getInfo(), tries=3)
        entry = {"scenes_over_aoi": n}
        if n:
            img = ic.mosaic()
            entry["classification_hist_10m"] = reduce_hist(img, "classification", 10)
            entry["confidence_stats_10m"] = reduce_stats(img, "confidence", 10)
            log.info("WorldCereal %s: %d scenes, hist=%s", product, n, entry["classification_hist_10m"])
        else:
            log.info("WorldCereal %s: not available over AOI", product)
        report["worldcereal"][product] = entry

    # ---------------- Satellite embedding ----------------
    log.info("=== GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL ===")
    emb = (ee.ImageCollection("GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL")
           .filterDate("2021-01-01", "2022-01-01").filterBounds(AOI))
    report["satellite_embedding"] = {"tiles_over_aoi_2021": retry(lambda: emb.size().getInfo())}

    # ---------------- licenses ----------------
    report["licenses"] = {
        "AU/GA/AUSTRALIA_5M_DEM": "Geoscience Australia 5m SRS DEM - CC-BY 4.0 (attrib: (c) Commonwealth of Australia (Geoscience Australia))",
        "COPERNICUS/S2_SR_HARMONIZED": "Copernicus Sentinel data 2021 - free/open (ESA); processed via GEE",
        "ESA/WorldCover/v200": "(c) ESA WorldCover project 2021 / (c) ESA 2022 - CC-BY 4.0",
        "ESA/WorldCereal/2021/MODELS/v100": "(c) ESA WorldCereal project - CC-BY 4.0",
        "GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL": "Google Satellite Embedding dataset - terms per Earth Engine catalog (CC-BY 4.0 for outputs where stated)",
    }

    OUT.write_text(json.dumps(report, indent=2))
    log.info("wrote %s", OUT)


if __name__ == "__main__":
    main()
