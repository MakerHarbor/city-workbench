"""Known 3D scenes where a small pixel residual cannot settle a geometry decision."""
from pathlib import Path
import sys
import unittest

import cv2 as cv
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from sfm_video import solve_tracks


SIZE = (800, 544)
FOCAL = 700.


def observations(points, centers, rotations):
    """Independent ideal pinhole projection. The focal length is always 700 px."""
    rows = []
    for i, (center, R) in enumerate(zip(centers, rotations, strict=True)):
        p = (points - center) @ R.T
        uv = FOCAL * p[:, :2] / p[:, 2:] + np.array(SIZE) / 2
        rows.extend(dict(view=i, id=str(j), uv=xy) for j, xy in enumerate(uv))
    return rows


class DegenerateGeometry(unittest.TestCase):
    def test_parallel_axes_hide_a_large_depth_error(self):
        # With no optical-axis motion or rotation, multiplying both f and Z
        # by the same constant leaves every image observation unchanged.
        rng = np.random.default_rng(83)
        points = np.column_stack((rng.uniform(-.385, .385, 80),
                                  rng.uniform(-.26, .26, 80), np.ones(80)))
        points *= rng.uniform(4.2, 13., (80, 1))
        a = np.linspace(-.5, .5, 7)
        centers = .9 * np.column_stack((a, .07 * a**2, np.zeros_like(a)))
        rows = observations(points, centers, [np.eye(3)] * len(a))
        for fixed in (False, True):
            for prior in (FOCAL, 950.):
                with self.subTest(fixed=fixed, focal_prior=prior):
                    result = solve_tracks(rows, SIZE, focal_px=prior, fixed_intrinsics=fixed)
                    self.assertTrue(result["ok"], result["reason"])
                    self.assertLess(result["report"]["median_px"], .005)
                    # Restore the true scale of the seed baseline so an arbitrary
                    # similarity gauge cannot explain a bias in the recovered Z.
                    i, j = result["seed_pair"]
                    baseline = np.linalg.norm(centers[j] - centers[i])
                    ids = np.array(result["point_ids"], int)
                    ratio = baseline * result["points"][:, 2] / points[ids, 2]
                    self.assertAlmostEqual(float(np.median(ratio)), prior / FOCAL, delta=.01)
                    if prior != FOCAL:
                        self.assertGreater(float(np.median(ratio)), 1.3)

    def test_shorter_visibility_can_fail_the_global_angle_gate(self):
        # The near points retain the complete track. Remove just the first
        # observation of every far point, keeping the other four views exact.
        rng = np.random.default_rng(45)
        points = np.column_stack((rng.uniform(-.35, .35, 120),
                                  rng.uniform(-.27, .27, 120), np.ones(120)))
        points *= np.r_[rng.uniform(4., 7., 40), rng.uniform(11.25, 13., 80)][:, None]
        a = np.linspace(-.5, .5, 5)
        centers = .36 * np.column_stack((a, .07 * a**2, .05 * a))
        rotations = [cv.Rodrigues(t * np.array([.01, .04, .01]))[0] for t in a]
        full = observations(points, centers, rotations)
        near = [row for row in full if int(row["id"]) < 40]
        shorter = [row for row in full if row["view"] != 0 or int(row["id"]) < 40]
        for fixed in (False, True):
            with self.subTest(fixed=fixed):
                for rows in (near, full):
                    good = solve_tracks(rows, SIZE, focal_px=FOCAL, fixed_intrinsics=fixed)
                    self.assertTrue(good["ok"], good["reason"])
                    self.assertGreater(good["report"]["angle_deg"], 1.45)
                rejected = solve_tracks(shorter, SIZE, focal_px=FOCAL, fixed_intrinsics=fixed)
                report = rejected["report"]
                self.assertFalse(rejected["ok"])
                self.assertEqual(rejected["reason"], "unstable_geometry")
                self.assertEqual(report["support"], [40, 120, 120, 120, 120])
                self.assertGreater(report["bundle"][-1]["status"], 0)
                self.assertLess(report["median_px"], .005)
                # Each retained track clears the per-point one-degree floor.
                # The median of their widest observed angles misses 1.45 degrees.
                self.assertGreater(report["angle_deg"], 1.)
                self.assertLess(report["angle_deg"], 1.45)
                self.assertEqual(len(rejected["points"]), 0)


if __name__ == "__main__":
    unittest.main()
