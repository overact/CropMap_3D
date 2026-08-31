from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from build_canopy_patches import cell_corner_coordinates


class CanopyCoordinateTests(unittest.TestCase):
    def test_canopy_cell_extends_east_and_south_in_scene_coordinates(self) -> None:
        xs = np.array([[100.0]], dtype=np.float32)
        zs = np.array([[-200.0]], dtype=np.float32)

        x00, x10, z00, z01 = cell_corner_coordinates(xs, zs, 40)

        self.assertEqual(float(x00[0, 0]), 100.0)
        self.assertEqual(float(x10[0, 0]), 140.0)
        self.assertEqual(float(z00[0, 0]), -200.0)
        # Three.js local Z grows southward because localZ = -(northing - originN).
        self.assertEqual(float(z01[0, 0]), -160.0)


if __name__ == '__main__':
    unittest.main()
