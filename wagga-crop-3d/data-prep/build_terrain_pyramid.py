"""Build the lossless Uint16 quantised terrain pyramid (goal sections 12, 15).

Input : work/dtm_final.tif (5000x5000 float32, EPSG:7855, nodata=-9999)
Output: public/data/wagga-2021/terrain/
  overview40/block_r_c.bin.zlib   25 blocks, 40m grid, 126x126 vertices
  lod20/tile_r_c.bin.zlib         2500 tiles, 20m grid, 51x51 vertices
  lod10/tile_r_c.bin.zlib         10m grid, 101x101 vertices
  lod05/tile_r_c.bin.zlib          5m grid, 201x201 vertices
  terrain_manifest.json           per-tile quantisation offsets/scales + global metadata

elevation = encoded_uint16 * elevationScale + elevationOffset  (per tile)
Also writes global baseElevation (first-percentile rounded DOWN to 5m grid).
"""

from __future__ import annotations

import json
import logging
import sys
import zlib
from pathlib import Path

import numpy as np
import rasterio

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import AOI_BBOX_EEPSG, ORIGIN_E, ORIGIN_N  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("terrain_pyramid")

WORK = Path(__file__).parent / "work"
OUT = Path(__file__).parent.parent / "public" / "data" / "wagga-2021" / "terrain"

# (name, metres-per-vertex, vertices-per-axis)
LEVELS = [("overview40", 40.0, 126), ("lod20", 20.0, 51), ("lod10", 10.0, 101), ("lod05", 5.0, 201)]
TILE_SIZE_M = 1000.0  # lod tiles are 1 km; overview blocks are 5 km


def sample_grid(dem: np.ndarray, transform: rasterio.Affine, res: float, n: int, x0: float, y0: float, step_m: float) -> np.ndarray:
    """Sample dem (aligned 5m grid) at (n x n) vertices for a tile with top-left (x0, y0).

    Vertices are at edges: vertex (i, j) = (x0 + j*step, y0 - i*step).
    Uses exact grid-index mapping (the DEM transform is aligned to the AOI).
    """
    inv = ~transform
    cols_f, rows_f = rasterio.transform.xy(transform, None, None)  # not used; compute manually
    del cols_f, rows_f
    a, _, c, _, e, f = transform[:6]
    xs = x0 + np.arange(n) * step_m
    ys = y0 - np.arange(n) * step_m
    col = np.floor((xs - c) / a).astype(int)
    row = np.floor((ys - f) / e).astype(int)  # e is negative; (ys-f) negative -> row positive
    col = np.clip(col, 0, dem.shape[1] - 1)
    row = np.clip(row, 0, dem.shape[0] - 1)
    rr, cc = np.meshgrid(row, col, indexing="ij")
    return dem[rr, cc]


def encode(tile: np.ndarray, nodata: float) -> tuple[bytes, dict]:
    """Quantise to uint16 and pack with row-delta + byte shuffle before zlib.

    Format ("delta-shuffle"):
      1. row 0 is stored as-is; row i stores (row i - row i-1) mod 65536
         per column (row-major);
      2. all low bytes of the uint16 deltas, then all high bytes;
      3. zlib-compressed.
    Decoder: src/terrain/tileDecode.ts decodeDeltaShuffle().
    """
    valid = tile != nodata
    if valid.any():
        vmin = float(tile[valid].min())
        vmax = float(tile[valid].max())
    else:
        vmin, vmax = 0.0, 1.0
    scale = (vmax - vmin) / 65535.0 if vmax > vmin else 1.0
    enc = np.zeros(tile.shape, dtype=np.uint16)
    enc[valid] = np.round((tile[valid] - vmin) / scale).astype(np.uint16)
    enc32 = enc.astype(np.int32)
    delta = np.empty_like(enc32)
    delta[0] = enc32[0]
    delta[1:] = enc32[1:] - enc32[:-1]
    d16 = (delta & 0xFFFF).astype("<u2")
    raw = d16.tobytes()
    shuffled = raw[0::2] + raw[1::2]
    meta = {
        "elevationOffset": round(vmin, 3),
        "elevationScale": float(f"{scale:.6g}"),
        "nodata": nodata,
        "encoding": "delta-shuffle",
    }
    return zlib.compress(shuffled), meta


def main() -> None:
    src = WORK / "dtm_final.tif"
    with rasterio.open(src) as ds:
        dem = ds.read(1)
        transform = ds.transform
    valid = dem != -9999
    if valid.mean() < 0.5:
        raise SystemExit(f"dtm_final.tif only {valid.mean():.0%} valid - aborting (need a filled DTM)")
    log.info("DTM loaded: %.1f%% valid", 100 * valid.mean())

    # base elevation: 1st percentile rounded DOWN to a multiple of 5
    p1 = float(np.percentile(dem[valid], 1))
    base_elev = float(np.floor(p1 / 5.0) * 5.0)
    # Mesh-space contract (docs/data-formats.md): localY = elevation - baseElevation.
    # Tiles store LOCAL heights; viewers add baseElevation for AHD values.
    dem = np.where(valid, dem - base_elev, dem)

    manifest: dict = {
        "aoi": {**AOI_BBOX_EEPSG, "crs": "EPSG:7855"},
        "origin": {"easting": ORIGIN_E, "northing": ORIGIN_N},
        "baseElevation": base_elev,
        "firstPercentileElevation": round(p1, 2),
        "source": json.loads((WORK / "dtm_provenance.json").read_text()) if (WORK / "dtm_provenance.json").exists() else "unknown",
        "levels": {},
        "overview": {},
        "lodTiles": {},
    }

    for name, res, n in LEVELS:
        (OUT / name).mkdir(parents=True, exist_ok=True)
        level_step = TILE_SIZE_M if name.startswith("lod") else 5000.0
        count_r = int(round(25000 / level_step))
        entries = {}
        for r in range(count_r):
            for c in range(count_r):
                x0 = AOI_BBOX_EEPSG["west"] + c * level_step
                y0 = AOI_BBOX_EEPSG["north"] - r * level_step
                grid = sample_grid(dem, transform, res, n, x0, y0, level_step / (n - 1))
                blob, meta = encode(grid, -9999)
                fname = (f"block_{r}_{c}" if name == "overview40" else f"tile_{r}_{c}") + ".bin.zlib"
                (OUT / name / fname).write_bytes(blob)
                entries[fname] = meta
        manifest["levels"][name] = {"res": res, "vertices": n, "tiles": f"{count_r}x{count_r}", "tileSizeM": level_step}
        if name == "overview40":
            manifest["overview"] = entries
        else:
            manifest["lodTiles"][name] = entries
        log.info("%s: %d tiles written", name, count_r * count_r)

    (OUT / "terrain_manifest.json").write_text(json.dumps(manifest))
    log.info("wrote terrain_manifest.json (baseElevation=%s)", base_elev)


if __name__ == "__main__":
    main()
