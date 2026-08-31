"""Export the 5m bare-earth DTM (AU/GA/AUSTRALIA_5M_DEM) on the exact AOI grid.

Output: work/dtm_5m.tif  (5000x5000 float32, EPSG:7855, nodata=-9999)
"""

from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

import ee

ee.Initialize()

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import AOI_BBOX_EEPSG, TERRAIN_GRID  # noqa: E402
from gee_download import download_grid  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("export_dtm")

WORK = Path(__file__).parent / "work"
WORK.mkdir(exist_ok=True)
OUT = WORK / "dtm_5m.tif"

AOI = ee.Geometry.Rectangle(
    [AOI_BBOX_EEPSG["west"], AOI_BBOX_EEPSG["south"], AOI_BBOX_EEPSG["east"], AOI_BBOX_EEPSG["north"]],
    proj="EPSG:7855", evenOdd=False,
)


def main() -> None:
    ic = ee.ImageCollection("AU/GA/AUSTRALIA_5M_DEM").filterBounds(AOI)
    ids = ic.aggregate_array("system:id").getInfo()
    log.info("DEM tiles over AOI: %d", len(ids))
    img = ic.mosaic().select("elevation").rename("elevation").unmask(-9999)
    # NOTE: unmask after mosaic so tiles missing pixels stay nodata; grid alignment exact.

    download_grid(
        img,
        str(OUT),
        crs="EPSG:7855",
        transform=TERRAIN_GRID["transform"],
        width=TERRAIN_GRID["width"],
        height=TERRAIN_GRID["height"],
        dtype="float32",
        bands=["elevation"],
        nodata=-9999.0,
        tile_px=1000,
        workers=8,
    )
    (WORK / "dtm_source.json").write_text(json.dumps({
        "asset": "AU/GA/AUSTRALIA_5M_DEM",
        "tiles": ids,
        "grid": TERRAIN_GRID,
        "note": "GA 5m SRS DEM, LiDAR-derived; per-tile acquisition dates not exposed in EE catalog",
    }, indent=2))
    log.info("done: %s", OUT)


if __name__ == "__main__":
    main()
