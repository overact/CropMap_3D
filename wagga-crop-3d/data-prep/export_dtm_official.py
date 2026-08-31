#!/usr/bin/env python3
"""
export_dtm_official.py — Download the official high-resolution DEM for the
Wagga Wagga (NE) AOI from Australian government services, programmatically.

AOI (default): west=529000 south=6109000 east=554000 north=6134000 (EPSG:7855,
GDA2020 / MGA zone 55), ~25 km x 25 km rural area NE of Wagga Wagga NSW.

Sources (verified 2026-08, see docs/dtm-official-source.md):

  elvis  NSW/GA ELVIS tile download API (1m / 2m / 5m LiDAR-derived DEM tiles).
         https://api.elevation.fsdf.org.au/elevation/downloadables?polygon=WKT
         Returns per-tile presigned S3 file_url entries (Requester Pays buckets
         'nsw-elvis' / 'nsw-spatial-services-elvis'). Tiles arrive doubly-zipped.
         NOTE: as of 2026-08 this endpoint returns HTTP 500 for every polygon
         (server-side outage) while /elevation/identify still works. The code
         path is implemented and will work once the endpoint is fixed, or if
         GA restores the legacy FME endpoint ReturnDownloadables.fmw.

  nsw5m  NSW Spatial Services 'NSW_5M_Elevation' ArcGIS ImageServer
         https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer
         Full state-wide 5 m elevation derived from stereo imagery (NOT LiDAR).
         The service is native EPSG:3857 (Web Mercator) and MISREPROJECTS
         on-the-fly requests in other CRS (verified: content labelled 7855 is
         stretched/displaced, ~53 m MAE vs official spot heights). This script
         therefore requests native 3857 tiles and reprojects client-side,
         which validates at ~1.4 m MAE. License: (c) State of New South Wales
         (DFSI/Spatial Services), CC BY 4.0.

  ga5m   Geoscience Australia 'DEM of Australia derived from LiDAR 5m grid'
         WCS: https://services.ga.gov.au/gis/services/DEM_LiDAR_5m_2025/MapServer/WCSServer
         Genuine LiDAR-derived bare-earth 5 m DEM (236 surveys, 2001-2015),
         native EPSG:4283. Covers only the SOUTHERN ~40% of the AOI (verified;
         voids are encoded as 0.0 and are masked to nodata). CC BY 4.0.

  auto   (default) Try ELVIS first; on failure write BOTH verified products:
           - <out>       full-AOI 5 m DEM from NSW ImageServer  (complete cover)
           - <out ga5m>  southern-AOI 5 m LiDAR DEM from GA WCS  (partial cover)

Outputs are written in EPSG:7855 at 5 m (ELVIS 1 m reprojected if selected).
A sidecar JSON records source, tiles, license, acquisition dates, coverage %.

Usage examples:
  python export_dtm_official.py --subset-km 2            # quick 2 km test
  python export_dtm_official.py                          # full 25 km box, auto
  python export_dtm_official.py --source nsw5m
  python export_dtm_official.py --source ga5m
"""

from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import math
import sys
import tempfile
import zipfile
from pathlib import Path

import numpy as np
import requests
import rasterio
from rasterio.crs import CRS
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject
from rasterio.merge import merge as rio_merge

# --------------------------------------------------------------------------- #
# Constants
# --------------------------------------------------------------------------- #

AOI_7855 = (529000.0, 6109000.0, 554000.0, 6134000.0)  # W, S, E, N
TARGET_EPSG = 7855
RES_M = 5.0

NSW_IMAGESERVER = ("https://maps.six.nsw.gov.au/arcgis/rest/services/"
                   "public/NSW_5M_Elevation/ImageServer")
GA_WCS = ("https://services.ga.gov.au/gis/services/DEM_LiDAR_5m_2025/"
          "MapServer/WCSServer")
ELVIS_API = "https://api.elevation.fsdf.org.au/elevation/downloadables"

