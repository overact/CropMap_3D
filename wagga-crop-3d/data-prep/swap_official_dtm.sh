#!/usr/bin/env bash
# Swap in the official DTM (when available) and rebuild every derived product.
# Usage: PY=<python> ./swap_official_dtm.sh
set -euo pipefail
cd "$(dirname "$0")"
PY="${PY:-python}"

if [ ! -f work/dtm_official.tif ]; then
  echo "work/dtm_official.tif not present - keeping current dtm_final" >&2
  exit 1
fi

cp work/dtm_official.tif work/dtm_final.tif
$PY build_terrain_pyramid.py
$PY build_textures.py
$PY generate_reports.py
echo "official DTM swapped in; terrain pyramid + textures + reports rebuilt"
