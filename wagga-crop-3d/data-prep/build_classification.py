"""Build the coarse 2021 crop classification (goal section 8).

Reads work/*.tif exports, writes:
  work/crop_class_raw_2021.tif       uint8 raw class map (10m grid)
  work/crop_class_display_2021.tif   uint8 cleaned class map
  work/crop_confidence_2021.tif      uint8 confidence
  work/<product>_mask_2021.tif       per-product masks
  reports/class_mapping.json         decision record

Class IDs: see configs/aoi.py CLASS_IDS.
"""

from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

import numpy as np
import rasterio
from skimage import morphology

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import CONFIDENCE_THRESHOLD, THEMATIC_GRID  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("classify")

WORK = Path(__file__).parent / "work"
REPORTS = Path(__file__).parent / "reports"

# WorldCover v200 legend -> base class ids
WC_MAP = {
    10: 3,   # tree cover
    20: 4,   # shrubland
    30: 5,   # grassland
    40: 10,  # cropland -> cropland unresolved
    50: 2,   # built-up
    60: 6,   # bare/sparse
    70: 0,   # snow/ice (not expected here)
    80: 1,   # water
    90: 7,   # herbaceous wetland
    95: 7,   # mangroves
    100: 7,  # moss/lichen
}

CROP_VALUE_SETS = [{100, 0}, {1, 0}]  # candidate encodings of "temporary crop"
CONF_MIN = CONFIDENCE_THRESHOLD  # 60

PROFILE = dict(
    driver="GTiff",
    width=THEMATIC_GRID["width"],
    height=THEMATIC_GRID["height"],
    count=1,
    crs="EPSG:7855",
    transform=rasterio.Affine(
        THEMATIC_GRID["transform"][0], THEMATIC_GRID["transform"][1], THEMATIC_GRID["transform"][2],
        THEMATIC_GRID["transform"][3], THEMATIC_GRID["transform"][4], THEMATIC_GRID["transform"][5],
    ),
    nodata=255,
    tiled=True,
    compress="deflate",
)


def read(name: str) -> np.ndarray:
    with rasterio.open(WORK / name) as ds:
        return ds.read(1)


def save(name: str, arr: np.ndarray) -> None:
    p = PROFILE.copy()
    p["dtype"] = str(arr.dtype)
    with rasterio.open(WORK / name, "w", **p) as dst:
        dst.write(arr, 1)
    log.info("wrote %s", name)


def crop_mask_from(cls: np.ndarray) -> np.ndarray:
    """Boolean 'is temporary crop' from a WorldCereal classification band."""
    vals = set(int(v) for v in np.unique(cls) if v != 255)
    for cand in CROP_VALUE_SETS:
        positive = cand - {0}
        if vals & cand:
            return np.isin(cls, list(positive))
    raise ValueError(f"unrecognised classification values: {sorted(vals)}")


def majority_filter_3x3(disp: np.ndarray) -> np.ndarray:
    """3x3 mode via 9 shifted one-hot votes (fast, no python callback)."""
    H, W = disp.shape
    votes = np.zeros((256, H, W), dtype=np.uint8)
    idx = np.indices((H, W))
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            shifted = np.roll(np.roll(disp, dy, axis=0), dx, axis=1)
            np.add.at(votes, (shifted.astype(np.int64), idx[0], idx[1]), 1)
    return np.argmax(votes, axis=0).astype(disp.dtype)


def main() -> None:
    wc = read("worldcover_10m.tif")
    base = np.full_like(wc, 255, dtype=np.uint8)
    for k, v in WC_MAP.items():
        base[wc == k] = v
    unrec = sorted(set(int(v) for v in np.unique(wc)) - set(WC_MAP) - {255})
    if unrec:
        log.warning("unrecognised WorldCover values left as NoData: %s", unrec)

    raw = base.copy()
    conf_out = np.zeros_like(base, dtype=np.uint8)
    products: dict = {}
    decisions: dict = {"wc_unrecognised_values": unrec, "confidence_threshold": CONF_MIN}

    with rasterio.open(WORK / "wc_temporarycrops_10m.tif") as ds:
        tc_cls = ds.read(1)
        tc_conf = ds.read(2)
    valid_tc = tc_cls != 255
    is_crop_raw = crop_mask_from(tc_cls) & valid_tc
    confident = is_crop_raw & (tc_conf >= CONF_MIN)
    raw_conf = is_crop_raw & (tc_conf < CONF_MIN)

    conf_out = np.where(valid_tc, tc_conf, conf_out).astype(np.uint8)
    raw[confident] = 22  # other temporary crops, refined by product masks below
    raw[raw_conf] = 23   # low-confidence crop

    save("temporary_mask_2021.tif", np.where(is_crop_raw, 1, 0).astype(np.uint8))

    for product, class_id in [("wintercereals", 20), ("springcereals", 24), ("maize", 21)]:
        f = WORK / f"wc_{product}_10m.tif"
        if not f.exists():
            decisions[product] = "not_available_over_aoi"
            continue
        with rasterio.open(f) as ds:
            cls = ds.read(1)
            cf = ds.read(2)
        valid = cls != 255
        is_pos = crop_mask_from(cls) & valid
        conf_ok = is_pos & (cf >= CONF_MIN)
        conf_out = np.where(valid, np.maximum(conf_out, cf), conf_out).astype(np.uint8)
        raw[conf_ok] = class_id
        products[product] = int(conf_ok.sum())
        decisions[product] = f"applied_confident_only_{int(conf_ok.sum())}px"
        save(f"{"winter_cereal" if product=="wintercereals" else product}_mask_2021.tif", np.where(conf_ok, 1, 0).astype(np.uint8))

    save("crop_confidence_2021.tif", conf_out)
    save("crop_class_raw_2021.tif", raw)

    # display cleaning: 3x3 majority on crop zones + drop isolated crop comps < 0.5 ha
    disp = raw.copy()
    crop_ids = [20, 21, 22, 23, 24]
    crop_area = np.isin(disp, crop_ids)
    majority = majority_filter_3x3(disp)
    apply_zone = crop_area | np.isin(majority, crop_ids)
    disp = np.where(apply_zone, majority, disp)

    min_px = 50  # 0.5 ha at 10 m (100 m2/px)
    for cid in crop_ids:
        m = disp == cid
        lab = morphology.label(m, connectivity=2)
        if lab.max() == 0:
            continue
        sizes = np.bincount(lab.ravel())
        small = sizes < min_px
        small[0] = False
        disp[small[lab]] = 10
    removed_px = int((np.isin(raw, crop_ids) & ~np.isin(disp, crop_ids)).sum())

    save("crop_class_display_2021.tif", disp)

    decisions.update({
        "raw_class_counts": {int(k): int(v) for k, v in zip(*np.unique(raw, return_counts=True))},
        "display_class_counts": {int(k): int(v) for k, v in zip(*np.unique(disp, return_counts=True))},
        "display_cleaning": {
            "majority_filter": "3x3 mode applied within crop zones",
            "min_component_px": min_px,
            "removed_px": removed_px,
            "removed_ha": round(removed_px * 0.01, 1),
        },
        "products_confident_px": products,
    })
    (REPORTS / "class_mapping.json").write_text(json.dumps(decisions, indent=2))
    log.info("done")


if __name__ == "__main__":
    main()
