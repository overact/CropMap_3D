"""Extract Google Satellite Embedding (AlphaEarth) 2021 field-level features.

Reads field/patch polygons (work/fields_or_patches.geojson), aggregates the 64
annual embedding bands (median + mean/std) per polygon, and writes
work/alphaearth_features.parquet. Features only — never labels (goal 5.6).

Used only by the optional fine-classifier experiment, which is currently NOT
enabled (docs/fine-classifier-experiment.md).
"""

from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

import ee

ee.Initialize()

sys.path.insert(0, str(Path(__file__).parent))
from configs.aoi import AOI_BBOX_EEPSG  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("alphaearth")

WORK = Path(__file__).parent / "work"
AOI = ee.Geometry.Rectangle(
    [AOI_BBOX_EEPSG["west"], AOI_BBOX_EEPSG["south"], AOI_BBOX_EEPSG["east"], AOI_BBOX_EEPSG["north"]],
    proj="EPSG:7855", evenOdd=False,
)
BANDS = [f"A{i:02d}" for i in range(64)]


def main() -> None:
    import geopandas as gpd
    import pandas as pd

    fields_path = WORK / "fields_or_patches.geojson"
    if not fields_path.exists():
        raise SystemExit("run build_crop_instances.py first (fields_or_patches.geojson missing)")

    emb = (ee.ImageCollection("GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL")
           .filterDate("2021-01-01", "2022-01-01").filterBounds(AOI).mosaic()
           .select(BANDS))

    gdf = gpd.read_file(fields_path)
    fc = ee.FeatureCollection(json.loads(gdf.to_json()))
    reduced = emb.reduceRegions(collection=fc, reducer=ee.Reducer.median().forEachBand(emb), scale=10)
    # median per band -> property names '<band>_median'
    feats = reduced.getInfo()["features"]
    rows = []
    for f in feats:
        props = f["properties"]
        rows.append({f"{b}_median": props.get(f"{b}_median") for b in BANDS} | {
            "field_id": props.get("field_id")})
    df = pd.DataFrame(rows)
    df.to_parquet(WORK / "alphaearth_features.parquet")
    log.info("wrote alphaearth_features.parquet for %d fields", len(df))


if __name__ == "__main__":
    main()
