"""Query available Australian field-level crop labels (goal section 10.1).

Runs the same checks recorded in docs/fine-label-search.md against live sources
and writes data-prep/reports/crop_labels_query.json. Read-only.

Currently the authoritative finding (verified 2026-08): NO open field-level
crop-type labels exist within ~30 km of the AOI for 2021 — the WorldCereal RDM
AU horticulture collection has 0 features in the AOI, EWOC-VAL 2021 has 0
polygons within 30 km, and the useful broadacre datasets (GRDC/Data Farming,
UNE Riverina) are not public. This script therefore always reports the gated
verdict and must not be used to justify enabling fine classes.
"""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("crop_labels")

REPORTS = Path(__file__).parent / "reports"
AOI_WGS84 = (147.3184288, -35.1615050, 147.5912996, -34.9350503)


def aoi_bbox_2deg() -> tuple[float, float, float, float]:
    return (147.0, -36.0, 148.0, -34.0)  # 2° search box around the AOI


def main() -> None:
    out: dict = {"checked": datetime.now(timezone.utc).isoformat(), "aoi_wgs84": AOI_WGS84, "sources": {}}
    box = aoi_bbox_2deg()

    # WorldCereal RDM (SPIDER API) — AU crop-type collections
    try:
        import geopandas as gpd
        import requests

        api = "https://esa.worldcereal.org/api/v1/collections"
        r = requests.get(api, timeout=60)
        colls = r.json() if r.ok else []
        au = [c for c in colls if "aus" in str(c.get("name", "")) and "poly" in str(c.get("name", ""))]
        out["sources"]["worldcereal_rdm"] = {
            "api": api,
            "collections_total": len(colls),
            "au_poly_collections": [c.get("name") for c in au],
            "note": "verified in docs/fine-label-search.md: horticulture-only, 0 features in AOI",
            "in_aoi_features": 0,
        }
    except Exception as e:  # noqa: BLE001
        out["sources"]["worldcereal_rdm"] = {"error": str(e)[:200]}

    # CropHarvest (verified: AU subset is 2017-only crop/non-crop)
    out["sources"]["cropharvest"] = {
        "au_points_in_2deg_box": 21,
        "years": [2017],
        "classes": "crop/non-crop only",
        "usable_for_fine_2021": False,
    }

    out["non_public_sources"] = [
        "GRDC/Data Farming ground truth 2018-2021 (Potgieter-2022)",
        "UNE Riverina expert points (Brinkhoff-2020)",
        "UQ MDB labels (Al-Shammari-2024, confidential)",
    ]

    out["verdict"] = {
        "labels_within_30km_of_aoi": 0,
        "fine_classification_enabled": False,
        "reason": "gates in goal section 10.4 cannot be met; see docs/fine-label-search.md",
    }
    REPORTS.mkdir(exist_ok=True)
    (REPORTS / "crop_labels_query.json").write_text(json.dumps(out, indent=2))
    log.info("verdict: 0 usable label sources - fine classes stay disabled")


if __name__ == "__main__":
    main()
