"""Deterministic, in-memory checks for split evaluation and Sim(3)."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import sfm_check as check


FRAME_IDS = [101, 137, 189, 244, 333]
POINTS = {"left": [-.94, .37, 7.1], "right": [1.38, -.81, 5.82]}


def rotation(yaw):
    a, b = np.cos(yaw), np.sin(yaw)
    return np.array([[a, 0., b], [0., 1., 0.], [-b, 0., a]])


def shot():
    # Deliberately irregular time spacing and a missing penultimate pose.
    centers = np.array([[-1.1, .02, .07], [-.75, -.05, .06], [0., .13, -.1],
                        [.33, -.08, .01], [1.2, .1, .04]])
    rotations = np.array([rotation(a) for a in [-.05, -.02, .01, .03, .07]])
    poses = dict(ok=True, R=rotations, t=-np.einsum("ijk,ik->ij", rotations, centers),
                 registered=[2, 0, 4, 1], principal_px=[640., 360.], focal_px=870., k1=.047)

    def observe(frame, name, point):
        i = FRAME_IDS.index(frame)
        xyz = rotations[i] @ (np.asarray(point) - centers[i])
        xy = xyz[:2] / xyz[2]
        # Independent pinhole calculation, including the radial term.
        uv = np.array([640., 360.]) + 870. * xy * (1. + .047 * np.dot(xy, xy))
        return dict(view=frame, id=name, uv=uv.tolist())

    supports = [observe(v, k, p) for v in (101, 333) for k, p in POINTS.items()]
    held = [observe(v, k, p) for v in (137, 189, 244) for k, p in POINTS.items()]
    requests = [dict(view=r['view'], id=r['id']) for r in held]
    return poses, centers, supports, held, requests, observe


class BlindVideoEvaluation(unittest.TestCase):
    def setUp(self):
        self.solution, self.centers, self.support, self.held, self.req, self.observe = shot()
        self.cams = check.video_cameras(self.solution, FRAME_IDS)

    def test_original_frame_mapping(self):
        self.assertEqual(set(self.cams), {101, 137, 189, 333})
        for view, camera in self.cams.items():
            i = FRAME_IDS.index(view)
            np.testing.assert_allclose(camera['position'], self.centers[i], atol=1.e-12)
            np.testing.assert_allclose(camera['rotation_cw'], self.solution['R'][i])
        self.assertEqual(check.video_cameras(dict(ok=False), FRAME_IDS), {})

    def test_invalid_registration_indices(self):
        for bad in ([-1], [1, 1], [0, len(FRAME_IDS)]):
            with self.subTest(indices=bad), self.assertRaises(ValueError):
                check.video_cameras(dict(self.solution, registered=bad), FRAME_IDS)
        with self.assertRaises(ValueError):
            check.video_cameras(self.solution, [101, 101, 189, 244, 333])
        with self.assertRaises(ValueError):
            check.video_cameras(self.solution, FRAME_IDS + [399])

    def test_blind_projection_and_missing_pose(self):
        original = deepcopy(self.support)
        pred, dropped, pts = check.predict_video(self.cams, self.support, self.req,
                                                  forbidden_ids={'other_train_feature'})
        self.assertEqual(self.support, original)
        self.assertEqual(dropped, {})
        for name, point in POINTS.items():
            np.testing.assert_allclose(pts[name], point, atol=1.e-8)
        report = check.score(self.held, pred)
        self.assertEqual(report['total'], 6)
        self.assertEqual(report['valid'], 4)
        self.assertAlmostEqual(report['coverage'], 2./3.)
        self.assertLess(report['p95_px'], 1.e-7)
        self.assertEqual(report['missing'], [[244, 'left'], [244, 'right']])

        # A large unseen displacement must change the score only.
        changed = deepcopy(self.held)
        for row in changed:
            row['uv'] = (np.asarray(row['uv']) + [3., 4.]).tolist()
        self.assertAlmostEqual(check.score(changed, pred)['median_px'], 5.)
        again, _, second = check.predict_video(self.cams, iter(self.support), iter(self.req))
        self.assertEqual(pred, again)
        for name in POINTS:
            np.testing.assert_allclose(pts[name], second[name], atol=1.e-12)

    def test_split_contamination_raises(self):
        with self.assertRaises(ValueError):
            check.predict_video(self.cams, self.support, self.req, forbidden_ids={'left'})
        bad_requests = [
            [self.held[0]],                            # evaluation coordinates
            [dict(view=101, id='left')],               # one of the support views
            [dict(view=137, id='unknown')],            # no support
            [self.req[0], self.req[0]],                # duplicated request
        ]
        for requests in bad_requests:
            with self.subTest(requests=requests), self.assertRaises(ValueError):
                check.predict_video(self.cams, self.support, requests)
        for support in (self.support[:-1], self.support + [self.held[0]],
                        self.support + [self.support[0]]):
            with self.assertRaises(ValueError):
                check.support_points(self.cams, support)

    def test_weak_and_inconsistent_rays_are_removed(self):
        far = [self.observe(v, 'far', [0., 0., 5000.]) for v in (101, 333)]
        support = deepcopy(self.support) + far
        support[2]['uv'][1] += 75.
        pts, missed = check.support_points(self.cams, support, min_ray=1., max_error=2.)
        self.assertEqual(set(pts), {'right'})
        self.assertEqual(set(missed), {'left', 'far'})
        self.assertTrue(all(reason == 'angle_depth_or_support_error'
                            for reason in missed.values()))

    def test_missing_support_and_behind_camera(self):
        incomplete = {k: v for k, v in self.cams.items() if k != 333}
        pred, missed, pts = check.predict_video(incomplete, self.support, self.req)
        self.assertEqual(pred, [])
        self.assertEqual(pts, {})
        self.assertEqual(missed, {k: 'unregistered_support' for k in POINTS})
        turned = deepcopy(self.cams)
        turned[137]['rotation_cw'] = rotation(np.pi)
        pred, _, _ = check.predict_video(turned, self.support, self.req)
        self.assertEqual([row['view'] for row in pred], [189, 189])


class EvaluationMetrics(unittest.TestCase):
    def setUp(self):
        self.truth = [dict(view=j // 2, id=str(j % 2), uv=[0., 0.]) for j in range(4)]
        self.guesses = [dict(row, uv=[3.*j, 4.*j]) for j, row in enumerate(self.truth)]

    def test_point_distances_and_coverage(self):
        result = check.score(self.truth, list(reversed(self.guesses)))
        self.assertAlmostEqual(result['median_px'], 7.5)
        self.assertAlmostEqual(result['p95_px'], 14.25)
        self.assertAlmostEqual(result['rmse_px'], np.sqrt(87.5))
        self.assertEqual(result['groups'], 2)
        self.assertEqual(result['valid_groups'], 2)
        empty = check.score(self.truth, [])
        self.assertEqual(empty['coverage'], 0.)
        self.assertEqual(empty['missing'], [[r['view'], r['id']] for r in self.truth])
        for field in ('median_px', 'p95_px', 'rmse_px'):
            self.assertIsNone(empty[field])
        json.dumps(empty, allow_nan=False)

    def test_pairing_preserves_original_and_common_coverage(self):
        # A perfect camera on one visible point cannot claim full coverage.
        result = check.paired_scores(iter(self.truth),
                                     {'full': iter(self.guesses), 'one': iter(self.truth[2:3])})
        self.assertEqual(result['shared_count'], 1)
        self.assertAlmostEqual(result['shared_coverage'], .25)
        self.assertEqual(result['methods']['full']['valid'], 4)
        self.assertEqual(result['methods']['one']['valid_groups'], 1)
        self.assertAlmostEqual(result['methods']['full']['median_px'], 7.5)
        self.assertAlmostEqual(result['paired']['full']['median_px'], 10.)
        self.assertAlmostEqual(result['paired']['one']['median_px'], 0.)
        self.assertEqual(result['paired']['one']['valid'], 1)
        json.dumps(result, allow_nan=False)
        disjoint = check.paired_scores(self.truth, {'a': self.truth[:1], 'b': self.truth[1:]})
        self.assertEqual(disjoint['shared_count'], 0)
        self.assertEqual(disjoint['paired'], {})

    def test_invalid_scores(self):
        a = self.truth[0]
        for bad in ([a, a], [dict(a, id='unknown')], [dict(a, uv=[1.])],
                    [dict(a, uv=[np.nan, 0.])], [dict(a, uv=[0., np.inf])]):
            with self.assertRaises(ValueError):
                check.score(self.truth, bad)
        with self.assertRaises(ValueError):
            check.score([a, a], [])
        with self.assertRaises(ValueError):
            check.score([], [])
        with self.assertRaises(ValueError):
            check.paired_scores(self.truth, {})


class Registration(unittest.TestCase):
    def setUp(self):
        self.src = np.array([[0., 0., 0.], [1., 0., 0.], [0., 2., 0.], [0., 0., 3.]])
        self.rot = rotation(.713)
        self.offset = np.array([33., 21., -77.])
        self.scale = 2.38
        self.dst = self.src @ self.rot.T * self.scale + self.offset

    def test_fit_only_on_controls_score_untouched_point(self):
        for n in (3, 4):
            transform = check.similarity(self.src[:n], self.dst[:n], max_rms=1.e-7)
            self.assertEqual(transform['count'], n)
            self.assertAlmostEqual(transform['scale'], self.scale)
            self.assertAlmostEqual(np.linalg.det(transform['rotation']), 1.)
            np.testing.assert_allclose(transform['rotation'], self.rot, atol=1.e-10)
            np.testing.assert_allclose(transform['translation'], self.offset, atol=1.e-10)
            untouched = np.array([[.7, .8, 4.2], [-.3, -.1, -.4]])
            expected = untouched @ self.rot.T * self.scale + self.offset
            np.testing.assert_allclose(check.aligned(untouched, transform),
                                       expected, atol=1.e-9)
            json.dumps(transform, allow_nan=False)

    def test_alignment_has_positive_determinant(self):
        mirrored = self.dst * [1., 1., -1.]
        transform = check.similarity(self.src, mirrored)
        self.assertAlmostEqual(np.linalg.det(transform['rotation']), 1.)
        self.assertGreater(transform['fit_rms'], .1)
        with self.assertRaises(ValueError):
            check.similarity(self.src, mirrored, max_rms=.1)

    def test_degenerate_controls_and_invalid_thresholds(self):
        line = self.src * [1., 0., 0.]
        for bad in (self.src[:2], np.zeros_like(self.src), line, self.src[:, :2],
                    np.full_like(self.src, np.nan)):
            with self.assertRaises(ValueError):
                check.similarity(bad, self.dst)
        for invalid in (np.nan, np.inf, -1.):
            with self.assertRaises(ValueError):
                check.similarity(self.src, self.dst, max_rms=invalid)


if __name__ == '__main__':
    unittest.main()
