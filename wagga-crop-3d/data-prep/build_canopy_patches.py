"""Build mid-range canopy patch geometry (goal section 16.2).

For every classification patch / accepted field:
  - rasterise at 40 m (all AOI) or 20 m (inside the auto-selected 2x2 km
    crop-diversity focus area),
  - drape on the DTM, raise by the fixed crop-height preset x per-patch
    deterministic heightFactor (0.90-1.10),
  - emit triangle soups merged per class group and 1 km tile.

Output: public/data/wagga-2021/canopy/manifest.json + tiles/<name>.bin.zlib
Triangle soup: Float32 xyz triples in LOCAL scene coords (goal section 3),
y already includes -baseElevation. Viewer renders as non-indexed BufferGeometry.
"""

from __future__ import annotations

import json
import logging
import sys
import zlib
from pathlib import Path

import numpy as np
import rasterio
from rasterio.features import rasterize

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import ORIGIN_E, ORIGIN_N  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("canopy")

WORK = Path(__file__).parent / "work"
OUT = Path(__file__).parent.parent / "public" / "data" / "wagga-2021" / "canopy"


def read_base_elevation() -> float:
    tm = OUT.parent / "terrain" / "terrain_manifest.json"
    if tm.exists():
        return float(json.loads(tm.read_text())["baseElevation"])
    return 0.0

MODEL_GATE = OUT.parent / "stats" / "crop_model_enable.json"
BASE_CLASS_GROUP = {20: "cereal", 21: "maize", 22: "broadleaf", 5: "grass", 3: "tree"}
HEIGHT_M = {"cereal": 0.90, "maize": 2.20, "broadleaf": 0.75, "grass": 0.25, "tree": 9.0}
# Per-class AOI-wide raster resolution (metres). Grass covers 299 km² — 80 m
# keeps its triangle budget sane while reading as chunky sketch blocks.
AOI_RES_M = {"cereal": 40, "broadleaf": 40, "grass": 80, "tree": 40, "maize": 40}
# Focus-area 20 m detail is a crop-only luxury (grass/tree read fine at AOI res).
FOCUS_DETAIL_GROUPS = {"cereal", "broadleaf", "maize"}
THEMATIC_T = [10.0, 0, 529000.0, 0, -10.0, 6134000.0]


def enabled_class_groups() -> dict[int, str]:
    """Crop classes honour the scientific dedicated-model gate; grass (5) and
    tree cover (3) are non-crop land cover and always patch-enabled."""
    groups = {20: "cereal", 22: "broadleaf", 5: "grass", 3: "tree"}
    if MODEL_GATE.exists():
        gate = json.loads(MODEL_GATE.read_text())
        if gate.get("Maize", {}).get("dedicated_3d_model") is True:
            groups[21] = "maize"
    return groups


