"""Export ESA WorldCover 2021 and ESA WorldCereal 2021 products on the exact 10m AOI grid.

Outputs (work/):
  worldcover_10m.tif      uint8, band 'Map'
  wc_<product>_10m.tif    uint8, bands classification + confidence (per available product)
  reports/thematic_selection.json
"""

from __future__ import annotations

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
log = logging.getLogger("export_wc_wc")

WORK = Path(__file__).parent / "work"
WORK.mkdir(exist_ok=True)
REPORTS = Path(__file__).parent / "reports"
REPORTS.mkdir(exist_ok=True)

AOI = ee.Geometry.Rectangle(
    [AOI_BBOX_EEPSG["west"], AOI_BBOX_EEPSG["south"], AOI_BBOX_EEPSG["east"], AOI_BBOX_EEPSG["north"]],
    proj="EPSG:7855", evenOdd=False,
)

PRODUCTS = ["temporarycrops", "wintercereals", "springcereals", "maize", "irrigation"]


def dl(img: ee.Image, name: str, bands: list[str], dtype: str, nodata: float) -> Path:
    out = WORK / name
    download_grid(
        img, str(out), crs="EPSG:7855",
        transform=THEMATIC_GRID["transform"],
        width=THEMATIC_GRID["width"], height=THEMATIC_GRID["height"],
        dtype=dtype, bands=bands, nodata=nodata, tile_px=1250, workers=8,
    )
    return out


def main() -> None:
    manifest: dict = {"worldcover": {}, "worldcereal": {}}

    # WorldCover
    wc = ee.Image("ESA/WorldCover/v200/2021").select("Map")
    dl(wc, "worldcover_10m.tif", ["Map"], "uint8", 255)
    manifest["worldcover"] = {"asset": "ESA/WorldCover/v200/2021", "file": "worldcover_10m.tif"}
    log.info("WorldCover exported")

    # WorldCereal products
    for product in PRODUCTS:
        ic = (ee.ImageCollection("ESA/WorldCereal/2021/MODELS/v100")
              .filter(ee.Filter.eq("product", product)).filterBounds(AOI))
        n = ic.size().getInfo()
        if not n:
            log.info("WorldCereal %s: not available over AOI, skipping", product)
            manifest["worldcereal"][product] = {"available": False}
            continue
        img = ic.mosaic()
        out = dl(img, f"wc_{product}_10m.tif", ["classification", "confidence"], "uint8", 255)
        scene_ids = ic.aggregate_array("system:id").getInfo()
        manifest["worldcereal"][product] = {
            "available": True,
            "file": out.name,
            "scenes": scene_ids,
            "bands": ["classification", "confidence"],
        }
        log.info("WorldCereal %s exported (%d scenes)", product, n)

    (REPORTS / "thematic_selection.json").write_text(json.dumps(manifest, indent=2))
    log.info("done")


if __name__ == "__main__":
    main()
