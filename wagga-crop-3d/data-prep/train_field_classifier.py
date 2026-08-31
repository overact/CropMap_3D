"""Train a field-level fine crop classifier — ONLY runs when labels exist.

Enforces the goal section 10.4 acceptance gates and spatially blocked validation.
This build has no usable Australian labels for the AOI (0 within 30 km; see
docs/fine-label-search.md), so the script refuses to enable fine classes and
exits with a clear verdict unless labels are supplied.

Usage (future, when labels exist):
  train_field_classifier.py --labels path/to/labels.geojson --label-col crop_type
"""

from __future__ import annotations

import argparse
import json
import logging
from pathlib import Path

import numpy as np
import pandas as pd

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("train_fine")

WORK = Path(__file__).parent / "work"
REPORTS = Path(__file__).parent / "reports"

GATES = {
    "min_fields_per_class": 50,
    "macro_f1": 0.75,
    "major_class_recall": 0.65,
    "display_probability": 0.65,
}


def spatial_blocks(gdf, n_blocks: int = 4):
    """Assign spatial blocks by k-means on centroid coordinates (no pixel leaks)."""
    from sklearn.cluster import KMeans

    xy = np.c_[gdf.geometry.centroid.x, gdf.geometry.centroid.y]
    return KMeans(n_clusters=n_blocks, n_init=10, random_state=0).fit_predict(xy)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", required=True, help="GeoJSON with field polygons + crop_type labels")
    ap.add_argument("--label-col", default="crop_type")
    args = ap.parse_args()

    import geopandas as gpd
    from lightgbm import LGBMClassifier
    from sklearn.metrics import classification_report, confusion_matrix, f1_score, recall_score

    gdf = gpd.read_file(args.labels)
    feats = pd.read_parquet(WORK / "alphaearth_features.parquet")
    df = gdf.merge(feats, on="field_id", how="inner").dropna(subset=[args.label_col])
    counts = df[args.label_col].value_counts()
    log.info("labelled fields: %d, classes: %s", len(df), counts.to_dict())

    undersized = counts[counts < GATES["min_fields_per_class"]]
    if len(counts) < 2 or len(undersized):
        verdict = {
            "enabled": False,
            "reason": f"classes with < {GATES['min_fields_per_class']} fields: {undersized.to_dict()}",
            "label_counts": counts.to_dict(),
        }
        (REPORTS / "fine_verdict.json").write_text(json.dumps(verdict, indent=2))
        log.info("GATES FAILED: fine classes stay disabled (%s)", verdict["reason"])
        return

    df["block"] = spatial_blocks(df)
    feature_cols = [c for c in df.columns if c.endswith("_median")]
    X = df[feature_cols].to_numpy()
    y = df[args.label_col].to_numpy()
    blocks = df["block"].to_numpy()

    # leave-one-block-out
    y_pred = np.empty_like(y)
    proba = np.zeros(len(y))
    for b in np.unique(blocks):
        tr, te = blocks != b, blocks == b
        clf = LGBMClassifier(n_estimators=300, learning_rate=0.05, num_leaves=31, random_state=0)
        clf.fit(X[tr], y[tr])
        y_pred[te] = clf.predict(X[te])
        proba[te] = clf.predict_proba(X[te]).max(axis=1)

    macro = f1_score(y, y_pred, average="macro")
    recalls = recall_score(y, y_pred, average=None, labels=np.unique(y))
    min_recall = float(np.min(recalls))
    enabled = macro >= GATES["macro_f1"] and min_recall >= GATES["major_class_recall"] and proba.min() >= 0.5

    (REPORTS / "fine_verdict.json").write_text(json.dumps({
        "enabled": bool(enabled),
        "macro_f1": round(float(macro), 4),
        "min_class_recall": min_recall,
        "gates": GATES,
        "label_counts": counts.to_dict(),
        "spatial_blocks": int(len(np.unique(blocks))),
        "confusion_matrix": confusion_matrix(y, y_pred).tolist(),
        "report": classification_report(y, y_pred, output_dict=True),
    }, indent=2))
    log.info("macro-F1 %.3f min-recall %.3f -> enabled=%s", macro, min_recall, enabled)


if __name__ == "__main__":
    main()
