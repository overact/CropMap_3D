"""Exact-grid download utilities for Earth Engine rasters.

Downloads an ee.Image on a pixel-exact grid (crs_transform + shape) by
requesting tiles via getDownloadURL and stitching them with rasterio.
This guarantees exact alignment to the AOI grid (goal doc section 7).
"""

from __future__ import annotations

import io
import logging
import math
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import ee
import numpy as np
import rasterio
from rasterio.transform import Affine

logger = logging.getLogger(__name__)

MAX_TILE_BYTES = 30 * 1024 * 1024  # stay under EE's ~32MB getDownloadURL limit


def _fetch_tile(params_img: ee.Image, params: dict, retries: int = 4) -> bytes:
    url = params_img.getDownloadURL(params)
    import requests

    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            r = requests.get(url, timeout=300)
            if r.status_code == 200:
                return r.content
            last_err = RuntimeError(f"HTTP {r.status_code}: {r.text[:200]}")
        except Exception as e:  # noqa: BLE001
            last_err = e
        time.sleep(2**attempt * 1.5)
    raise RuntimeError(f"tile download failed after {retries} attempts: {last_err}")


def download_grid(
    image: ee.Image,
    out_path: str,
    crs: str,
    transform: list[float],
    width: int,
    height: int,
    dtype: str = "float32",
    bands: list[str] | None = None,
    nodata: float | None = None,
    tile_px: int = 1000,
    workers: int = 8,
    compress: str = "deflate",
) -> str:
    """Download image on the exact grid [a,b,c,d,e,f]/width/height to out_path.

    transform is rasterio-style GDAL order: [xres, 0, x0, 0, -yres, y0].
    Returns out_path.
    """
    a, b, c, d, e, f = transform
    bytes_per_px = np.dtype(dtype).itemsize * (len(bands) if bands else 1)
    tile_px = min(tile_px, max(1, int(math.sqrt(MAX_TILE_BYTES / bytes_per_px))))

    tiles = []
    for row0 in range(0, height, tile_px):
        for col0 in range(0, width, tile_px):
            tile_w = min(tile_px, width - col0)
            tile_h = min(tile_px, height - row0)
            tiles.append((col0, row0, tile_w, tile_h))
    logger.info("downloading %d tiles of %dx%d px (%s)", len(tiles), tile_px, tile_px, dtype)

    arr = np.zeros((height, width, len(bands) if bands else 1), dtype=dtype)
    filled = np.zeros((height, width), dtype=bool)

    def work(t: tuple) -> None:
        col0, row0, tile_w, tile_h = t
        a_, b_, c_, d_, e_, f_ = transform
        sub_t = [a_, b_, c_ + a_ * col0 + b_ * row0, d_, e_, f_ + d_ * col0 + e_ * row0]
        x0 = c_ + a_ * col0 + b_ * row0
        y0 = f_ + d_ * col0 + e_ * row0
        x1 = x0 + a_ * tile_w + b_ * tile_h
        y1 = y0 + d_ * tile_w + e_ * tile_h
        geom = ee.Geometry.Rectangle(
            [min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)], proj=crs, evenOdd=False
        )
        tile_img = image.clip(geom)
        if bands:
            tile_img = tile_img.select(bands)
        params = {
            "crs": crs,
            "crs_transform": sub_t,
            "dimensions": f"{tile_w}x{tile_h}",
            "format": "GEO_TIFF",
        }
        blob = _fetch_tile(tile_img, params)
        with rasterio.open(io.BytesIO(blob)) as src:
            data = src.read()
            data = np.moveaxis(data, 0, -1) if data.shape[0] > 1 else data.transpose(1, 2, 0)
            sdata = data[0 : tile_h, 0 : tile_w, :]
            arr[row0 : row0 + tile_h, col0 : col0 + tile_w, :] = sdata
            if sdata.shape[2] == 1:
                valid = np.isfinite(sdata[:, :, 0].astype("float64"))
                if nodata is not None:
                    valid &= sdata[:, :, 0] != nodata
            else:
                valid = np.isfinite(sdata.astype("float64")).all(axis=-1)
            filled[row0 : row0 + tile_h, col0 : col0 + tile_w] = valid

    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(work, t): t for t in tiles}
        n = 0
        for fut in as_completed(futs):
            fut.result()
            n += 1
            if n % 10 == 0 or n == len(tiles):
                logger.info("  tiles %d/%d", n, len(tiles))

    profile = dict(
        driver="GTiff",
        width=width,
        height=height,
        count=arr.shape[2],
        dtype=dtype,
        crs=crs,
        transform=Affine(a, b, c, d, e, f),
        compress=compress,
        nodata=nodata,
        tiled=True,
        blockxsize=256,
        blockysize=256,
    )
    with rasterio.open(out_path, "w", **profile) as dst:
        out = np.moveaxis(arr, -1, 0)
        if nodata is not None:
            out = np.where(filled[None, :, :], out, nodata)
        dst.write(out)
        if bands:
            dst.descriptions = tuple(bands)
    logger.info("wrote %s", out_path)
    return out_path
