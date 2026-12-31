"""Synthetic, in-memory checks for the optional offline SfM frame reader."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import cv2 as cv
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import sfm_frames as sf  # noqa: E402


class Capture:
    """Frame-addressed, constant-rate decoder with no temporary video."""
    def __init__(self, base, count=61):
        self.index = 0
        self.base = base
        self.length = count
        self.decoded = []
        self.seeks = []
        self.released = False

    def isOpened(self):
        return True

    def get(self, prop):
        return {cv.CAP_PROP_FPS: 30., cv.CAP_PROP_FRAME_COUNT: self.length,
                cv.CAP_PROP_ORIENTATION_META: 90., cv.CAP_PROP_ORIENTATION_AUTO: 1.,
                cv.CAP_PROP_POS_FRAMES: self.index}[prop]

    def set(self, prop, index):
        self.seeks.append(index)
        self.index = index
        return prop == cv.CAP_PROP_POS_FRAMES

    def grab(self):
        self.index += 1
        return self.index <= self.length

    def retrieve(self):
        self.decoded.append(self.index-1)
        return True, np.roll(self.base, self.index-1, axis=1)

    def release(self):
        self.released = True


class FrameTests(unittest.TestCase):
    def setUp(self):
        self.rng = np.random.default_rng(219)
        self.base = self.texture(240, 424)

    def texture(self, h, w):
        image = self.rng.integers(24, 228, size=(h, w, 3), dtype=np.uint8)
        return cv.GaussianBlur(image, (3, 3), .7)

    def test_roi_polygons_and_indices(self):
        a, b = self.base, self.base[:211]
        image, masks, qc = sf.prepare_images(
            [a, b], max_side=212, roi=(.1, .1, .9, .9),
            exclude=[[(.15, .2), (.2, .75), (.35, .2)]],
            per_frame={"1": [(.4, .4, .7, .7)]})
        self.assertEqual(image[0].shape, (120, 212, 3))
        self.assertEqual(masks[0].shape, (120, 212))
        self.assertEqual(masks[1].shape, image[1].shape[:2])
        for m in masks:
            self.assertEqual(m.dtype, np.uint8)
            self.assertFalse(m[0].any())
            self.assertFalse(m[36, 44])
        self.assertTrue(masks[0][61, 105])
        self.assertFalse(masks[1][61, 105])
        json.dumps(qc, allow_nan=False)

    def test_duplicate_against_last_keyframe(self):
        frames = [np.roll(self.base, i, axis=1) for i in range(5)]
        _, _, qc = sf.prepare_sequence(frames, fps=30, indices=[0, 3, 5, 9, 12])
        self.assertEqual(qc["indices"], [0, 5, 12])
        self.assertTrue(qc["shots"][0]["plane_warning"])
        self.assertEqual(qc["frames"][1]["reason"], "duplicate")
        self.assertEqual(qc["times"][-1], .4)

    def test_shots_do_not_mix(self):
        second = self.texture(240, 424)
        frames = [self.base, np.roll(self.base, 3, axis=1)]
        frames.extend(np.roll(second, i, axis=1) for i in (0, 3, 6))
        _, _, qc = sf.prepare_sequence(frames, fps=30, shot=1)
        self.assertEqual(qc["indices"], [2, 3, 4])
        self.assertTrue(qc["frames"][2]["cut"])
        self.assertEqual(len(qc["shots"]), 2)
        json.dumps(qc, allow_nan=False)

    def test_blur_and_empty_roi(self):
        gray = np.full_like(self.base, 128)
        images, _, qc = sf.prepare_sequence([gray], fps=30)
        self.assertEqual(images, [])
        self.assertEqual(qc["frames"][0]["reason"], "blur")
        _, _, qc = sf.prepare_sequence([self.base], fps=30, exclude=[(0, 0, 1, 1)])
        self.assertEqual(qc["frames"][0]["reason"], "masked")

    def test_stationary_caption_does_not_join_cuts(self):
        second = self.texture(240, 424)
        second[:52] = self.base[:52]
        _, _, qc = sf.prepare_sequence([self.base, second], fps=5)
        self.assertTrue(qc["frames"][1]["cut"])
        self.assertEqual(len(qc["shots"]), 2)

    def test_two_static_depth_planes_in_a_pan(self):
        # Simulate two ranges under lateral camera translation. The two
        # speeds alone must not cause a whole plane to be masked.
        far = self.texture(240, 424)
        frames = []
        for i in range(4):
            im = np.roll(self.base, i*15, axis=1)
            im[:120] = np.roll(far, i*20, axis=1)[:120]
            frames.append(im)
        _, masks, qc = sf.prepare_sequence(frames, fps=5)
        self.assertEqual(qc["indices"], [0, 1, 2, 3])
        for mask in masks:
            for layer in (mask[:120], mask[120:]):
                self.assertGreater(np.mean(layer == 255), .8)

    def test_dynamic_expansion_with_camera_motion(self):
        patch_image = self.texture(74, 83)
        frames, foreground = [], []
        for j in range(4):
            image = np.roll(self.base, 4*j, axis=1)
            x, y = 65+11*j, 70+3*j
            moving = np.zeros(image.shape[:2], dtype=bool)
            moving[y:y+74, x:x+83] = True
            image[moving] = patch_image.reshape(-1, 3)
            foreground.append(moving)
            frames.append(image)
        reference = [f.copy() for f in frames]
        images, masks, qc = sf.prepare_sequence(frames, fps=5)
        self.assertEqual(qc["indices"], [0, 1, 2, 3])
        for i, mask in enumerate(masks):
            np.testing.assert_array_equal(images[i], reference[i])
            self.assertGreater(np.mean(mask[foreground[i]] == 0), .78)
            self.assertGreater(np.mean(mask[~foreground[i]] == 255), .9)
            self.assertGreater(qc["frames"][i]["dynamic_fraction"], .02)

    def test_video_exact_frame_mode(self):
        cap = Capture(self.base)
        ids = [1, 5, 12, 18]
        with patch.object(sf.cv, "VideoCapture", return_value=cap):
            frames, masks, qc = sf.prepare_video(
                __file__, indices=ids, per_frame={5: [(.4, 0., .6, 1.)]})
        self.assertTrue(cap.released)
        self.assertEqual(cap.seeks, [])
        self.assertEqual(cap.decoded, ids)
        self.assertEqual(qc["indices"], ids)
        self.assertTrue(masks[0][120, 212])
        self.assertFalse(masks[1][120, 212])
        for i, frame in zip(ids, frames):
            np.testing.assert_array_equal(frame, np.roll(self.base, i, axis=1))

    def test_video_half_open_interval_and_cap(self):
        cap = Capture(self.base)
        with patch.object(sf.cv, "VideoCapture", return_value=cap):
            _, _, qc = sf.prepare_video(__file__, start=.2, end=1.2,
                                        sample_fps=10., max_frames=5)
        self.assertTrue(cap.released)
        self.assertEqual(cap.decoded, [6, 12, 18, 24, 30])
        self.assertEqual(qc["sampled_frames"], 5)
        self.assertEqual(qc["nominal_sample_fps"], 5.)
        self.assertNotIn(__file__, json.dumps(qc, allow_nan=False))

    def test_no_partial_explicit_sequence(self):
        cap = Capture(self.base)
        with patch.object(sf.cv, "VideoCapture", return_value=cap):
            with self.assertRaises(ValueError):
                sf.prepare_video(__file__, indices=[1, 5, 62])
        self.assertTrue(cap.released)

    def test_bad_inputs_fail_closed(self):
        for kw in (dict(indices=[0, 0]), dict(indices=[1, -2]), dict(indices=[.3, 1]),
                   dict(shot=6), dict(roi=[(.5, .5)]), dict(exclude=[(0, 0, 2, 1)])):
            with self.subTest(kw=kw), self.assertRaises(ValueError):
                sf.prepare_sequence([self.base]*2, fps=30, **kw)
        with self.assertRaises(ValueError):
            sf.prepare_video(__file__, indices=[3], start=1)
        with self.assertRaises(ValueError):
            sf.prepare_sequence([self.base], fps=0)


class IsolationTests(unittest.TestCase):
    def test_outside_pixels_cannot_affect_motion_at_other_scales(self):
        rng = np.random.default_rng(9)
        image = rng.integers(0,256,(360,640,3),dtype=np.uint8)
        other = image.copy()
        # Capture rolls each row right by up to nine pixels. The last
        # columns wrap into the visible left edge and must stay unchanged.
        image[:,331:-10] = 127
        # The right-hand noise stays outside the ROI for every selected frame.
        def run(im):
            with patch.object(cv,"VideoCapture",return_value=Capture(im)):
                return sf.prepare_video(__file__,indices=[0,3,6,9],max_side=320,
                                        roi=[0.,0.,.5,1.],isolate=True)
        a,m,q = run(image)
        b,n,r = run(other)
        self.assertEqual(q,r)
        self.assertGreater(len(a),0)
        self.assertEqual(q["rotation_metadata_deg"],90)
        self.assertTrue(q["decoder_auto_rotates"])
        self.assertTrue(q["static_pixels_isolated"])
        for x,y in zip(a+m,b+n,strict=True):
            self.assertTrue(np.array_equal(x,y))

    def test_neutral_border_and_immutable_source(self):
        mask = np.zeros((12,22),np.uint8)
        mask[:,10:] = 255
        src = np.full((12,22,3),226,np.uint8)
        isolated = sf.isolate_pixels(src,mask)
        self.assertTrue((isolated[:,:10]==127).all())
        self.assertTrue((isolated[:,-1]==226).all())
        self.assertTrue((src==226).all())


if __name__ == "__main__":
    unittest.main()
