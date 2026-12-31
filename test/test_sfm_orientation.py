"""Video orientation locks on synthetic frames, with no codecs or media files."""
import contextlib
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import cv2 as cv
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import solve_views as cli
from test_sfm_frames import Capture


class HalfTurn(Capture):
    """Simulate OpenCV automatically applying a 180 degree display rotation."""
    def get(self, prop):
        if prop == cv.CAP_PROP_ORIENTATION_META:
            return 180.
        return super().get(prop)

    def retrieve(self):
        ok, image = super().retrieve()
        return ok, cv.rotate(image, cv.ROTATE_180)


class OrientationTests(unittest.TestCase):
    def setUp(self):
        self.base = np.random.default_rng(19).integers(0, 256, (160,240,3), np.uint8)
        self.config = dict(indices=[0,4,8], size=[240,160], dynamic=False, roi=[0,0,1,.6])
        self.lock = dict(rotation_metadata_deg=180, decoder_auto_rotates=True)
        self.old = dict(self.lock, rotation_metadata_deg=0)
        pts = [dict(view=i, id="corner", uv=[x,115.])
               for i,x in zip(self.config["indices"], [140.,120.,100.])]
        self.checks = dict(support=[pts[0],pts[2]], observed=[pts[1]])
        self.pose = dict(ok=True, reason="ok", report={}, registered=[0,1,2], failed=[],
                         principal_px=[120.,80.], focal_px=100., k1=0.,
                         R=np.tile(np.eye(3),(3,1,1)),
                         t=np.array([[1,0,0],[0,0,0],[-1,0,0]]))

    def test_stale_training_never_becomes_hand_fallback(self):
        for lock in (self.old, dict(self.lock, decoder_auto_rotates=False)):
            config = dict(self.config, **lock, training=[dict(id="A", view=0, uv=[30,60])])
            stream = io.StringIO()
            with self.subTest(lock=lock), contextlib.redirect_stdout(stream), \
                 patch.object(cv,"VideoCapture",return_value=HalfTurn(self.base)), \
                 patch.object(cli,"_read",return_value=config) as read, \
                 patch.object(cli,"solve_tracks") as hand, patch.object(cli,"solve_video") as auto:
                code = cli.main(["video",__file__,"--config","train.json","--checks","held.json"])
                self.assertEqual(code,2)
                self.assertIn("orientation",json.loads(stream.getvalue())["reason"])
                self.assertNotIn("fallback",stream.getvalue())
                self.assertNotIn(__file__,stream.getvalue())
                read.assert_called_once_with(Path("train.json"))
                hand.assert_not_called()
                auto.assert_not_called()

    def test_stale_check_fails_after_fit_before_prediction(self):
        for lock in (self.old, dict(self.lock, decoder_auto_rotates=False),
                     {"rotation_metadata_deg":180}):
            events = []
            def read(path):
                events.append("read")
                return dict(self.checks, **lock)
            def fit(*args, **kwargs):
                events.append("fit")
                return self.pose
            with self.subTest(lock=lock), \
                 patch.object(cv,"VideoCapture",return_value=HalfTurn(self.base)), \
                 patch.object(cli,"_read",side_effect=read), \
                 patch.object(cli,"solve_video",side_effect=fit), \
                 patch.object(cli,"predict_video") as predict:
                with self.assertRaises(cli.InputError):
                    cli.solve_clip(__file__,self.config,checks="held.json")
                self.assertEqual(events,["fit","read"])
                predict.assert_not_called()

    def test_matching_locks_preserve_legacy_result_and_pixels(self):
        results = []
        for train,held in (({},{}),(self.lock,{}),({},self.lock),(self.lock,self.lock)):
            with patch.object(cv,"VideoCapture",return_value=HalfTurn(self.base)), \
                 patch.object(cli,"_read",return_value=dict(self.checks,**held)), \
                 patch.object(cli,"solve_video",return_value=self.pose) as fit:
                result = cli.solve_clip(__file__,dict(self.config,**train),checks="held.json")
                # The top rows are inside the ROI and have been rotated exactly once.
                np.testing.assert_array_equal(fit.call_args.args[0][0][:40],self.base[::-1,::-1][:40])
                self.assertEqual(result["sampling"]["output_size"],[240,160])
                self.assertEqual(result["sampling"]["rotation_metadata_deg"],180.)
                self.assertIs(result["sampling"]["decoder_auto_rotates"],True)
                self.assertLess(result["evaluation"]["coverage"]["automatic"]["median_px"],1e-7)
                results.append(cli.serialise(result))
        self.assertEqual(len(set(results)),1)

    def test_invalid_or_unavailable_orientation(self):
        for lock in ({"decoder_auto_rotates":True},{"rotation_metadata_deg":180},
                     dict(self.lock,decoder_auto_rotates=1),dict(self.lock,rotation_metadata_deg=None),
                     dict(self.lock,rotation_metadata_deg=False),dict(self.lock,rotation_metadata_deg="180"),
                     dict(self.lock,rotation_metadata_deg=float("nan"))):
            with self.subTest(lock=lock), patch.object(cli,"prepare_video") as decode:
                with self.assertRaises(cli.InputError):
                    cli.solve_clip(__file__,dict(self.config,**lock))
                decode.assert_not_called()
        for missing in self.lock:
            qc = dict(self.lock, indices=[], output_size=self.config["size"])
            qc[missing] = None
            with patch.object(cli,"prepare_video",return_value=([],[],qc)):
                with self.assertRaises(cli.InputError):
                    cli.solve_clip(__file__,dict(self.config,**self.lock))


if __name__ == "__main__":
    unittest.main()
