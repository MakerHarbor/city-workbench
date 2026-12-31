"""Synthetic stereo tests. No external images, measurements or model files."""
import json
from pathlib import Path
import sys
import unittest

import cv2 as cv
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import sfm_pair as pair  # noqa: E402


def camera(centre, rotation=(0., 0., 0.), f=640., pp=(255.5, 191.5), k=0.):
    return dict(position=np.asarray(centre, float),
                rotation_cw=cv.Rodrigues(np.asarray(rotation, float))[0],
                principal_px=np.array(pp), fx_px=f, k1=k)


def pixels(points, cam):
    """Independent reference using OpenCV's pinhole and distortion projection."""
    ox, oy = cam["principal_px"]
    f = cam["fx_px"]
    K = np.array([[f, 0., ox], [0., f, oy], [0., 0., 1.]])
    R = cam["rotation_cw"]
    uv, _ = cv.projectPoints(np.asarray(points, float), cv.Rodrigues(R)[0],
                             -R @ cam["position"], K, np.array([cam["k1"], 0., 0., 0., 0.]))
    return uv.reshape(-1, 2)


def fixture():
    rng = np.random.default_rng(1304)
    points = rng.uniform([-1.15, -.87, 4.2], [1.3, 1.04, 9.1], size=(42, 3))
    cameras = [camera([-.21, .06, .01], [.018, -.025, .003], 618., (268., 181.), -.055),
               camera([.57, -.03, .13], [.009, .071, -.01], 682., (235., 189.), .032)]
    return points, cameras, np.array([pixels(points, c) for c in cameras])