BROWSER_HEADERS = {
    "User-Agent": ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                   "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"),
    "Accept": "application/json, text/plain, */*",
    "Origin": "https://elevation.fsdf.org.au",
    "Referer": "https://elevation.fsdf.org.au/",
}

LICENSES = {
    "nsw5m": ("(c) State of New South Wales (NSW Department of Finance, "
              "Services and Innovation / Spatial Services), CC BY 4.0 "
              "(service copyrightText: 'DFSI 2019')."),
    "ga5m": ("(c) Commonwealth of Australia (Geoscience Australia), "
             "Digital Elevation Model of Australia derived from LiDAR "
             "5m grid, CC BY 4.0."),
    "elvis": ("Per-dataset license returned by the ELVIS API (typically "
              "CC BY 4.0, (c) State of New South Wales / Commonwealth of "
              "Australia). Recorded per tile in metadata."),
}

# GA WCS native resolution in degrees (from DescribeCoverage / lidar2map)
GA_NATIVE_DEG_X = 5.5063478185957097e-05
GA_NATIVE_DEG_Y = 5.16012325277870332e-05
GA_MAX_WH = 2000          # WCS image size guard
GA_TILE_KM = 10           # WCS tile size

NSW_MAX_PX = 2000         # server render time blows up beyond this
NSW_TILE_KM = NSW_MAX_PX * RES_M / 1000.0  # 10 km
NSW_EXPORT_TIMEOUT = 600  # large exports render slowly server-side
NSW_RETRIES = 2

TIMEOUT = 180


def log(msg: str) -> None:
    print(f"[{dt.datetime.now():%H:%M:%S}] {msg}", flush=True)


# --------------------------------------------------------------------------- #
# Geometry helpers
# --------------------------------------------------------------------------- #

def aoi_to_gda94(w, s, e, n):
    """EPSG:7855 bbox -> (lon0, lat0, lon1, lat1) in EPSG:4283/4326 degrees."""
    from pyproj import Transformer
    t = Transformer.from_crs(f"EPSG:{TARGET_EPSG}", "EPSG:4326", always_xy=True)
    lon0, lat0 = t.transform(w, s)
    lon1, lat1 = t.transform(e, n)
    return lon0, lat0, lon1, lat1


def aoi_wkt(lon0, lat0, lon1, lat1) -> str:
    return (f"POLYGON(({lon0:.6f} {lat0:.6f},{lon0:.6f} {lat1:.6f},"
            f"{lon1:.6f} {lat1:.6f},{lon1:.6f} {lat0:.6f},"
            f"{lon0:.6f} {lat0:.6f}))")


# --------------------------------------------------------------------------- #
# Source: ELVIS (NSW/GA LiDAR DEM tiles, presigned S3)
# --------------------------------------------------------------------------- #

def elvis_fetch_downloadables(w, s, e, n) -> list[dict]:
    """Query the ELVIS downloadables API; return flat list of tile entries."""
    lon0, lat0, lon1, lat1 = aoi_to_gda94(w, s, e, n)
    params = {"polygon": aoi_wkt(lon0, lat0, lon1, lat1), "metadata": "false"}
    log(f"ELVIS: GET {ELVIS_API} polygon={params['polygon'][:60]}...")
    r = requests.get(ELVIS_API, params=params, headers=BROWSER_HEADERS,
                     timeout=TIMEOUT)
    if r.status_code != 200:
        raise RuntimeError(
            f"ELVIS downloadables API returned HTTP {r.status_code}: "
            f"{r.text[:200]!r}. (Verified broken server-side as of 2026-08; "
            "use --source nsw5m/ga5m or the ELVIS web UI, see docs.)")
    data = r.json()
    tiles = []
    for src in data.get("available_data", []):
        source = src.get("source") or "ELVIS"
        for product, by_res in (src.get("downloadables") or {}).items():
            if product != "DEMs" or not by_res:
                continue
            for res, items in by_res.items():
                for it in items or []:
                    tiles.append({
                        "source": source,
                        "resolution": res,
                        "file_name": it.get("file_name", ""),
                        "file_url": it.get("file_url", ""),
                        "file_size": it.get("file_size"),
                        "file_last_modified": it.get("file_last_modified"),
                        "index_poly_name": it.get("index_poly_name", ""),
                        "bbox": it.get("bbox", ""),
                        "metadata_id": it.get("metadata_id", ""),
                        "license": it.get("license", ""),
                    })
    return tiles


