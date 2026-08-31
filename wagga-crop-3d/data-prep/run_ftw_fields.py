"""FTW field-boundary workflow wrapper (goal sections 5.5, 11, D).

Attempts the Fields of the World pipeline for the AOI at year 2021 when the
`ftw` CLI is installed; otherwise records the honest failure and the fallback
(classification patches via build_crop_instances.py).

Usage:
  run_ftw_fields.py             # try FTW; on failure explain fallback
  run_ftw_fields.py --skip     # record fallback decision without attempting
"""

from __future__ import annotations

import argparse
import json
import logging
import shutil
import subprocess
from pathlib import Path

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("run_ftw")

WORK = Path(__file__).parent / "work"
REPORTS = Path(__file__).parent / "reports"
BBOX = "147.3184288,-35.1615050,147.5912996,-34.9350503"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--skip", action="store_true", help="record fallback decision only")
    args = ap.parse_args()

    result: dict = {"bbox": BBOX, "year": 2021, "device": "cpu"}

    if args.skip:
        result.update({"attempted": False, "reason": "skipped by operator"})
    else:
        ftw = shutil.which("ftw")
        if ftw is None:
            result.update({
                "attempted": True, "success": False,
                "reason": "ftw CLI not installed; see docs/ftw-attempt.md for the full attempt log",
            })
        else:
            try:
                subprocess.run([ftw, "inference", "download", "--bbox", BBOX, "--year", "2021"],
                               check=True, cwd=WORK, timeout=2400)
                subprocess.run([ftw, "inference", "run", "--bbox", BBOX, "--model", "cpu"],
                               check=True, cwd=WORK, timeout=3600)
                out = WORK / "inference" / "2021" / "00" / "masks.geojson"
                if out.exists():
                    (WORK / "ftw_fields.geojson").write_text(out.read_text())
                    result.update({"attempted": True, "success": True, "output": str(out)})
                else:
                    result.update({"attempted": True, "success": False,
                                   "reason": f"expected output {out} not produced"})
            except (subprocess.SubprocessError, OSError) as e:
                result.update({"attempted": True, "success": False, "reason": str(e)[:400]})

    result["fallback"] = ("connected-component classification patches via build_crop_instances.py, "
                          "labelled 'Classification patches (connected components) - Not real field boundaries'")
    (REPORTS / "ftw_run.json").write_text(json.dumps(result, indent=2))
    log.info("%s", result.get("success") or result.get("reason", "fallback recorded"))


if __name__ == "__main__":
    main()
