"""Create provisional dtm_final.tif while the official 1m/5m LiDAR source is being acquired.

Hybrid (clearly marked as development fallback in provenance):
  - genuine 5m GEE DTM pixels where valid (43%, southern AOI)
  - gaps filled from Copernicus DEM GLO-30 (30m) resampled bilinearly to the 5m grid

If the official-source track succeeds, dtm_final.tif is regenerated from that data
and this fallback is discarded (dtm_provenance.json records which was used).
"""

from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

import ee
import numpy as np
import rasterio

ee.Initialize()

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import TERRAIN_GRID  # noqa: E402
from gee_download import download_grid  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("dtm_fallback")

WORK = Path(__file__).parent / "work"

AOI = ee.Geometry.Rectangle(
    [529000.0, 6109000.0, 554000.0, 6134000.0], proj="EPSG:7855", evenOdd=False
)


def main() -> None:
    out = WORK / "dtm_final.tif"
    with rasterio.open(WORK / "dtm_5m.tif") as ds:
        dtm5 = ds.read(1)
        transform = ds.transform
        crs = ds.crs
    gaps = dtm5 == -9999
    log.info("5m valid %.1f%%, filling %d px from GLO-30", 100 * (1 - gaps.mean()), gaps.sum())

    # GLO-30 over AOI, bilinear resampling for the continuous surface
    glo = (ee.ImageCollection("COPERNICUS/DEM/GLO30")
           .filterBounds(AOI).select("DEM").mosaic().setDefaultProjection("EPSG:4326", None, 30))
    glo_bilinear = glo.resample("bilinear").rename("DEM")
    f30 = WORK / "glo30_at_5m_grid.tif"
    if not f30.exists():
        download_grid(
            glo_bilinear, str(f30), crs="EPSG:7855",
            transform=TERRAIN_GRID["transform"],
            width=TERRAIN_GRID["width"], height=TERRAIN_GRID["height"],
            dtype="float32", bands=["DEM"], nodata=-9999.0, tile_px=1000, workers=8,
        )
    with rasterio.open(f30) as ds:
        glo5 = ds.read(1)

    merged = dtm5.copy()
    fill = gaps & (glo5 != -9999)
    merged[fill] = glo5[fill]
    still = merged == -9999
    if still.any():
        mean_val = float(glo5[glo5 != -9999].mean()) if (glo5 != -9999).any() else 200.0
        merged[still] = mean_val
        log.warning("residual gaps filled with mean %s: %d px", mean_val, still.sum())

    profile = dict(driver="GTiff", width=5000, height=5000, count=1, dtype="float32",
                   crs=crs, transform=transform, nodata=-9999, tiled=True, compress="deflate")
    with rasterio.open(out, "w", **profile) as dst:
        dst.write(merged, 1)

    prov = {
        "source": "hybrid_dev_fallback: GA 5m SRS DEM (43% valid) + Copernicus GLO-30 gap fill (30m upsampled, DEV FALLBACK)",
        "genuine_5m_ratio": round(float(1 - gaps.mean()), 4),
        "glo30_filled_ratio": round(float(fill.mean()), 4),
        "residual_mean_filled_ratio": round(float(still.mean()), 6),
        "status": "PROVISIONAL - replace when official LiDAR source arrives",
        "acquisition": "GA 5m: LiDAR-derived (per-tile, ~2011-2015); GLO-30: Copernicus DEM 2021 release",
        "attribution": [
            "(c) Commonwealth of Australia (Geoscience Australia) - Australian 5m SRS DEM (CC-BY 4.0)",
            "Contains modified Copernicus data (2021) - Copernicus DEM GLO-30",
        ],
    }
    (WORK / "dtm_provenance.json").write_text(json.dumps(prov, indent=2))
    log.info("wrote %s + provenance", out)


if __name__ == "__main__":
    main()