def elvis_download_tiles(tiles: list[dict], workdir: Path) -> list[Path]:
    """Download doubly-zipped ELVIS tiles, unzip, return paths to inner TIFFs."""
    tifs: list[Path] = []
    session = requests.Session()
    session.headers.update(BROWSER_HEADERS)
    for i, t in enumerate(tiles, 1):
        url = t["file_url"]
        if not url:
            log(f"  tile {i}/{len(tiles)}: no file_url, skipped")
            continue
        log(f"  tile {i}/{len(tiles)}: {t['file_name']} "
            f"({t.get('file_size') or '?'} bytes)")
        r = session.get(url, stream=True, timeout=TIMEOUT)
        r.raise_for_status()
        outer = workdir / t["file_name"]
        with open(outer, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)
        with zipfile.ZipFile(outer) as z1:
            for name in z1.namelist():
                if not name.lower().endswith(".zip"):
                    continue
                inner_bytes = z1.read(name)
                with zipfile.ZipFile(io.BytesIO(inner_bytes)) as z2:
                    for n2 in z2.namelist():
                        if n2.lower().endswith((".tif", ".tiff")):
                            out = workdir / Path(n2).name
                            out.write_bytes(z2.read(n2))
                            tifs.append(out)
    return tifs


def run_elvis(w, s, e, n, out_tif, meta, resolution_pref=("1 Metre", "5 Metre")):
    tiles = elvis_fetch_downloadables(w, s, e, n)
    dems = [t for t in tiles
            if t["resolution"] in resolution_pref and t["file_url"]]
    if not dems:
        raise RuntimeError("ELVIS returned no DEM tiles for the AOI")
    log(f"ELVIS: {len(dems)} DEM tile(s) selected "
        f"({', '.join(sorted({t['resolution'] for t in dems}))})")
    with tempfile.TemporaryDirectory(prefix="elvis_") as td:
        tifs = elvis_download_tiles(dems, Path(td))
        if not tifs:
            raise RuntimeError("ELVIS: no TIFFs extracted from downloads")
        meta.update(elvis_tiles=dems)
        mosaic_to_7855(tifs, w, s, e, n, out_tif, RES_M)


# --------------------------------------------------------------------------- #
# Source: NSW 5m ImageServer (stereo photogrammetry, full state cover)
# --------------------------------------------------------------------------- #

def nsw_export_tile_3857(mx0, my0, mx1, my1):
    """Export a tile in the service's NATIVE EPSG:3857 grid.

    IMPORTANT: this ImageServer mishandles on-the-fly reprojection — with
    bboxSR/imageSR=7855 it returns AOI content labelled with a stretched
    geotransform (verified ~1.5 km misalignment vs official spot heights,
    MAE 53 m). Requesting the native 3857 grid and reprojecting client-side
    is accurate (MAE ~1.4 m). """
    px_w = max(1, min(NSW_MAX_PX, round((mx1 - mx0) / 5.0)))
    px_h = max(1, min(NSW_MAX_PX, round((my1 - my0) / 5.0)))
    params = {
        "bbox": f"{mx0},{my0},{mx1},{my1}",
        "bboxSR": 3857,
        "imageSR": 3857,
        "size": f"{px_w},{px_h}",
        "format": "tiff",
        "pixelType": "F32",
        "f": "image",
    }
    r = requests.get(f"{NSW_IMAGESERVER}/exportImage", params=params,
                     timeout=NSW_EXPORT_TIMEOUT)
    r.raise_for_status()
    if r.content[:4] not in (b"II*\x00", b"MM\x00*"):
        raise RuntimeError(f"NSW exportImage returned non-TIFF "
                           f"({r.headers.get('Content-Type')}): {r.text[:200]}")
    return rasterio.open(io.BytesIO(r.content))


