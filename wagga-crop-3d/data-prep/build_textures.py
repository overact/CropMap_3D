"""Build browser texture products from exported rasters (goal sections 8, 12).

Outputs into public/data/wagga-2021/textures/:
  s2_rgb_2021.webp             Sentinel-2 RGB (2500x2500, q88)
  s2_rgb_hillshade_2021.webp   RGB pre-multiplied with DTM hillshade
  thematic_2021.png            packed lossless RGBA8: R=display class, G=confidence,
                               B=WorldCover class, A=flags (bit0: raw crop detection)
  crop_class_raw_2021.png      grayscale class ids (debug/legend QA)
  crop_class_display_2021.png
  crop_confidence_2021.png     grayscale confidence
  worldcover_2021.png          grayscale WorldCover ids
  temporary_mask_2021.png / winter_cereal_mask_2021.png / maize_mask_2021.png
"""

from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("textures")

WORK = Path(__file__).parent / "work"
OUT = Path(__file__).parent.parent / "public" / "data" / "wagga-2021" / "textures"
OUT.mkdir(parents=True, exist_ok=True)


def read_band(name: str, idx: int = 1) -> np.ndarray:
    with rasterio.open(WORK / name) as ds:
        return ds.read(idx)


def hillshade(dem: np.ndarray, res: float = 10.0, az: float = 315.0, alt: float = 45.0) -> np.ndarray:
    """Classic hillshade 0..1 for the aligned metric grid."""
    dzdx = (np.roll(dem, -1, axis=1) - np.roll(dem, 1, axis=1)) / (2 * res)
    dzdy = (np.roll(dem, -1, axis=0) - np.roll(dem, 1, axis=0)) / (2 * res)
    del res
    slope = np.pi / 2 - np.arctan(np.hypot(dzdx, dzdy))
    aspect = np.arctan2(dzdy, dzdx)
    azr = np.radians(360 - az + 90)
    altr = np.radians(alt)
    shaded = np.sin(altr) * np.sin(slope) + np.cos(altr) * np.cos(slope) * np.cos(azr - aspect)
    return np.clip(shaded, 0, 1)


def main() -> None:
    # S2 RGB -> webp
    with rasterio.open(WORK / "s2_rgb_10m.tif") as ds:
        rgb = ds.read([1, 2, 3]).astype("float32")
    nodata = (rgb[0] == 0) & (rgb[1] == 0) & (rgb[2] == 0)
    lo, hi = np.percentile(rgb[:, ~nodata] if (~nodata).any() else rgb, [2, 98])
    rgb = np.clip((rgb - lo) / max(hi - lo, 1e-6), 0, 1)
    rgb8 = (rgb * 255).astype("uint8")
    Image.fromarray(np.moveaxis(rgb8, 0, -1)).save(OUT / "s2_rgb_2021.webp", quality=88, method=4)
    log.info("s2_rgb_2021.webp")

    # hillshade version
    with rasterio.open(WORK / "dtm_final.tif") as ds:
        dem10 = ds.read(1, out_shape=(2500, 2500), resampling=rasterio.enums.Resampling.bilinear)
        hs = hillshade(np.where(dem10 == -9999, np.nan, dem10))
        hs = np.nan_to_num(hs, nan=0.55)
    hs8 = (0.35 + 0.65 * hs)
    rgb_hs = np.clip(rgb8 * hs8[None, :, :], 0, 255).astype("uint8")
    Image.fromarray(np.moveaxis(rgb_hs, 0, -1)).save(OUT / "s2_rgb_hillshade_2021.webp", quality=88, method=4)
    log.info("s2_rgb_hillshade_2021.webp")

    # packed thematic RGBA
    disp = read_band("crop_class_display_2021.tif")
    conf = read_band("crop_confidence_2021.tif")
    wc = read_band("worldcover_10m.tif")
    raw = read_band("crop_class_raw_2021.tif")
    flags = np.where(np.isin(raw, [20, 21, 22, 23, 24]), 255, 0).astype("uint8")
    # A=255 (not 1): canvas premultiplication destroys RGB when alpha is small;
    # 255 keeps the packed RGBA canvas-decode-safe (flags & 1 still tests bit0).
    rgba = np.stack([disp, conf, wc, flags], axis=-1)
    Image.fromarray(rgba, "RGBA").save(OUT / "thematic_2021.png", optimize=True)
    log.info("thematic_2021.png")

    for name in ["crop_class_raw_2021", "crop_class_display_2021", "crop_confidence_2021",
                 "temporary_mask_2021", "winter_cereal_mask_2021", "maize_mask_2021"]:
        arr = read_band(name + ".tif")
        Image.fromarray(arr).save(OUT / f"{name}.png")
    wc_png = read_band("worldcover_10m.tif")
    Image.fromarray(wc_png).save(OUT / "worldcover_2021.png")
    log.info("class/mask pngs")

    # exact 10m class areas in EPSG:7855 (px = 100 m2)
    counts = {int(v): int(c) for v, c in zip(*np.unique(disp, return_counts=True))}
    areas = {str(k): round(v * 100 / 1e6, 3) for k, v in counts.items()}
    (Path(__file__).parent / "reports" / "class_area_exact.json").write_text(
        json.dumps({"display_class_area_km2": areas, "pixel_area_m2": 100}, indent=2))
    log.info("exact class areas: %s", areas)


if __name__ == "__main__":
    main()
