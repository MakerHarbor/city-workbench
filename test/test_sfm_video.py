"""In-memory SfM regression. All scenes below are procedurally generated."""
from pathlib import Path
import json
import sys
import unittest

import cv2 as cv
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from sfm_video import refit_solution, solve_tracks, solve_video


def scene(mode='volume', n=5, k=0.):
    """Render independent textured surfaces at known relative depths."""
    w, h = 800, 544
    K = np.array([[700., 0, w/2], [0, 700., h/2], [0, 0, 1.]])
    layers = [15., 8., 6., 4.5]
    rng = np.random.default_rng(191)
    textures = [cv.resize(rng.integers(30, 226, (h//3, w//3), np.uint8),
                          (w, h), interpolation=cv.INTER_CUBIC) for _ in layers]
    masks = np.zeros((len(layers), h, w), np.uint8)
    masks[0] = 1
    masks[1, 60:466, 75:266] = 1
    masks[2, 39:244, 356:600] = 1
    masks[3, 279:504, 422:772] = 1
    if k:
        u, v = np.meshgrid(np.arange(w), np.arange(h))
        grid = np.column_stack([u.ravel(), v.ravel()]).astype(float)
        und = cv.undistortPoints(grid, K, np.array([k, 0., 0., 0.]),
                                 P=K).reshape(h, w, 2).astype('f')
    result = []
    for alpha in np.linspace(-.5, .5, n):
        R = cv.Rodrigues(np.array([.02*alpha, .07*alpha, .015*alpha]))[0]
        center = np.array([alpha, .07*alpha**2, .28*alpha]) * .9
        if mode == 'rotation':
            center[:] = 0
        if mode == 'zoom':
            R = np.eye(3)
            center[:] = 0
        image = np.zeros((h, w), np.uint8)
        for z, mask, tex in zip(layers, masks, textures):
            if mode == 'plane':
                z = 8.
            A = R.copy()
            A[:, 2] -= R @ center / z
            Ks = K.copy()
            if mode == 'zoom':
                Ks[0, 0] = Ks[1, 1] = 700 * (1.12 + .24*alpha)
            H = Ks @ A @ np.linalg.inv(K)
            warped = cv.warpPerspective(tex, H, (w, h))
            valid = cv.warpPerspective(mask, H, (w, h), flags=cv.INTER_NEAREST) > 0
            image[valid] = warped[valid]
        result.append(cv.remap(image, und, None, cv.INTER_LINEAR) if k else image)
    return result


def manual(plane=False):
    rng = np.random.default_rng(66)
    points = np.column_stack([rng.uniform(-.28, .28, 14),
                              rng.uniform(-.35, .37, 14), np.ones(14)])
    points *= np.full((14, 1), 6.) if plane else rng.uniform(3.8, 12, (14, 1))
    rows = []
    for i, d in enumerate(np.linspace(-.42, .42, 7)):
        r = cv.Rodrigues(np.array([.02*d, -.05*d, .01*d]))[0]
        x = (points - [d, .03*d**2, 0.]) @ r.T
        uv = 850*x[:, :2] / x[:, 2, None] + [400, 534] + rng.normal(0, .52, (14, 2))
        for j, p in enumerate(uv):
            if (p > 0).all() and (p < [800, 1068]).all():
                rows.append(dict(view=i, id=str(j), uv=p))
    return rows


def anchors(n=5):
    rng = np.random.default_rng(83)
    X = np.column_stack((rng.uniform(-.385, .385, 24), rng.uniform(-.26, .26, 24), np.ones(24)))
    X *= rng.uniform(4.2, 13.0, (24, 1))
    rows = []
    for i, alpha in enumerate(np.linspace(-.5, .5, n)):
        R = cv.Rodrigues(np.array([.02*alpha, .07*alpha, .015*alpha]))[0]
        center = np.array([alpha, .07*alpha**2, .28*alpha]) * .9
        p = (X - center) @ R.T
        uv = p[:, :2] / p[:, 2:] * 700. + [400., 272.] + rng.normal(0., .135, (len(p), 2))
        rows.extend(dict(view=i, id=str(j), uv=xy) for j, xy in enumerate(uv))
    return rows

class VideoGeometry(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.threads = cv.getNumThreads()
        cv.setNumThreads(2)

    @classmethod
    def tearDownClass(cls):
        cv.setNumThreads(cls.threads)

    def assert_camera_fit(self, result, expected):
        self.assertTrue(result['ok'], result['reason'])
        self.assertEqual(result['registered'], expected)
        self.assertEqual(result['report']['scale'], 'relative')
        json.dumps(result['report'], allow_nan=False)
        rotation = result['R']
        centers = -np.einsum('ij,ijk->ik', result['t'], rotation)
        a, b = result['seed_pair']
        self.assertAlmostEqual(np.linalg.norm(centers[b] - centers[a]), 1., 7)
        self.assertTrue((np.diff(centers[expected, 0]) > .06).all())
        np.testing.assert_allclose(np.linalg.det(rotation[expected]), 1., atol=1.e-6)
        pair = result['observations']
        self.assertEqual(len(np.unique(pair[:, :2], axis=0)), len(pair))
        indices, ids = pair[:, :2].astype(int).T
        xyz = np.einsum('ijk,ik->ij', rotation[indices], result['points'][ids])
        xyz += result['t'][indices]
        self.assertTrue((xyz[:, 2] > 0).all())
        xy = xyz[:, :2] / xyz[:, 2:]
        radial = 1 + result['k1'] * (xy*xy).sum(axis=1, keepdims=True)
        uv = xy * radial * result['focal_px'] + result['principal_px']
        err = np.linalg.norm(uv - pair[:, 2:], axis=1)
        self.assertAlmostEqual(np.median(err), result['report']['median_px'], 6)
        self.assertLess(np.percentile(err, 95), 1.55)

    def test_reconstruction_camera_and_gauge(self):
        images = [cv.cvtColor(im, cv.COLOR_GRAY2BGR) for im in scene(k=-.035)]
        mask = np.zeros(images[0].shape[:2], bool)
        mask[:, 70:760] = True
        images[1][:] = 0
        result = solve_video(images, [mask]*len(images), focal_px=680.,
                             max_features=1300, max_points=140)
        self.assert_camera_fit(result, [0, 2, 3, 4])
        self.assertEqual(result['failed'], [1])
        self.assertTrue(np.isnan(result['R'][1]).all())
        self.assertLess(abs(result['focal_px'] - 700.), 32.)
        self.assertLess(abs(result['k1'] + .035), .025)
        features = result['observations'][:, 2]
        self.assertTrue(((features > 70) & (features < 760)).all())
        self.assertLessEqual(len(result['points']), 140)

    def test_dominant_models(self):
        for mode in ('rotation', 'zoom', 'plane'):
            with self.subTest(mode=mode):
                result = solve_video(scene(mode=mode), focal_px=700., max_features=1000)
                self.assertFalse(result['ok'])
                self.assertEqual(len(result['points']), 0)
                self.assertEqual(len(result['failed']), 5)
                self.assertTrue(np.isnan(result['t']).all())
                self.assertGreater(max(p['matches'] for p in result['report']['pairs']), 60)
                json.dumps(result['report'], allow_nan=False)

    def test_mask_and_invalid_input(self):
        image = scene(n=1)[0]
        black = np.zeros(image.shape, np.uint8)
        result = solve_video([image]*4, [black]*4)
        self.assertFalse(result['ok'])
        self.assertEqual(result['report']['feature_count'], [0]*4)
        with self.assertRaises(ValueError):
            solve_video([image]*3, [black, black])
        with self.assertRaises(ValueError):
            solve_video([image, image[:, :-1], image])
        with self.assertRaises(ValueError):
            solve_video([image]*3, focal_px=float('nan'))
        self.assertFalse(solve_video([image]*2)['ok'])

    def test_training_tracks(self):
        res = solve_tracks(manual(), (800, 1068), focal_px=850., frame_count=8)
        self.assert_camera_fit(res, list(range(7)))
        self.assertEqual(res['failed'], [7])
        self.assertEqual(res['report']['initialization'], 'essential')
        self.assertEqual(set(res['point_ids']), {str(i) for i in range(14)})
        positions = {(p['view'], p['id']): p['uv'] for p in manual()}
        for frame, idx, u, v in res['observations']:
            original = positions[int(frame), res['point_ids'][int(idx)]]
            np.testing.assert_allclose(original, [u, v])

    def test_conditional_plane_prior(self):
        rows = manual(plane=True)
        self.assertFalse(solve_tracks(rows, (800, 1068), focal_px=850.)['ok'])
        res = solve_tracks(rows, (800, 1068), focal_px=850., lateral_sign=1)
        self.assert_camera_fit(res, list(range(7)))
        self.assertEqual(res['report']['initialization'], 'lateral_prior')

    def test_mixed_tracks_refit_and_lens_lock(self):
        for fixed in (False, True):
            with self.subTest(fixed=fixed):
                res = solve_video(scene(), training_tracks=anchors(), focal_px=700.,
                                  max_features=900, max_points=150, fixed_intrinsics=fixed)
                self.assert_camera_fit(res, list(range(5)))
                self.assertGreater(res['report']['automatic_points'], 50)
                self.assertEqual(res['report']['training_points'], 24)
                self.assertEqual(res['point_ids'].count(None), res['report']['automatic_points'])
                n = len(res['points'])
                retained = np.arange(n) < n - 3
                weights = np.linspace(.45, 1., n)
                original = res['points'].copy()
                updated = refit_solution(res, keep=retained, weight=weights)
                self.assert_camera_fit(updated, list(range(5)))
                np.testing.assert_allclose(updated['weight'], weights[:-3])
                self.assertEqual(len(updated['points']), n - 3)
                np.testing.assert_array_equal(res['points'], original)
                if fixed:
                    self.assertEqual(updated['focal_px'], 700.)
                    self.assertEqual(updated['k1'], 0.)
                with self.assertRaises(ValueError):
                    refit_solution(res, keep=retained[:-1])
                with self.assertRaises(ValueError):
                    refit_solution(res, weight=np.full(n, np.nan))
                failure = refit_solution(res, keep=np.zeros(n, bool))
                self.assertFalse(failure['ok'])
                self.assertEqual(len(failure['observations']), 0)
                with self.assertRaises(ValueError):
                    refit_solution(failure)

    def test_repeated_or_composited_shots(self):
        images = scene(n=3)
        duplicate = [images[0], images[0], images[-1], images[-1]]
        short = solve_video(duplicate, focal_px=700., max_features=950, max_points=140)
        self.assertFalse(short['ok'])
        zoom = scene(mode='zoom', n=7)
        for image in zoom:
            image[:36] = images[0][:36]
            image[-32:] = images[0][-32:]
        matte = solve_video(zoom, focal_px=700., max_features=950, max_points=140)
        self.assertFalse(matte['ok'])
        self.assertEqual(matte['reason'], 'zoom_or_dominant_plane')

    def test_reject_mixed_sets(self):
        rows = manual()
        for bad in [rows + [rows[0]], [dict(rows[0], split='test')],
                    [dict(rows[1], role='check')], [dict(rows[1], uv=[-1, -1])]]:
            with self.assertRaises(ValueError):
                solve_tracks(bad, (800, 1068))


if __name__ == '__main__':
    unittest.main()