def run_nsw5m(w, s, e, n, out_tif, meta, tmpdir: Path | None = None):
    log("NSW5M: exporting NSW_5M_Elevation ImageServer tiles (native EPSG:3857)")
    svc = requests.get(NSW_IMAGESERVER, params={"f": "json"},
                       timeout=TIMEOUT).json()
    meta.update(nsw_service={
        "url": NSW_IMAGESERVER,
        "description": svc.get("description"),
        "copyrightText": svc.get("copyrightText"),
        "pixelSize": [svc.get("pixelSizeX"), svc.get("pixelSizeY")],
        "heightModelInfo": svc.get("heightModelInfo"),
        "native_crs": "EPSG:3857 (request strategy: native-grid tiles + "
                      "client-side reprojection to EPSG:7855)",
    })
    from pyproj import Transformer
    t = Transformer.from_crs(f"EPSG:{TARGET_EPSG}", "EPSG:3857", always_xy=True)
    # pad the 3857 request extent so the 3857->7855 rotation leaves no
    # nodata slivers at the AOI edges (output is clipped to the AOI bbox)
    pad = 150.0
    mw0, mn0 = t.transform(w, s)
    mw1, mn1 = t.transform(e, n)
    mw0 -= pad; mn0 -= pad; mw1 += pad; mn1 += pad
    tile_m = NSW_TILE_KM * 1000  # 10 km in 3857 units -> 2000 px at 5 m
    tile_paths: list[Path] = []
    tmp = Path(tempfile.mkdtemp(prefix="nsw5m_")) if tmpdir is None else Path(tmpdir)
    y = mn0
    ny = nx = 0
    while y < mn1 - 0.5:
        y2 = min(y + tile_m, mn1)
        x = mw0
        while x < mw1 - 0.5:
            x2 = min(x + tile_m, mw1)
            log(f"  tile ({nx},{ny}): 3857 {x:.0f},{y:.0f} -> {x2:.0f},{y2:.0f}")
            got = False
            for attempt in range(1 + NSW_RETRIES):
                try:
                    ds = nsw_export_tile_3857(x, y, x2, y2)
                    prof = ds.profile.copy()
                    prof.update(driver="GTiff", compress="deflate")
                    out = tmp / f"tile_{nx}_{ny}.tif"
                    with rasterio.open(out, "w", **prof) as dst:
                        dst.write(ds.read(1), 1)
                    ds.close()
                    tile_paths.append(out)
                    got = True
                    break
                except Exception as exc:  # noqa: BLE001
                    log(f"    attempt {attempt + 1} failed: {exc}")
            if not got:
                raise RuntimeError(f"NSW tile ({nx},{ny}) failed after "
                                   f"{1 + NSW_RETRIES} attempts")
            x = x2
            nx += 1
        y = y2
        ny += 1
        nx = 0
    log(f"NSW5M: {len(tile_paths)} tile(s); merging + reprojecting to "
        f"EPSG:{TARGET_EPSG}")
    mosaic_to_7855(tile_paths, w, s, e, n, out_tif, RES_M)
    with rasterio.open(out_tif) as ds:
        arr = ds.read(1)
        valid = float((arr != -9999.0).mean()) if ds.nodata is not None \
            else float(np.isfinite(arr).mean())
    log(f"NSW5M: valid fraction {valid:.4f}")
    meta.update(nsw_valid_fraction=round(valid, 4),
                nsw_tile_count=len(tile_paths),
                nsw_request_strategy="native EPSG:3857 tiles, client-side "
                                     "reproject (7855 requests mislabelled)")


# --------------------------------------------------------------------------- #
# Source: GA 5m LiDAR WCS (partial AOI cover)
# --------------------------------------------------------------------------- #

