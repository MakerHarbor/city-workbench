"""Synthetic, entirely local checks. No recorded footage or ONNX weights required."""
import importlib.util
import json
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import sfm_depth as depth  # noqa: E402


def sample_scene():
    h, w = 500, 720
    y, x = np.mgrid[:h, :w]
    raw = 1 + .7 * x / w + .4 * y / h + .075 * np.sin((x - 2 * y) / 74)
    uv = np.array([[i, j] for j in range(15, h - 3, 45) for i in range(23, w - 3, 61)])
    z = 1 / (.13 * raw[uv[:, 1], uv[:, 0]] + .047)
    return raw, uv, z


class CalibrationTests(unittest.TestCase):
    def test_known_fit_and_change_of_scale(self):
        raw, uv, z = sample_scene()
        for scale in [1., 13.4]:
            fit = depth.calibrate_depth(raw, uv, z * scale)
            self.assertTrue(fit.accepted)
            self.assertAlmostEqual(fit.report["inverse_slope"], .13 / scale)
            self.assertAlmostEqual(fit.report["inverse_offset"], .047 / scale)
            self.assertGreater(fit.report["coverage"], .9)
            self.assertLess(fit.report["p95_abs_rel"], 1e-9)
            self.assertEqual(fit.report["folds"], 4)
            self.assertEqual(fit.report["tested"], int(np.isfinite(fit.crossfit).sum()))
            xy = [[311, 244]]
            self.assertAlmostEqual(fit.sample(raw, xy)[0], scale / (.13 * raw[244, 311] + .047))
            json.dumps(fit.report, allow_nan=False)

    def test_cell_exclusion(self):
        raw, uv, z = sample_scene()
        changed = z.copy()
        same_cell = ((uv[:, 0] // 120 == 3) & (uv[:, 1] // 100 == 2))
        changed[same_cell] *= 1.05
        a = depth.calibrate_depth(raw, uv, z)
        b = depth.calibrate_depth(raw, uv, changed)
        self.assertTrue(a.accepted and b.accepted)
        self.assertTrue(np.isfinite(a.crossfit[same_cell]).all())
        np.testing.assert_array_equal(a.crossfit[same_cell], b.crossfit[same_cell])

    def test_outliers_and_masked_or_missing_observations(self):
        raw, uv, z = sample_scene()
        rng = np.random.default_rng(739)
        z *= 1 + rng.normal(0, .015, size=len(z))
        z[5:8] *= 2
        valid = np.ones(len(z), dtype=bool)
        valid[10:20] = False
        z[10:20] *= 100
        z[20:23] = [np.inf, 0, np.nan]
        fit = depth.calibrate_depth(raw, uv, z, valid=valid)
        self.assertTrue(fit.accepted)
        self.assertLess(fit.report["median_abs_rel"], .02)
        self.assertTrue(np.isnan(fit.crossfit[10:23]).all())
        self.assertEqual(fit.report["usable"], len(z) - 13)

    def test_no_support_falls_back(self):
        raw, uv, z = sample_scene()
        subset = uv[:, 1] < 100
        cases = [
            (raw, uv, z * 0 + 5, "insufficient_depth_span"),
            (raw, uv[:0], z[:0], "insufficient_static_support"),
            (raw, np.tile(uv[:8], (5, 1)), np.tile(z[:8], 5), "insufficient_static_support"),
            (raw, uv[subset], z[subset], "insufficient_spatial_coverage"),
            (np.ones_like(raw), uv, z, "unsupported_spatial_fold"),
            (raw, uv, z[::-1], "unsupported_spatial_fold"),
            (raw, uv, z * (1 + np.random.default_rng(739).normal(0, .13, len(z))),
             "inconsistent_depth"),
        ]
        for frame, xy, values, reason in cases:
            with self.subTest(reason=reason):
                fit = depth.calibrate_depth(frame, xy, values)
                self.assertFalse(fit.accepted)
                self.assertEqual(fit.report["reason"], reason)
                self.assertTrue(np.isnan(fit.crossfit).all())
                self.assertTrue(np.isnan(fit.sample(frame, uv)).all())
                json.dumps(fit.report, allow_nan=False)

    def test_nonfinite_edge_and_extrapolation(self):
        raw, uv, z = sample_scene()
        fit = depth.calibrate_depth(raw, uv, z)
        raw[100, 100] = np.nan
        raw[200, 200] = 0.
        raw[260:, 300:400] = 2.5
        xy = [[0, 100], [400, -1], [np.inf, 50], [100, 100], [200, 200],
              [350, 260], [350, 333], [720, 500]]
        self.assertTrue(np.isnan(fit.sample(raw, xy)).all())
        with self.assertRaises(ValueError):
            fit.sample(raw[:-1], uv)

    def test_swapped_coordinates_and_numeric_mask(self):
        raw, uv, z = sample_scene()
        with self.assertRaises(ValueError):
            depth.calibrate_depth(raw, uv.T, z)
        with self.assertRaises(ValueError):
            depth.calibrate_depth(raw, uv, z, valid=np.ones(len(z), dtype=np.uint8))


class FusionTests(unittest.TestCase):
    def test_distinct_view_consistency_and_missing_values(self):
        # Optical-axis depths differ by camera. Check each camera in its own frame.
        z = np.array([[4., 9., 2.]] * 6)
        pred = z.copy()
        pred[1, 1] = 5.
        pred[2, 1] = 13.
        pred[3, 1:] = np.nan
        pred[4, 2] = np.nan
        pred[5, 1] = .1
        valid = np.ones_like(z, dtype=bool)
        valid[5, 1] = False
        keep, weights, report = depth.fuse_depths(pred, z, valid=valid)
        np.testing.assert_array_equal(keep, [True, False, False, False, True, True])
        np.testing.assert_allclose(weights, [1, 0, 0, 0, 2 / 3, 1])
        self.assertEqual(report["kept"], 3)
        self.assertEqual(report["possible_occlusion"], 1)
        self.assertEqual(report["background_mismatch"], 1)
        self.assertEqual(report["insufficient_views"], 1)
        json.dumps(report, allow_nan=False)

    def test_crossfit_two_view_consistency(self):
        raw, uv, z = sample_scene()
        second = np.fliplr(raw) * 1.8
        uv2 = uv.copy()
        uv2[:, 0] = raw.shape[1] - 1 - uv[:, 0]
        a = depth.calibrate_depth(raw, uv, z)
        b = depth.calibrate_depth(second, uv2, z * .9)
        keep, _, report = depth.fuse_depths(np.column_stack((a.crossfit, b.crossfit)),
                                           np.column_stack((z, z * .9)))
        self.assertGreater(keep.mean(), .9)
        self.assertEqual(report["possible_occlusion"], 0)

    def test_monocular_input_is_unsupported(self):
        z = np.array([[5.], [2.]])
        keep, weight, _ = depth.fuse_depths(z, z)
        self.assertFalse(keep.any())
        self.assertFalse(weight.any())
        with self.assertRaises(ValueError):
            depth.fuse_depths(z, z, min_views=1)
        with self.assertRaises(ValueError):
            depth.fuse_depths(z, z.T)


class ReconstructionTests(unittest.TestCase):
    @staticmethod
    def scene(baseline):
        h, w, f = 500, 720, 600
        x = np.arange(w)
        src = ((x + baseline * f * .2) / (1 - .1 * baseline * f / w))
        scores = [np.tile(1 + a / w, (h, 1)) for a in (x, src)]
        uv = np.array([[i, j] for j in range(25, h - 3, 45) for i in range(60, w - 3, 30)])
        z = 1 / (.2 + .1 * uv[:, 0] / w)
        points = np.column_stack(((uv - [w / 2, h / 2]) * z[:, None] / f, z))
        obs = [[j, k, u - j * baseline * f / z[k], v] for j in range(2)
               for k, (u, v) in enumerate(uv)]
        solution = {"ok": True, "points": points, "R": np.array([np.eye(3)] * 2),
                    "t": np.array([[0., 0., 0.], [-baseline, 0., 0.]]), "observations": obs}
        frames = (np.full((h, w, 3), i, dtype=np.uint8) for i in range(2))

        class SyntheticModel:
            calls = 0

            def predict(self, bgr):
                self.calls += 1
                return scores[bgr[0, 0, 0]]

        return SyntheticModel(), frames, solution

    def test_streamed_solution_and_mask(self):
        model, frames, solution = self.scene(.32)
        valid = np.ones((len(solution["points"]), 2), dtype=bool)
        valid[0:10, 0] = False
        keep, weight, report = depth.check_reconstruction(model, frames, solution, valid=valid)
        self.assertEqual(model.calls, 2)
        self.assertTrue(report["accepted"])
        self.assertFalse(keep[:10].any())
        self.assertGreater(keep.mean(), .8)
        self.assertTrue((weight[keep] > .99).all())
        json.dumps(report, allow_nan=False)

    def test_pure_rotation_or_small_baseline_does_not_infer(self):
        for baseline in (0., .003):
            model, frames, solution = self.scene(baseline)
            keep, _, report = depth.check_reconstruction(model, frames, solution)
            self.assertEqual(model.calls, 0)
            self.assertFalse(keep.any())
            self.assertFalse(report["accepted"])
            self.assertEqual(report["geometric_tracks"], 0)
        self.assertFalse(depth.check_reconstruction(None, [], {"ok": False})[2]["accepted"])

    def test_unregistered_pose_and_prevent_duplicate_votes(self):
        model, frames, solution = self.scene(.32)
        solution["R"][1] = np.nan
        solution["t"][1] = np.nan
        solution["observations"] = [o for o in solution["observations"] if o[0] == 0]
        keep, _, _ = depth.check_reconstruction(model, frames, solution)
        self.assertFalse(keep.any())
        solution["observations"].append(solution["observations"][0])
        with self.assertRaises(ValueError):
            depth.check_reconstruction(model, (), solution)


class TensorTests(unittest.TestCase):
    def test_preserves_pixel_centres_at_edges(self):
        corners = np.array([[0., 1.], [2., 3.]], dtype=np.float32)
        target = np.linspace(0, 2, 289)[:, None] + np.linspace(0, 1, 197)[None, :]
        np.testing.assert_allclose(depth._aligned_resize(corners, 289, 197), target, atol=3e-7)

    @unittest.skipUnless(importlib.util.find_spec("cv2"), "Optional OpenCV not installed")
    def test_input_shape_order_and_normalization(self):
        for h, w, target in ((72, 108, (518, 784)), (108, 72, (784, 518))):
            frame = np.zeros((h, w, 3), dtype=np.uint8)
            frame[:, :, 2] = 255
            x = depth._preprocess(frame)
            self.assertEqual(x.shape, (1, 3, *target))
            self.assertEqual(x.dtype, np.float32)
            np.testing.assert_allclose(x[0, :, 15, 23],
                                       [(1 - .485) / .229, -.456 / .224, -.406 / .225],
                                       atol=1e-5)
        with self.assertRaises(ValueError):
            depth._preprocess(np.ones((84, 84), dtype=np.uint8))


if __name__ == "__main__":
    unittest.main()