def cell_corner_coordinates(
    xs: np.ndarray, zs: np.ndarray, res_m: int
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Return west/east X and north/south Z cell corners in local scene space."""
    return xs, xs + res_m, zs, zs + res_m


def focus_area(disp: np.ndarray) -> tuple[int, int]:
    """Auto-select the 2x2 km tile with highest crop-class diversity + crop area."""
    best, best_score = (0, 0), -1.0
    for r in range(12):
        for c in range(12):
            block = disp[r * 200:(r + 1) * 200, c * 200:(c + 1) * 200]
            if block.shape != (200, 200):
                continue
            vals, counts = np.unique(block[np.isin(block, [20, 21, 22])], return_counts=True)
            if counts.sum() < 200 * 200 * 0.5:  # at least 50% crop
                continue
            p = counts / counts.sum()
            score = float(-(p * np.log(p + 1e-9)).sum()) + counts.sum() / 40000.0
            if score > best_score:
                best_score, best = score, (r, c)
    log.info("focus area 2x2km at block row/col %s (score %.3f)", best, best_score)
    return best


def main() -> None:
    disp_path = WORK / "crop_class_display_2021.tif"
    base_elev = read_base_elevation()
    with rasterio.open(disp_path) as ds:
        disp = ds.read(1)
    with rasterio.open(WORK / "dtm_final.tif") as ds:
        dem10 = ds.read(1, out_shape=(2500, 2500), resampling=rasterio.enums.Resampling.bilinear)
        nodata = dem10 == -9999
        if nodata.any():
            dem10[nodata] = float(np.nanmean(np.where(nodata, np.nan, dem10)))

    fr, fc = focus_area(disp)
    class_group = enabled_class_groups()
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "tiles").mkdir(exist_ok=True)
    for path in (OUT / "tiles").glob("*.bin.zlib"):
        path.unlink()

    (OUT / "manifest.json").write_text(json.dumps({
        "focusArea": {"blockRow": fr, "blockCol": fc,
                      "west": 529000 + fc * 2000, "north": 6134000 - fr * 2000, "sizeM": 2000},
        "heightsM": HEIGHT_M,
        "classGroups": class_group,
        "note": "Fixed visual presets - Not field-measured. y is local: (elev - baseElevation) + height.",
    }, indent=2))

    total_tris = 0
    tiles: dict = {}
    # Aggregate per (group, 5 km block): the viewer loads every patch tile once,
    # so ~100 coarse files beat 1,700 tiny ones (goal §20 transfer budget).
    buckets: dict[tuple[str, int, int, int], list[np.ndarray]] = {}
    bucket_tris: dict[tuple[str, int, int, int], int] = {}

    # AOI-wide patches at the per-class resolution; the focus area gets 20 m
    # crop detail instead (its cells are skipped at AOI resolution so the two
    # levels never overlap).
    focus_rows = (fr, fr + 1)
    focus_cols = (fc, fc + 1)
    for r in range(25):
        for c in range(25):
            in_focus = r in focus_rows and c in focus_cols
            win = disp[r * 100:(r + 1) * 100, c * 100:(c + 1) * 100]
            demw = dem10[r * 100:(r + 1) * 100, c * 100:(c + 1) * 100]
            for class_id in np.unique(win[np.isin(win, list(class_group))]):
                group = class_group[int(class_id)]
                res_m = 20 if (in_focus and group in FOCUS_DETAIL_GROUPS) else AOI_RES_M[group]
                step_px = res_m // 10
                cls_cells = np.where(win == class_id, win, 0)[::step_px, ::step_px]
                dem_cells = demw[::step_px, ::step_px]
                if not (cls_cells > 0).any():
                    continue
                # One class/height sample represents a complete res_m cell. Pad
                # the south/east edge vertices so the tile emits whole cells
                # without wraparound.
                cls = np.pad(cls_cells, ((0, 1), (0, 1)), mode="edge")
                demp = np.pad(dem_cells, ((0, 1), (0, 1)), mode="edge")
                m = cls == class_id
                # deterministic per-cell height variation from a coarse hash grid
                h, w = m.shape
                rr, cc = np.mgrid[0:h, 0:w]
                class_term = np.uint64(int(class_id)) * np.uint64(31)
                gid = (rr.astype(np.uint64) // 2) * np.uint64(131) + (cc.astype(np.uint64) // 2) * np.uint64(197) + class_term
                factor = 0.9 + ((gid * np.uint64(2654435761)) % np.uint64(1000)).astype(np.float64) / 1000.0 * 0.2
                # local contract: position.y = ground (elev - baseElevation);
                # crop height carried separately per vertex (4th float) so the
                # viewer can exaggerate canopy height independently of terrain.
                ground = demp - base_elev
                ch = np.where(m, HEIGHT_M[group] * factor, np.nan)
                # two triangles per cell (only where mask)
                verts = []
                # Explicit adjacent-cell slices avoid np.roll wrapping the
                # final row/column back to the opposite side of a tile.
                v = np.where(m, ch, np.nan)
                v00h, v10h = v[:-1, :-1], v[:-1, 1:]
                v01h, v11h = v[1:, :-1], v[1:, 1:]
                g00, g10 = ground[:-1, :-1], ground[:-1, 1:]
                g01, g11 = ground[1:, :-1], ground[1:, 1:]
                rr_cell, cc_cell = np.mgrid[0:h - 1, 0:w - 1]
                xs = (529000 + c * 1000 + cc_cell * res_m) - ORIGIN_E
                zs = -(6134000 - (r * 1000 + rr_cell * res_m) - ORIGIN_N)  # NW corner of the cell
                x00, x10, z00, z01 = cell_corner_coordinates(xs, zs, res_m)
                # triangle 1: NW, NE, SW; triangle 2: NE, SE, SW.
                # local Z increases southward, matching terrain tile rows.
                for (ha, hb, hc, ga, gb, gc, xa, xb_, xc_, za, zb_, zc_) in (
                    (v00h, v10h, v01h, g00, g10, g01, x00, x10, x00, z00, z00, z01),
                    (v10h, v11h, v01h, g10, g11, g01, x10, x10, x00, z00, z01, z01),
                ):
                    ok = ~(np.isnan(ha) | np.isnan(hb) | np.isnan(hc))
                    verts.append(np.stack([
                        xa[ok], ga[ok], za[ok], ha[ok],
                        xb_[ok], gb[ok], zb_[ok], hb[ok],
                        xc_[ok], gc[ok], zc_[ok], hc[ok],
                    ], axis=-1).reshape(-1, 4))
                if not verts:
                    continue
                arr = np.concatenate(verts).astype("<f4")
                ntris = arr.shape[0] // 3
                if ntris == 0:
                    continue
                key = (group, int(class_id), r // 5, c // 5)
                buckets.setdefault(key, []).append(arr)
                bucket_tris[key] = bucket_tris.get(key, 0) + ntris
                total_tris += ntris

    for (group, class_id, br, bc), parts in sorted(buckets.items()):
        blob = np.concatenate(parts, axis=0)
        ntris = bucket_tris[(group, class_id, br, bc)]
        name = f"patch_{group}_{br}_{bc}.bin.zlib"
        (OUT / "tiles" / name).write_bytes(zlib.compress(np.ascontiguousarray(blob).tobytes()))
        tiles[name] = {"group": group, "class": int(class_id), "resM": 0,
                       "tileRow": br, "tileCol": bc, "triangles": ntris}
    log.info("canopy tiles: %d, total triangles: %d", len(tiles), total_tris)
    manifest = json.loads((OUT / "manifest.json").read_text())
    manifest["tiles"] = tiles
    manifest["totalTriangles"] = total_tris
    (OUT / "manifest.json").write_text(json.dumps(manifest))


if __name__ == "__main__":
    main()