def ga_getcoverage(lon0, lat0, lon1, lat1) -> np.ndarray | None:
    w = max(1, min(GA_MAX_WH, round((lon1 - lon0) / GA_NATIVE_DEG_X)))
    h = max(1, min(GA_MAX_WH, round((lat1 - lat0) / GA_NATIVE_DEG_Y)))
    params = {
        "SERVICE": "WCS", "VERSION": "1.0.0", "REQUEST": "GetCoverage",
        "COVERAGE": "1", "CRS": "EPSG:4283",
        "BBOX": f"{lon0},{lat0},{lon1},{lat1}",
        "WIDTH": w, "HEIGHT": h, "FORMAT": "GeoTIFF",
    }
    r = requests.get(GA_WCS, params=params, timeout=TIMEOUT)
    if r.status_code != 200:
        log(f"  GA tile HTTP {r.status_code}, skipped")
        return None
    if r.content[:4] not in (b"II*\x00", b"MM\x00*"):
        return None
    with rasterio.open(io.BytesIO(r.content)) as ds:
        return ds.read(1).astype("float32"), ds.profile.copy()


def run_ga5m(w, s, e, n, out_tif, meta, out_epsg=TARGET_EPSG):
    """Download GA 5m LiDAR DEM tiles over the AOI, mask voids (0.0),
    merge and reproject to EPSG:7855 at 5 m. Writes only where data exists;
    caller records the coverage fraction."""
    log("GA5M: querying GA DEM_LiDAR_5m_2025 WCS in EPSG:4283")
    lon0, lat0, lon1, lat1 = aoi_to_gda94(w, s, e, n)
    step = GA_TILE_KM / 111.32  # ~10km in degrees latitude
    tiles, src_profiles = [], []
    lat = lat0
    while lat < lat1:
        lat_hi = min(lat + step, lat1)
        lon = lon0
        while lon < lon1:
            lon_hi = min(lon + step / math.cos(math.radians((lat + lat_hi) / 2)),
                         lon1)
            got = ga_getcoverage(lon, lat, lon_hi, lat_hi)
            if got is not None:
                arr, prof = got
                arr[arr == 0.0] = np.nan  # GA voids are encoded as 0.0
                tiles.append(arr)
                src_profiles.append(prof)
            lon = lon_hi
        lat = lat_hi
    log(f"GA5M: {len(tiles)} tile(s) fetched, merging")
    if not tiles:
        raise RuntimeError("GA WCS returned no tiles for the AOI")
    # merge in 4283 using the first tile profile as template
    # (simple approach: reproject each tile straight into the target grid)
    full_h = int(round((n - s) / RES_M))
    full_w = int(round((e - w) / RES_M))
    mosaic = np.full((full_h, full_w), np.nan, dtype="float32")
    buf = np.full((full_h, full_w), np.nan, dtype="float32")
    dst_transform = from_bounds(w, s, e, n, full_w, full_h)
    for arr, prof in zip(tiles, src_profiles):
        hgt, wid = arr.shape
        src_transform = rasterio.Affine.from_gdal(*prof["transform"][:6]) \
            if isinstance(prof["transform"], (list, tuple)) else prof["transform"]
        buf.fill(np.nan)
        reproject(
            source=arr,
            destination=buf,
            src_transform=src_transform,
            src_crs=CRS.from_epsg(4283),
            dst_transform=dst_transform,
            dst_crs=CRS.from_epsg(out_epsg),
            src_nodata=np.nan,
            dst_nodata=np.nan,
            resampling=Resampling.bilinear,
        )
        # nan-aware combine (reproject would otherwise wipe earlier tiles)
        np.fmax(mosaic, buf, out=mosaic)
    valid = float(np.isfinite(mosaic).mean())
    log(f"GA5M: merged into EPSG:{out_epsg} {full_w}x{full_h}, "
        f"valid (LiDAR-covered) fraction {valid:.4f}")
    write_7855(mosaic, w, s, e, n, out_tif, nodata=-9999.0)
    meta.update(ga_valid_fraction=round(valid, 4), ga_tile_count=len(tiles),
                ga_note=("Coverage is partial: GA's merged LiDAR surveys "
                         "cover only the southern part of this AOI "
                         "(northern half is nodata)."))


