#!/usr/bin/env bash
# Full data-prep pipeline for wagga-crop-3d (goal section 11, reproducible order).
# Requires: python env from environment.yml + `earthengine authenticate` once.
set -euo pipefail
cd "$(dirname "$0")"
PY="${PY:-python}"

echo "== 1. preflight =="
$PY gee_preflight.py

echo "== 2. raw exports =="
$PY export_dtm.py
$PY export_s2_rgb.py
$PY export_worldcover_worldcereal.py

echo "== 3. DTM finalisation =="
# if a genuine official DTM was produced by export_dtm_official.py, prefer it;
# otherwise fall back to the clearly-marked hybrid
if [ -f work/dtm_official.tif ]; then
  $PY merge_official_dtm.py
  echo "dtm_final = official GA LiDAR + NSW stereo merge"
else
  $PY export_dtm_official.py || $PY export_dtm_fallback.py
fi

echo "== 4. classification + textures =="
$PY build_classification.py
$PY verify_alignment.py
$PY build_terrain_pyramid.py
$PY build_textures.py
$PY generate_reports.py

echo "== 5. fields / canopy / instances =="
$PY run_ftw_fields.py || true
$PY build_crop_instances.py
$PY build_canopy_patches.py
$PY build_instance_placements.py

echo "== 6. optional-track audits =="
$PY query_crop_labels.py

echo "done. products in ../public/data/wagga-2021/"
