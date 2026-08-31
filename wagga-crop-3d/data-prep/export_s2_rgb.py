"""Select and export 2021 Sentinel-2 RGB (B4,B3,B2) on the exact 10m AOI grid.

Strategy (goal 5.2):
  - window Aug 01 - Nov 30 2021 (preferred sub-window scored first)
  - Cloud Score+ (cs_cdf) preferred mask when available; SCL always applied
  - single clearest scene if clear fraction >= 0.95, else medoid of top-3
    (medoid preserves field texture better than a median)
Output: work/s2_rgb_10m.tif (uint16 DN) + reports/s2_selection.json
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import sys
from pathlib import Path

import ee

ee.Initialize()

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import AOI_BBOX_EEPSG, THEMATIC_GRID  # noqa: E402
from gee_download import download_grid  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("export_s2")

WORK = Path(__file__).parent / "work"
WORK.mkdir(exist_ok=True)
OUT = WORK / "s2_rgb_10m.tif"

AOI = ee.Geometry.Rectangle(
    [AOI_BBOX_EEPSG["west"], AOI_BBOX_EEPSG["south"], AOI_BBOX_EEPSG["east"], AOI_BBOX_EEPSG["north"]],
    proj="EPSG:7855", evenOdd=False,
)

SCL_BAD = [3, 8, 9, 10]  # cloud shadow, cloud medium, cloud high, cirrus


def main() -> None:
    s2 = (ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
          .filterBounds(AOI).filterDate("2021-08-01", "2021-11-30")
          .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", 90)))

    cs_plus = (ee.ImageCollection("GOOGLE/CLOUD_SCORE_PLUS/V1/S2_HARMONIZED")
               .filterBounds(AOI).filterDate("2021-08-01", "2021-11-30"))
    n_cs = cs_plus.size().getInfo()
    use_cs = n_cs > 0
    log.info("CloudScore+ scenes available: %d (using=%s)", n_cs, use_cs)

    def with_clear_frac(im: ee.Image) -> ee.Image:
        img = ee.Image(im)
        if use_cs:
            cs = ee.Image(cs_plus.filter(ee.Filter.eq("system:index", img.get("system:index"))).first())
            clear = cs.select("cs_cdf").gte(0.60)
        else:
            clear = img.select("SCL")  # placeholder replaced below
        good_scl = (img.select("SCL").neq(SCL_BAD[0])
                    .And(img.select("SCL").neq(SCL_BAD[1]))
                    .And(img.select("SCL").neq(SCL_BAD[2]))
                    .And(img.select("SCL").neq(SCL_BAD[3])))
        clear = clear.And(good_scl) if use_cs else good_scl
        cf = clear.reduceRegion(ee.Reducer.mean(), AOI, 60, maxPixels=1e9, tileScale=4).values().get(0)
        return img.set({"clear_frac": cf})

    meta = s2.map(with_clear_frac)
    sids = ee.List(meta.aggregate_array("PRODUCT_ID"))
    cfs = ee.List(meta.aggregate_array("clear_frac"))
    tss = ee.List(meta.aggregate_array("system:time_start"))
    rows = []
    for pair, ts in ee.List(sids.zip(cfs)).zip(tss).getInfo():
        sid, cf = pair
        rows.append({"product_id": sid,
                     "date": dt.datetime.utcfromtimestamp(ts / 1000).strftime("%Y-%m-%d"),
                     "clear_frac": None if cf is None else float(cf)})
    rows.sort(key=lambda r: -(r["clear_frac"] or -1))
    log.info("top scenes: %s", [(r["date"], round(r["clear_frac"], 3)) for r in rows[:5]])

    selected = [r for r in rows if r["clear_frac"] is not None][:3]
    if not selected:
        raise RuntimeError("no usable Sentinel-2 scenes in window")
    top = selected[0]
    chosen_ids = {r["product_id"] for r in selected}

    if top["clear_frac"] >= 0.95:
        mode = "single_scene"
        base = ee.Image(s2.filter(ee.Filter.eq("PRODUCT_ID", top["product_id"])).first())
        chosen = [top]
        if use_cs:
            cs = ee.Image(cs_plus.filter(ee.Filter.eq("system:index", base.get("system:index"))).first())
            mask = cs.select("cs_cdf").gte(0.60)
        else:
            mask = ee.Image(1)
        good_scl = (base.select("SCL").neq(SCL_BAD[0]).And(base.select("SCL").neq(SCL_BAD[1]))
                    .And(base.select("SCL").neq(SCL_BAD[2])).And(base.select("SCL").neq(SCL_BAD[3])))
        comp = base.updateMask(mask.And(good_scl)).select(["B4", "B3", "B2"])
    else:
        mode = "medoid_top3"
        chosen = selected
        ids_sel = ee.List(list(chosen_ids))
        coll = s2.filter(ee.Filter.inList("PRODUCT_ID", ids_sel))
        if use_cs:
            def mask_one(im: ee.Image) -> ee.Image:
                img = ee.Image(im)
                cs = ee.Image(cs_plus.filter(ee.Filter.eq("system:index", img.get("system:index"))).first())
                good_scl = (img.select("SCL").neq(SCL_BAD[0]).And(img.select("SCL").neq(SCL_BAD[1]))
                            .And(img.select("SCL").neq(SCL_BAD[2])).And(img.select("SCL").neq(SCL_BAD[3])))
                return img.updateMask(cs.select("cs_cdf").gte(0.60).And(good_scl))
            coll = coll.map(mask_one)
        else:
            def mask_one(im: ee.Image) -> ee.Image:
                img = ee.Image(im)
                good_scl = (img.select("SCL").neq(SCL_BAD[0]).And(img.select("SCL").neq(SCL_BAD[1]))
                            .And(img.select("SCL").neq(SCL_BAD[2])).And(img.select("SCL").neq(SCL_BAD[3])))
                return img.updateMask(good_scl)
            coll = coll.map(mask_one)
        # medoid: distance to band-median across selected scenes
        banded = coll.select(["B4", "B3", "B2"])
        med = banded.median()
        def dist(im: ee.Image) -> ee.Image:
            d = ee.Image(im).subtract(med).pow(2).reduce(ee.Reducer.sum()).sqrt()
            return ee.Image(im).addBands(d.rename("dist")).set({"dist": d})
        comp = banded.map(dist).qualityMosaic  # type: ignore[assignment]
        # qualityMosaic on band 'dist' picks per-pixel closest-to-median scene
        comp = banded.map(dist).qualityMosaic("dist").select(["B4", "B3", "B2"])

    log.info("mode=%s chosen=%s", mode, [(c["date"], round(c["clear_frac"], 3)) for c in chosen])

    download_grid(
        comp.unmask(0),
        str(OUT),
        crs="EPSG:7855",
        transform=THEMATIC_GRID["transform"],
        width=THEMATIC_GRID["width"],
        height=THEMATIC_GRID["height"],
        dtype="uint16",
        bands=["B4", "B3", "B2"],
        nodata=0,
        tile_px=1250,
        workers=8,
    )
    (Path(__file__).parent / "reports" / "s2_selection.json").write_text(json.dumps({
        "mode": mode,
        "mask": "cloud_score_plus_cs_cdf_0.60_and_SCL" if use_cs else "SCL_only",
        "cloud_score_plus_available": use_cs,
        "chosen_scenes": chosen,
        "all_scenes_scored": rows,
    }, indent=2))
    log.info("done: %s", OUT)


if __name__ == "__main__":
    main()