# --------------------------------------------------------------------------- #
# Output helpers
# --------------------------------------------------------------------------- #

def write_7855(array, w, s, e, n, out_tif: Path, nodata=None):
    h, wd = array.shape
    transform = from_bounds(w, s, e, n, wd, h)
    profile = {
        "driver": "GTiff", "height": h, "width": wd, "count": 1,
        "dtype": "float32", "crs": CRS.from_epsg(TARGET_EPSG),
        "transform": transform, "compress": "deflate", "predictor": 3,
        "tiled": True, "blockxsize": 512, "blockysize": 512,
    }
    if nodata is not None:
        profile["nodata"] = nodata
    out_tif.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_tif.with_suffix(".tif.part")
    with rasterio.open(tmp, "w", **profile) as dst:
        data = array if nodata is None else np.where(np.isnan(array), nodata,
                                                     array)
        dst.write(data.astype("float32"), 1)
    tmp.replace(out_tif)
    log(f"wrote {out_tif} ({out_tif.stat().st_size/1e6:.1f} MB)")


def mosaic_to_7855(tif_paths, w, s, e, n, out_tif, res_m):
    """Mosaic arbitrary-CRS DEM tiles and reproject into the AOI grid."""
    full_h = int(round((n - s) / res_m))
    full_w = int(round((e - w) / res_m))
    mosaic = np.full((full_h, full_w), np.nan, dtype="float32")
    buf = np.full((full_h, full_w), np.nan, dtype="float32")
    dst_transform = from_bounds(w, s, e, n, full_w, full_h)
    for p in tif_paths:
        with rasterio.open(p) as src:
            band = src.read(1).astype("float32")
            if src.nodata is not None:
                band[band == src.nodata] = np.nan
            buf.fill(np.nan)
            reproject(source=band, destination=buf,
                      src_transform=src.transform, src_crs=src.crs,
                      dst_transform=dst_transform,
                      dst_crs=CRS.from_epsg(TARGET_EPSG),
                      src_nodata=np.nan, dst_nodata=np.nan,
                      resampling=Resampling.bilinear)
            np.fmax(mosaic, buf, out=mosaic)
    write_7855(mosaic, w, s, e, n, out_tif, nodata=-9999.0)


# --------------------------------------------------------------------------- #
# Context: ELVIS identify (project footprints) for provenance
# --------------------------------------------------------------------------- #

def elvis_identify_projects(w, s, e, n) -> list[dict]:
    """Ask the ELVIS identify endpoint which LiDAR projects cover AOI corners
    + centre. Returns list of {point, projects:[...]}."""
    lon0, lat0, lon1, lat1 = aoi_to_gda94(w, s, e, n)
    pts = {
        "centre": ((lon0 + lon1) / 2, (lat0 + lat1) / 2),
        "north": ((lon0 + lon1) / 2, lat1 - 0.002),
        "south": ((lon0 + lon1) / 2, lat0 + 0.002),
    }
    out = []
    for name, (lon, lat) in pts.items():
        try:
            r = requests.get(
                "https://api.elevation.fsdf.org.au/elevation/identify",
                params={"latitude": f"{lat:.6f}", "longitude": f"{lon:.6f}"},
                headers=BROWSER_HEADERS, timeout=TIMEOUT)
            if r.status_code == 200:
                projects = [f.get("properties", {})
                            for f in r.json().get("features", [])]
                out.append({"point": name, "lat": round(lat, 6),
                            "lon": round(lon, 6), "projects": projects})
        except Exception as exc:  # noqa: BLE001
            log(f"  identify {name}: {exc}")
    return out


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #

