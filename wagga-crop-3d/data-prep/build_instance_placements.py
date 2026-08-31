"""Generate deterministic crop/vegetation instance placements (goal sections 16.1-16.3, 17).

One instance = one visual cluster, NOT a real plant. Placements are generated
offline with a stable seed (AOI S2 scene date 20210810) and stored per class
group per 5 km aggregate tile; the viewer renders them with THREE.InstancedMesh
(one shared geometry / material per class group).

Amendment 2025-08 (user-approved): coverage is now the whole 25 km AOI.

- Dense near-range clusters stay inside the 2x2 km crop-diversity focus area
  (same per-hectare densities as before).
- A uniform sparse far-field baseline covers the entire AOI so crop/vegetation
  distribution stays visible from every viewing distance:
    crops 80 clusters/km^2, grassland 30/km^2, tree cover 20/km^2.
- All records aggregate into 5 km tiles (tileSizeM = 5000) to bound file count.

Record: 5 x float32 little-endian = localX, localZ, groundY (local, incl.
-baseElevation), rotY, scale.
Budget: hard cap 80,000 records total (goal section 20 standard budget; the
low-power profile renders a subset by stride).
"""

from __future__ import annotations

import json
import logging
import sys
import zlib
from collections import defaultdict
from pathlib import Path

import numpy as np
import rasterio

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import ORIGIN_E, ORIGIN_N  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("instances")

WORK = Path(__file__).parent / "work"
CANOPY = Path(__file__).parent.parent / "public" / "data" / "wagga-2021" / "canopy"
OUT = Path(__file__).parent.parent / "public" / "data" / "wagga-2021" / "instances"

MODEL_GATE = OUT.parent / "stats" / "crop_model_enable.json"
BASE_CLASS_GROUP = {20: "cereal", 21: "maize", 22: "broadleaf", 5: "grass"}
# Non-crop land cover that also receives 3D representation (goal 16.3 amendment).
TREE_CLASS_ID = 3  # WorldCover "Tree cover"

# Dense near-range stand density inside the focus area (clusters per hectare).
DENSITY_PER_HA = {"cereal": 90, "maize": 50, "broadleaf": 75, "grass": 60}
# Sparse AOI-wide far-field baseline (clusters per km²), amended 2025-08 to
# "field of clumps" densities: cropland reads as a blanket of plant clumps.
FAR_DENSITY_PER_KM2 = {"cereal": 600, "broadleaf": 600, "grass": 250, "tree": 80}
FAR_CLASS_GROUP = {20: "cereal", 22: "broadleaf", 5: "grass", TREE_CLASS_ID: "tree"}

TOTAL_BUDGET = 240_000
TILE_SIZE_M = 5_000
AOI_WEST = 529_000.0
AOI_NORTH = 6_134_000.0


def enabled_class_groups() -> dict[int, str]:
    groups = {20: "cereal", 22: "broadleaf", 5: "grass"}
    if MODEL_GATE.exists():
        gate = json.loads(MODEL_GATE.read_text())
        if gate.get("Maize", {}).get("dedicated_3d_model") is True:
            groups[21] = "maize"
    return groups


def records_to_arrays(
    ys: np.ndarray,
    xs: np.ndarray,
    dem: np.ndarray,
    dem_h: int,
    dem_w: int,
    rng: np.random.Generator,
    base_elev: float,
) -> np.ndarray:
    """Convert raster cell picks to 5-float instance records (deterministic jitter)."""
    px_x = xs * 10 + rng.uniform(0, 10, len(xs))
    px_y = ys * 10 + rng.uniform(0, 10, len(xs))
    gx = np.clip((px_y / 10).astype(int), 0, dem_h - 1)
    gy = np.clip((px_x / 10).astype(int), 0, dem_w - 1)
    ground = dem[gx, gy]
    east = AOI_WEST + px_x
    north = AOI_NORTH - px_y
    return np.stack([
        east - ORIGIN_E,
        -(north - ORIGIN_N),
        ground - base_elev,
        rng.uniform(0, np.pi * 2, len(px_x)),
        rng.uniform(0.8, 1.25, len(px_x)),
    ]).astype("<f4")


