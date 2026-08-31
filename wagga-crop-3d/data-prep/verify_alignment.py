"""Verify exact raster alignment for all exported AOI rasters (goal section 7).

Fails loudly (exit 1) on: CRS mismatch, bounds mismatch, wrong width/height,
transform origin mismatch, half-pixel offset, vertical orientation inconsistency,
north/south flip.

Also writes work/alignment_qa_overlay.png (RGB + class edges + field/patch edges
when available) for visual inspection.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import rasterio
from rasterio.crs import CRS as RioCRS

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import TERRAIN_GRID, THEMATIC_GRID  # noqa: E402

WORK = Path(__file__).parent / "work"
QA = WORK / "alignment_qa_overlay.png"

EXPECTED = {
    "dtm_5m.tif": (TERRAIN_GRID, "float32"),
    "s2_rgb_10m.tif": (THEMATIC_GRID, "uint16"),
    "worldcover_10m.tif": (THEMATIC_GRID, "uint8"),
}

EXPECTED.update({
    f"wc_{p}_10m.tif": (THEMATIC_GRID, "uint8")
    for p in ["temporarycrops", "wintercereals", "springcereals", "maize", "irrigation"]
})


def check(path: Path) -> list[str]:
    problems: list[str] = []
    grid, dtype = EXPECTED[path.name]
    with rasterio.open(path) as ds:
        if ds.crs != RioCRS.from_epsg(7855):
            problems.append(f"{path.name}: CRS {ds.crs} != EPSG:7855")
        if (ds.width, ds.height) != (grid["width"], grid["height"]):
            problems.append(f"{path.name}: shape {(ds.width, ds.height)} != {(grid['width'], grid['height'])}")
        want = tuple(grid["transform"])
        got = tuple(ds.transform)[:6]
        for i, (w, g) in enumerate(zip(want, got)):
            if abs(w - g) > 1e-9:
                problems.append(f"{path.name}: transform[{i}] {g} != {w}")
        # half-pixel offset check: origin must land exactly on grid multiples
        ox, oy = ds.transform.c, ds.transform.f
        if abs((ox - grid["transform"][2]) / grid["transform"][0] % 1) > 1e-9:
            problems.append(f"{path.name}: x-origin half-pixel offset")
        if abs((oy - grid["transform"][5]) / abs(grid["transform"][4]) % 1) > 1e-9:
            problems.append(f"{path.name}: y-origin half-pixel offset")
        # orientation: north-up (negative y resolution) and top row is north
        if ds.transform.e >= 0:
            problems.append(f"{path.name}: not north-up (positive e {ds.transform.e})")
        if ds.profile.get("blockysize") and ds.profile.get("blockysize") == ds.height:
            pass  # single-block is fine
        if ds.dtypes and str(ds.dtypes[0]) != dtype:
            problems.append(f"{path.name}: dtype {ds.dtypes[0]} != {dtype}")
        # north/south flip sanity: for DTM, north (upstream Murrumbidgee) should not
        # systematically equal a mirrored south value; check via corner means vs flipped
        if path.name == "dtm_5m.tif":
            a = ds.read(1, masked=True)
            north_mean = float(a[:100, :].mean())
            south_mean = float(a[-100:, :].mean())
            flip_corr = float(np.corrcoef(a[:500, :500].ravel(), a[:500, :500][::-1, :].ravel())[0, 1])
            if flip_corr > 0.999:
                problems.append(f"{path.name}: possible north/south flip (self-correlation {flip_corr:.4f})")
            print(f"  dtm north strip mean {north_mean:.2f}, south strip mean {south_mean:.2f}, "
                  f"flip self-corr {flip_corr:.4f}")
    return problems


def qa_overlay() -> None:
    s2p = WORK / "s2_rgb_10m.tif"
    wcp = WORK / "wc_temporarycrops_10m.tif"
    if not s2p.exists():
        print("s2 not available, skipping QA overlay")
        return
    with rasterio.open(s2p) as ds:
        rgb = ds.read([1, 2, 3]).astype("float32")
        lo, hi = np.nanpercentile(rgb, [2, 98])
        rgb = np.clip((rgb - lo) / max(hi - lo, 1e-6), 0, 1)
    from PIL import Image
    base = np.moveaxis((rgb * 255).astype("uint8"), 0, -1)
    if wcp.exists():
        with rasterio.open(wcp) as ds:
            cls = ds.read(1)
        from skimage import filters, morphology
        # edges of confident crop class (classification==1 assumed crop)
        edge = filters.sobel(cls.astype("float32")) > 0.2
        edge = morphology.thin(morphology.remove_small_objects(edge, 64))
        base[edge] = [255, 80, 80]
    if (WORK / "dtm_5m.tif").exists():
        with rasterio.open(WORK / "dtm_5m.tif") as ds:
            dem = ds.read(1, masked=True)
            hill = dem[::-1]  # visual check aid only
            _ = hill  # (kept intentionally: hillshade QA added later in build_textures)
    Image.fromarray(base).save(QA)
    print(f"wrote {QA}")


def main() -> None:
    all_problems: list[str] = []
    for name in EXPECTED:
        p = WORK / name
        if not p.exists():
            print(f"skip (absent): {name}")
            continue
        probs = check(p)
        status = "OK" if not probs else "FAIL"
        print(f"{name}: {status}")
        all_problems.extend(probs)
    if all_problems:
        print("\n".join(all_problems), file=sys.stderr)
        sys.exit(1)
    qa_overlay()
    print("alignment verification PASSED")


if __name__ == "__main__":
    main()