def main() -> int:
    global TARGET_EPSG
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--west", type=float, default=AOI_7855[0])
    ap.add_argument("--south", type=float, default=AOI_7855[1])
    ap.add_argument("--east", type=float, default=AOI_7855[2])
    ap.add_argument("--north", type=float, default=AOI_7855[3])
    ap.add_argument("--epsg", type=int, default=TARGET_EPSG,
                    help="AOI CRS (default 7855; output always reprojected "
                         "to this CRS)")
    ap.add_argument("--source", choices=["auto", "elvis", "nsw5m", "ga5m"],
                    default="auto")
    ap.add_argument("--out", type=Path,
                    default=Path(__file__).parent / "work" / "dtm_official.tif")
    ap.add_argument("--metadata", type=Path,
                    default=Path(__file__).parent / "work" /
                            "dtm_official_metadata.json")
    ap.add_argument("--subset-km", type=float, default=None,
                    help="Download only a square subset of this size (km) "
                         "centred on the AOI, for testing")
    args = ap.parse_args()

    w, s, e, n = args.west, args.south, args.east, args.north
    if args.subset_km:
        cx, cy = (w + e) / 2, (s + n) / 2
        half = args.subset_km * 1000 / 2
        w, s, e, n = cx - half, cy - half, cx + half, cy + half

    TARGET_EPSG = args.epsg

    meta = {
        "generated_utc": dt.datetime.now(dt.UTC).isoformat(),
        "aoi_epsg": args.epsg,
        "aoi_bbox": {"west": w, "south": s, "east": e, "north": n},
        "output_crs": f"EPSG:{TARGET_EPSG}",
        "resolution_m": RES_M,
        "source_selected": args.source,
        "notes": [],
    }

    log(f"AOI (EPSG:{TARGET_EPSG}): W={w:.0f} S={s:.0f} E={e:.0f} N={n:.0f} "
        f"({(e-w)/1000:.1f} x {(n-s)/1000:.1f} km)")
    meta["elvis_projects_identified"] = elvis_identify_projects(w, s, e, n)

    outcomes = {}
    if args.source in ("elvis", "auto"):
        try:
            run_elvis(w, s, e, n, args.out, meta)
            outcomes["elvis"] = "ok"
        except Exception as exc:  # noqa: BLE001
            log(f"ELVIS path failed: {exc}")
            outcomes["elvis"] = f"failed: {exc}"
            meta["notes"].append(f"ELVIS attempt failed: {exc}")
            if args.source == "elvis":
                meta["outcomes"] = outcomes
                args.metadata.write_text(json.dumps(meta, indent=2,
                                                    default=str))
                return 2

    if args.source in ("nsw5m", "auto") and outcomes.get("elvis") != "ok":
        try:
            run_nsw5m(w, s, e, n, args.out, meta)
            outcomes["nsw5m"] = "ok"
        except Exception as exc:  # noqa: BLE001
            log(f"NSW5M path failed: {exc}")
            outcomes["nsw5m"] = f"failed: {exc}"

    if args.source in ("ga5m", "auto"):
        ga_out = args.out.with_name(args.out.stem + "_ga_lidar5m_partial.tif")
        try:
            run_ga5m(w, s, e, n, ga_out, meta)
            outcomes["ga5m"] = "ok"
            meta["ga_partial_output"] = str(ga_out)
        except Exception as exc:  # noqa: BLE001
            log(f"GA5M path failed: {exc}")
            outcomes["ga5m"] = f"failed: {exc}"

    meta["outcomes"] = outcomes
    meta["licenses"] = {k: v for k, v in LICENSES.items()
                        if k in outcomes and outcomes[k] == "ok"}
    meta["endpoints"] = {
        "elvis_downloadables": ELVIS_API,
        "elvis_identify": "https://api.elevation.fsdf.org.au/elevation/identify",
        "nsw_imageserver": NSW_IMAGESERVER,
        "ga_wcs": GA_WCS,
    }
    args.metadata.parent.mkdir(parents=True, exist_ok=True)
    args.metadata.write_text(json.dumps(meta, indent=2, default=str))
    log(f"wrote metadata {args.metadata}")

    ok = any(v == "ok" for v in outcomes.values())
    log("DONE " + ("; ".join(f"{k}={v}" for k, v in outcomes.items())))
    return 0 if ok else 2


if __name__ == "__main__":
    sys.exit(main())