def tex_pair():
    # Rectified front-facing planes at z=4 (upper band) and z=8 (lower).
    w, h, f, baseline = 512, 384, 640., .25
    rng = np.random.default_rng(941)
    texture = rng.integers(10, 245, (h//2, w//2), np.uint8)
    a = cv.resize(texture, (w, h), interpolation=cv.INTER_CUBIC)
    b = np.zeros_like(a)
    for rows, z in [(slice(0, h//2), 4.), (slice(h//2, h), 8.)]:
        disparity = round(f*baseline/z)
        b[rows, :-disparity] = a[rows, disparity:]
    mask = np.zeros_like(a)
    mask[20:h//2-18, 50:w-50] = 255
    mask[h//2+18:h-20, 50:w-50] = 255
    cams = [camera([0, 0, 0]), camera([baseline, 0, 0])]
    return [a, b], [mask, mask.copy()], [(w, h)]*2, cams


def seeded_scene():
    xyz, cams, uv = fixture()
    # Disjoint feature tracks, soft structural anchors and independent checks.
    seed = [camera([-.203, .054, .01], [.012, -.023, .004], 622., (268., 181.), -.04),
            camera([.564, -.023, .125], [.013, .069, -.009], 678., (235., 189.), .015)]
    anchors = [dict(view=j, xyz=xyz[i], uv=uv[j, i], sigma_px=.3)
               for j in range(2) for i in range(22, 32)]
    rng = np.random.default_rng(2148)
    observations = uv[:, :22] + rng.normal(0., .12, (2, 22, 2))
    initial = xyz[:22] + rng.normal(0., .035, (22, 3))
    return observations, initial, seed, anchors, xyz, uv


class ProjectionTests(unittest.TestCase):
    def test_nonparallel_radial_cameras_roundtrip(self):
        xyz, cams, uv = fixture()
        for c, ref in zip(cams, uv):
            projected, depth = pair.project(xyz, c)
            local = (xyz - c["position"]) @ c["rotation_cw"].T
            np.testing.assert_allclose(projected, ref, atol=1e-8)
            np.testing.assert_allclose(depth, local[:, 2], atol=1e-10)
            np.testing.assert_allclose(pair.rays(ref, c), local[:, :2]/depth[:, None], atol=1e-9)
        result, keep = pair.triangulate(uv, cams)
        self.assertTrue(keep.all())
        np.testing.assert_allclose(result, xyz, atol=1e-8)

    def test_inherited_scale_and_origin(self):
        xyz, cams, uv = fixture()
        offset = np.array([35., 2., -51.])
        other = [dict(c, position=3.7*c["position"] + offset) for c in cams]
        result, keep = pair.triangulate(uv, other)
        self.assertTrue(keep.all())
        np.testing.assert_allclose(result, 3.7*xyz + offset, atol=1e-7)

    def test_parallax_cheirality_and_reprojection_gates(self):
        cameras = [camera([0, 0, 0]), camera([.25, 0, 0])]
        # Two good disparities followed by infinity, negative depth, a very
        # distant point and a match far off the epipolar line.
        uv = np.array([[[250., 192.]]*6, [[210., 192.], [230., 192.], [250., 192.],
                                          [270., 192.], [249., 192.], [205., 215.]]])
        points, keep = pair.triangulate(uv, cameras)
        np.testing.assert_array_equal(keep, [True, True, False, False, False, False])
        np.testing.assert_allclose(points[keep, 2], [4., 8.])
        # Both depths are geometrically possible for the same left pixel.
        # Two-view reprojection alone cannot disambiguate repeated patterns.
        points, relaxed = pair.triangulate(uv, cameras, min_ray=.01)
        self.assertTrue(relaxed[4])
        self.assertAlmostEqual(points[4, 2], 160., places=6)

    def test_pure_rotation_cannot_supply_depth(self):
        pts, _, _ = fixture()
        cams = [camera([0, 0, 0]), camera([0, 0, 0], [0, .12, -.03])]
        uv = np.array([pixels(pts, cam) for cam in cams])
        _, keep = pair.triangulate(uv, cams)
        self.assertFalse(keep.any())
        with self.assertRaises(ValueError):
            pair.refine_cameras(uv, pts, cams)

    def test_invalid_calibration_and_track_shapes(self):
        pts, cams, uv = fixture()
        for bad in (dict(fx_px=0), dict(position=[1, 2]), dict(principal_px=[np.nan, 10]),
                    dict(rotation_cw=np.diag([1., 1., -1.])), dict(rotation_cw=np.eye(3)*1.1)):
            with self.subTest(field=list(bad)), self.assertRaises(ValueError):
                pair.project(pts, dict(cams[0], **bad))
        for bad in (uv[:, :, :1], uv[0], np.full_like(uv, np.nan)):
            with self.assertRaises(ValueError):
                pair.triangulate(bad, cams)
        xyz, valid = pair.triangulate(uv[:, :0], cams)
        self.assertEqual(xyz.shape, (0, 3))
        self.assertEqual(valid.shape, (0,))


class MatchingTests(unittest.TestCase):
    def test_masks_scale_and_two_known_depths(self):
        images, masks, sizes, cams = tex_pair()
        images[0] = cv.cvtColor(images[0], cv.COLOR_GRAY2BGR)
        images[1] = cv.resize(images[1], (384, 288), interpolation=cv.INTER_AREA)
        masks[1] = cv.resize(masks[1], (384, 288), interpolation=cv.INTER_NEAREST)
        uv, xyz, report = pair.match_pair(images, masks, sizes, cams, max_points=52)
        self.assertEqual(report["retained"], 52)
        self.assertEqual(uv.shape, (2, 52, 2))
        self.assertGreaterEqual(report["mutual"], report["geometric_inliers"])
        self.assertGreaterEqual(report["geometric_inliers"], len(xyz))
        self.assertGreaterEqual(min(report["cells"]), 6)
        expected = np.where(uv[0, :, 1] < 192, 4., 8.)
        self.assertEqual(set(expected), {4., 8.})
        self.assertLess(np.percentile(np.abs(xyz[:, 2] - expected), 95), .2)
        for mask, size, px in zip(masks, sizes, uv):
            raw = np.rint((px + .5)*np.array(mask.shape[1::-1])/size - .5).astype(int)
            self.assertTrue(mask[raw[:, 1], raw[:, 0]].all())
            bins = np.floor(px / size * [22, 15])
            counts = np.unique(bins, axis=0, return_counts=True)[1]
            self.assertLessEqual(counts.max(), 4)
            distances = np.linalg.norm(px[:, None] - px[None, :], axis=2)
            np.fill_diagonal(distances, np.inf)
            self.assertGreaterEqual(distances.min(), .0025*size[0])
        json.dumps(report, allow_nan=False)

    def test_unusable_images_and_calibration(self):
        images, masks, sizes, cams = tex_pair()
        small = np.zeros_like(masks[0])
        small[95:112, 187:204] = 255
        cases = [
            (images, [np.zeros_like(small), masks[1]], sizes),
            (images, [small, np.roll(small, -40, axis=1)], sizes),
            (images, masks, [(512, 128), sizes[1]]),
            (images, [small[:, :-1], masks[1]], sizes),
        ]
        for i, args in enumerate(cases):
            with self.subTest(case=i), self.assertRaises(ValueError):
                pair.match_pair(*args, cams)

    def test_rejects_wrong_stereo_direction(self):
        images, masks, sizes, cams = tex_pair()
        # Strong reciprocal descriptors still fail this off-axis translation.
        images[1] = np.roll(images[1], 30, axis=0)
        with self.assertRaises(ValueError):
            pair.match_pair(images, masks, sizes, cams)


class AdjustmentTests(unittest.TestCase):
    def test_anchored_solution_rejects_bad_tracks_and_predicts_unseen_points(self):
        obs, initial, seed, anchors, truth, exact = seeded_scene()
        obs[1, :4, 1] += [70., -60., 70., -60.]
        inputs = [obs.copy(), initial.copy()]
        result = pair.refine_cameras(obs, initial, seed, anchors, weights=np.linspace(.5, 1.35, 22))
        keep = result["valid"]
        np.testing.assert_array_equal(keep, np.arange(22) >= 4)
        np.testing.assert_array_equal(result["uv"], obs[:, keep])
        np.testing.assert_array_equal(obs, inputs[0])
        np.testing.assert_array_equal(initial, inputs[1])
        self.assertTrue((result["z"] > 0).all())
        self.assertGreaterEqual(result["angles"].min(), 1.25)
        report = result["report"]
        self.assertEqual((report["accepted"], report["rejected"]), (18, 4))
        self.assertLess(report["train_feature_after_px"], report["train_feature_before_px"])
        distance = np.linalg.norm(result["points"] - truth[:22][keep], axis=1)
        self.assertLess(np.percentile(distance, 95), .1)
        # These ten points are disjoint from both tracks and training anchors.
        def validation(cameras):
            prediction = np.array([pixels(truth[32:], c) for c in cameras])
            return np.percentile(np.linalg.norm(prediction - exact[:, 32:], axis=2), 95)
        self.assertLess(validation(result["cameras"]), .6)
        self.assertLess(validation(result["cameras"]), .2*validation(seed))
        json.dumps(report, allow_nan=False)

    def test_weights_reduce_influence_of_known_noisy_tracks(self):
        pts = fixture()[0][:18]
        def cameras(p):
            return [camera([0, 0, 0]), camera([.25, p[0], 0])]
        observations = np.array([pixels(pts, c) for c in cameras([0])])
        observations[1, :5, 1] += 2.35
        def estimate(weight):
            priors = lambda p: np.repeat(p[0]/.4, 7)
            w = np.ones(len(pts))
            w[:5] = weight
            out = pair.adjust_pair(observations, pts, [.015], cameras, priors, weights=w)
            return abs(out["params"][0])
        self.assertLess(estimate(.001), .05*estimate(1.))

    def test_bad_majority_fails_closed(self):
        obs, initial, seed, anchors, _, _ = seeded_scene()
        obs[1, :12, 1] += np.tile([70., -60.], 6)
        with self.assertRaises((ValueError, RuntimeError)):
            pair.refine_cameras(obs, initial, seed, anchors)

    def test_invalid_or_missing_constraints(self):
        obs, points, seed, anchors, _, _ = seeded_scene()
        for weights in ([1.]*21, np.zeros(22), np.full(22, np.nan)):
            with self.assertRaises(ValueError):
                pair.refine_cameras(obs, points, seed, anchors, weights=weights)
        for change in (dict(view=2), dict(sigma_px=0.)):
            with self.assertRaises(ValueError):
                pair.refine_cameras(obs, points, seed, [dict(anchors[0], **change)])
        with self.assertRaises(ValueError):
            pair.refine_cameras(obs[:, :11], points[:11], seed)
        with self.assertRaises(ValueError):
            pair.adjust_pair(obs, points, [0.], lambda p: seed, lambda p: np.zeros(6))


if __name__ == "__main__":
    unittest.main()