def tile_index(east: np.ndarray, north: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    tr = ((AOI_NORTH - north) / TILE_SIZE_M).astype(int)
    tc = ((east - AOI_WEST) / TILE_SIZE_M).astype(int)
    return tr, tc


def main() -> None:
    manifest = json.loads((CANOPY / "manifest.json").read_text())
    class_group = enabled_class_groups()
    fr, fc = manifest["focusArea"]["blockRow"], manifest["focusArea"]["blockCol"]
    base_elev = 175.0  # written by build_terrain_pyramid; keep consistent
    tm = Path(__file__).parent.parent / "public" / "data" / "wagga-2021" / "terrain" / "terrain_manifest.json"
    if tm.exists():
        base_elev = float(json.loads(tm.read_text())["baseElevation"])

    with rasterio.open(WORK / "crop_class_display_2021.tif") as ds:
        disp = ds.read(1)
    with rasterio.open(WORK / "dtm_final.tif") as ds:
        dem10 = ds.read(1, out_shape=(2500, 2500), resampling=rasterio.enums.Resampling.bilinear)
        nd = dem10 == -9999
        if nd.any():
            dem10[nd] = float(np.nanmean(np.where(nd, np.nan, dem10)))
    Hf, Wf = disp.shape

    rng = np.random.default_rng(20210810)  # deterministic: AOI S2 scene date

    OUT.mkdir(parents=True, exist_ok=True)
    for group_dir in ("cereal", "maize", "broadleaf", "grass", "tree"):
        target = OUT / group_dir
        if target.exists():
            for path in target.glob("*.bin.zlib"):
                path.unlink()

    # (group, tileRow, tileCol) -> list[record matrix]; written once at the end.
    buckets: dict[tuple[str, int, int], list[np.ndarray]] = defaultdict(list)
    per_group: dict[str, int] = defaultdict(int)
    total = 0

    # ---- 1. Dense near-range clusters inside the focus area -----------------
    focus = disp[fr * 200:(fr + 1) * 200, fc * 200:(fc + 1) * 200]
    demf = dem10[fr * 200:(fr + 1) * 200, fc * 200:(fc + 1) * 200]
    H, W = focus.shape
    for class_id, group in class_group.items():
        m = focus == class_id
        n_cells = int(m.sum())
        if n_cells == 0:
            continue
        remaining = TOTAL_BUDGET - total
        if remaining <= 0:
            break
        target = min(int(n_cells * 0.01 * DENSITY_PER_HA[group]), remaining)
        if target <= 0:
            continue
        ys, xs = np.nonzero(m)
        pick = rng.choice(len(ys), size=min(target, len(ys) * 2), replace=len(ys) < target)
        data = records_to_arrays(ys[pick], xs[pick], demf, H, W, rng, base_elev)
        px_x = xs[pick] * 10
        px_y = ys[pick] * 10
        east = AOI_WEST + fc * 2000 + px_x
        north = AOI_NORTH - fr * 2000 - px_y
        tr, tc = tile_index(east, north)
        for t in np.unique(np.c_[tr, tc], axis=0):
            sel = (tr == t[0]) & (tc == t[1])
            buckets[(group, int(t[0]), int(t[1]))].append(data[:, sel].T.copy())
            per_group[group] += int(sel.sum())
            total += int(sel.sum())

    # ---- 2. Sparse AOI-wide far-field baseline ------------------------------
    for class_id, group in FAR_CLASS_GROUP.items():
        remaining = TOTAL_BUDGET - total
        if remaining <= 0:
            break
        m_full = disp == class_id
        n_cells = int(m_full.sum())
        if n_cells == 0:
            continue
        target = min(int(n_cells * 1e-4 * FAR_DENSITY_PER_KM2[group]), remaining)
        if target <= 0:
            continue
        ys, xs = np.nonzero(m_full)
        pick = rng.choice(len(ys), size=min(target, len(ys) * 3), replace=len(ys) < target)
        data = records_to_arrays(ys[pick], xs[pick], dem10, Hf, Wf, rng, base_elev)
        east = AOI_WEST + xs[pick] * 10
        north = AOI_NORTH - ys[pick] * 10
        tr, tc = tile_index(east, north)
        for t in np.unique(np.c_[tr, tc], axis=0):
            sel = (tr == t[0]) & (tc == t[1])
            buckets[(group, int(t[0]), int(t[1]))].append(data[:, sel].T.copy())
            per_group[group] += int(sel.sum())
            total += int(sel.sum())

    # ---- 3. Write 5 km aggregate tiles + manifest ---------------------------
    tiles: dict[str, dict] = {}
    for (group, r, c), parts in sorted(buckets.items()):
        blob = np.concatenate(parts, axis=0)
        name = f"tile_{r}_{c}.bin.zlib"
        outdir = OUT / group
        outdir.mkdir(exist_ok=True)
        (outdir / name).write_bytes(zlib.compress(np.ascontiguousarray(blob).tobytes()))
        tiles[f"{group}/{name}"] = {"instances": int(blob.shape[0]), "tileRow": r, "tileCol": c}

    log.info(
        "instance tiles: %d, total instances: %d, per group: %s",
        len(tiles), total, dict(sorted(per_group.items())),
    )
    (OUT / "manifest.json").write_text(json.dumps({
        "focusArea": manifest["focusArea"],
        "recordBytes": 20,
        "fields": ["localX", "localZ", "groundY", "rotY", "scale"],
        "tileSizeM": TILE_SIZE_M,
        "totalInstances": total,
        "perGroup": dict(sorted(per_group.items())),
        "note": (
            "one instance = visual cluster, not a real plant; deterministic seed "
            "20210810; dense focus area + AOI-wide sparse far-field baseline "
            "(amendment 2025-08)"
        ),
        "tiles": tiles,
    }, indent=2))


if __name__ == "__main__":
    main()
