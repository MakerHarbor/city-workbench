"""Fully synthetic, in-memory checks for local stereo orchestration."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import cv2 as cv
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import sfm_stills as stills  # noqa: E402


def make_scene():
    w, h = 448, 320
    rng = np.random.default_rng(903)
    a = cv.resize(rng.integers(20, 236, (80, 112), np.uint8), (w, h), interpolation=cv.INTER_CUBIC)
    b = np.zeros_like(a)
    for rows, d in [(slice(0, 160), 52), (slice(160, 320), 26)]:
        b[rows, :-d] = a[rows, d:]
    b = np.clip(b + rng.normal(0., 1.4, a.shape), 0, 255).astype(np.uint8)
    cams = [dict(fx_px=520., rotation_cw=np.eye(3).tolist(),
                 position=[.4*v, 0., 0.], principal_px=[223.5, 159.5]) for v in range(2)]
    cfg = dict(cameras=cams, sizes=[[w, h]]*2, roi=(.08, 0, .92, 1),
               exclude=[(0., .45, 1., .55)], max_points=62)
    return [a, b], cfg


def mark(name, x, y, z, v):
    return dict(id=name, view=v, uv=[x - 208*v/z, y],
                xyz=[(x-223.5)*z/520, (y-159.5)*z/520, z])


def solve(images, config, checks=None, **options):
    encoded = [cv.imencode(".png", im)[1].tobytes() for im in images]
    check_file = "private-checks.json" if checks is not None else None
    with patch.object(Path, "read_bytes", side_effect=encoded), \
         patch.object(Path, "read_text", return_value=json.dumps(checks)) as load:
        out = stills.solve_stills(["private-image-A.png", "private-image-B.png"],
                                  config, checks=check_file, **options)
    assert "private" not in json.dumps(out, allow_nan=False)
    return out, load.call_count


class RelativeDepth:
    def __init__(self, flat=False):
        self.flat = flat
        self.calls = 0

    def predict(self, bgr):
        self.calls += 1
        raw = np.ones(bgr.shape[:2], np.float32)
        if not self.flat:
            raw[:len(raw)//2] = 2.
        return raw


def prepared():
    images, config = make_scene()
    config["max_side"] = 224
    config["anchors"] = [mark(f"anchor-{i}", x, y, z, v)
                         for i, (x, y, z) in enumerate([(178, 85, 4), (282, 92, 4), (250, 244, 8)])
                         for v in (0, 1)]
    checks = {"observed": [mark("private-target", 200, 151, 4., v) for v in (0, 1)]}
    return images, config, checks


class StillsTests(unittest.TestCase):
    def test_withheld_score_and_opt_in_geometry(self):
        images, config, checks = prepared()
        # An impossible negative-depth request stays in the denominator.
        checks["observed"].append(dict(id="behind", view=0, uv=[156, 151], xyz=[0, 1, -1]))
        result, reads = solve(images, config, checks)
        self.assertTrue(result["ok"], result)
        self.assertEqual(reads, 1)
        self.assertNotIn("geometry", result)
        self.assertEqual(result["selected"], "baseline")
        self.assertEqual(result["scale"]["units"], "seed")
        self.assertEqual(result["warnings"], [])
        self.assertFalse(result["matching"]["similarity"]["ambiguous"])
        ev = result["evaluation"]
        self.assertEqual(set(ev["methods"]), {"seed", "baseline"})
        self.assertEqual(ev["shared_count"], 2)
        self.assertAlmostEqual(ev["shared_coverage"], 2/3)
        self.assertEqual(ev["methods"]["baseline"]["total"], 3)
        self.assertLess(ev["paired"]["baseline"]["p95_px"], .15)
        self.assertLess(ev["paired"]["seed"]["p95_px"], 1e-8)
        result, reads = solve(images, config, geometry=True)
        self.assertTrue(result["ok"])
        self.assertEqual(reads, 0)
        g = result["geometry"]
        self.assertEqual(len(g["cameras"]), 2)
        self.assertEqual(len(g["points"]), result["baseline"]["accepted"])
        uv = np.asarray(g["uv"])
        expected = np.where(uv[0, :, 1] < 160, 4., 8.)
        z = np.asarray(g["points"])[:, 2]
        self.assertEqual(set(expected), {4., 8.})
        self.assertLess(np.percentile(np.abs(z - expected), 95), .11)
        self.assertTrue(np.min(g["angles"]) >= 1.25)

    def test_individual_limits_keep_the_calibration_frame(self):
        images, config, checks = prepared()
        with patch.object(stills.sfm_frames,"prepare_images",return_value=(
                images,[np.full(im.shape[:2],255,np.uint8) for im in images],{})):
            sizes = np.array(config["sizes"])
            _,_,_,guard = stills._prepare([None,None],dict(config,max_side=[224,192]),sizes)
            self.assertEqual([max(q["working_size"]) for q in guard],[224,192])
            for limit in ([224],[224,False],[224,1],[224,None,224]):
                with self.assertRaises(stills._Reject):
                    stills._prepare([None,None],dict(config,max_side=limit),sizes)

    def test_hidden_pixels_cannot_reach_features_or_depth(self):
        images, config, checks = prepared()
        config["per_frame"] = {"0": [[.30, .22, .34, .29]], 1: [[.53, .64, .57, .69]]}
        altered = [im.copy() for im in images]
        _, masks, _ = stills.sfm_frames.prepare_images(
            [cv.cvtColor(im, cv.COLOR_GRAY2BGR) for im in images],
            roi=config["roi"], exclude=config["exclude"], per_frame=config["per_frame"])
        for im, allowed in zip(altered, masks):
            im[allowed == 0] = 255 - im[allowed == 0]
        matcher = stills.sfm_pair.match_pair
        feature_inputs, depth_inputs = [], []
        def spy(inputs, detectors, *args, **kwargs):
            feature_inputs.extend(inputs)
            sift = cv.SIFT_create(contrastThreshold=.014, edgeThreshold=12)
            for image, detector, mask in zip(inputs, detectors, masks):
                blocked = cv.resize((mask == 0).astype(np.float32), image.shape[1::-1],
                                    interpolation=cv.INTER_AREA) > 0
                self.assertTrue(np.all(image[blocked] == 127))
                distance = cv.distanceTransform((~blocked).astype(np.uint8), cv.DIST_L2,
                                                cv.DIST_MASK_PRECISE)
                pts, _ = sift.detectAndCompute(cv.cvtColor(image, cv.COLOR_BGR2GRAY), detector)
                self.assertGreater(len(pts), 20)
                for pt in pts:
                    x, y = map(round, pt.pt)
                    self.assertGreater(distance[y, x], 5.31 * pt.size + 7)
            return matcher(inputs, detectors, *args, **kwargs)
        class InspectDepth(RelativeDepth):
            def predict(self, bgr):
                depth_inputs.append(bgr.copy())
                return super().predict(bgr)
        with patch.object(stills.sfm_pair, "match_pair", side_effect=spy):
            original, _ = solve(images, config, checks, model=InspectDepth(), geometry=True)
            changed, _ = solve(altered, config, checks, model=InspectDepth(), geometry=True)
        self.assertTrue(original["ok"])
        self.assertTrue(changed["ok"])
        self.assertEqual(len(feature_inputs), 4)
        self.assertEqual(len(depth_inputs), 4)
        for i in range(4):
            np.testing.assert_array_equal(feature_inputs[i], depth_inputs[i])
            np.testing.assert_array_equal(feature_inputs[i], feature_inputs[i % 2])
        for view in original["feature_guard"]:
            self.assertGreater(view["footprint_rejections"], 0)
            self.assertGreater(view["detector_candidates"], view["footprint_rejections"])
        np.testing.assert_allclose(original["geometry"]["points"],
                                   changed["geometry"]["points"], atol=1e-9)
        self.assertEqual(original["matching"], changed["matching"])
        self.assertEqual(original["selected"], changed["selected"])

    def test_masks_cannot_turn_a_blank_plane_into_texture(self):
        image = np.full((320, 448, 3), 255, np.uint8)
        allowed = np.full(image.shape[:2], 255, np.uint8)
        for x in range(40, 420, 70):
            for y in range(30, 290, 64):
                cv.rectangle(allowed, (x, y), (x+25, y+25), 0, -1)
        clean = stills.sfm_frames.isolate_pixels(image, allowed)
        detector, guard = stills._feature_mask(clean, allowed)
        sift = cv.SIFT_create(contrastThreshold=.014, edgeThreshold=12)
        pts, _ = sift.detectAndCompute(cv.cvtColor(clean, cv.COLOR_BGR2GRAY), detector)
        self.assertGreater(guard["detector_candidates"], 0)
        self.assertEqual(guard["detector_candidates"], guard["footprint_rejections"])
        self.assertFalse(pts)

    def test_independent_file_opened_after_all_fits(self):
        images, config, checks = prepared()
        model = RelativeDepth()
        fits, seen = [], []
        original = stills.sfm_pair.refine_cameras
        def spy(uv, xyz, cameras, anchors, **kwargs):
            fits.append((uv.copy(), xyz.copy(), kwargs.get("weights")))
            return original(uv, xyz, cameras, anchors, **kwargs)
        def read(*args, **kwargs):
            seen.append((len(fits), model.calls))
            return json.dumps(checks)
        encoded = [cv.imencode(".png", im)[1].tobytes() for im in images]
        with patch.object(Path, "read_bytes", side_effect=encoded), \
             patch.object(Path, "read_text", side_effect=read), \
             patch.object(stills.sfm_pair, "refine_cameras", side_effect=spy):
            out = stills.solve_stills(["a.png", "b.png"], config,
                                      checks="reserved.json", model=model)
        self.assertTrue(out["ok"], out)
        self.assertTrue(out["depth"]["accepted"], out["depth"])
        self.assertEqual(out["selected"], "depth")
        self.assertEqual(seen, [(3, 2)])
        self.assertEqual(set(out["evaluation"]["paired"]),
                         {"seed", "baseline", "depth_control", "depth"})
        np.testing.assert_array_equal(fits[1][0], fits[2][0])
        np.testing.assert_array_equal(fits[1][1], fits[2][1])
        self.assertIsNone(fits[1][2])
        self.assertTrue(np.all(fits[2][2] > 0))
        self.assertEqual(out["depth"]["fusion"]["kept"], len(fits[2][2]))

    def test_failure_keeps_unaided_solution(self):
        images, config, checks = prepared()
        class Broken:
            def predict(self, image):
                raise RuntimeError("private-model-path")
        baseline, _ = solve(images, config, geometry=True)
        for model, reason in [(RelativeDepth(flat=True), "failed_depth_calibration"),
                              (Broken(), "depth_or_refit_failure")]:
            result, _ = solve(images, config, checks, model=model, geometry=True)
            self.assertTrue(result["ok"])
            self.assertFalse(result["depth"]["accepted"])
            self.assertEqual(result["depth"]["reason"], reason)
            self.assertEqual(result["selected"], "baseline")
            self.assertEqual(set(result["evaluation"]["methods"]), {"seed", "baseline"})
            np.testing.assert_allclose(result["geometry"]["points"],
                                       baseline["geometry"]["points"], atol=1e-9)

    def test_shared_training_information_rejected(self):
        images, config, checks = prepared()
        train = config["anchors"][0]
        check = checks["observed"][0]
        for row, reason in [
            (dict(check, id=train["id"]), "reused_training_id"),
            (dict(check, id="  ＡＮＣＨＯＲ-０  "), "reused_training_id"),
            (dict(check, id="a\u200bnchor-0"), "invalid_observation_id"),
            (dict(check, role="fit"), "invalid_observation_role"),
            (dict(check, split="train"), "invalid_observation_role"),
            (dict(check, xyz=train["xyz"]), "reused_training_xyz"),
            (dict(check, uv=train["uv"]), "reused_training_pixel"),
            (dict(check, uv=[200., 90.]), "unmasked_check"),
            # Outside explicit polygons but inside the detector's 10px buffer.
            (dict(check, uv=[200., 141.]), "unmasked_check"),
        ]:
            with self.subTest(reason=reason):
                result, reads = solve(images, config, {"observed": [row]}, geometry=True)
                self.assertEqual(reads, 1)
                self.assertFalse(result["ok"])
                self.assertEqual(result["reason"], reason)
                self.assertNotIn("geometry", result)

    def test_rejects_undeclared_fields_and_holdouts_before_image_access(self):
        _, config, checks = prepared()
        a = config["anchors"][0]
        c1, c2 = config["cameras"]
        for change, reason in [
            (checks, "invalid_fields"),
            (dict(checks=checks), "invalid_fields"),
            (dict(anchors=[dict(a, holdout=True)]), "invalid_fields"),
            (dict(anchors=[dict(a, role="check")]), "invalid_observation_role"),
            (dict(anchors=[dict(a, role="fit", split="test")]), "invalid_observation_role"),
            (dict(anchors=[dict(a, split=None)]), "invalid_observation_role"),
            (dict(anchors=[dict(a, id=" \u3000 ")]), "invalid_observation_id"),
            (dict(anchors=[dict(a, id=False)]), "invalid_observation_id"),
            (dict(anchors=[a, dict(a, id="  Ａnchor-０ ")]), "duplicate_observation"),
            (dict(anchors=[a, dict(a, id="  Ａnchor-０ ", view=1)]), "ambiguous_observation_id"),
            (dict(cameras=[c1, dict(c2, fy_px=570.)]), "invalid_fields"),
            (dict(cameras=[c1, dict(c2, fx_px=True)]), "invalid_number"),
            (dict(cameras=[c1, dict(c2, position=[.4, False, 0.])]), "invalid_number"),
            (dict(anchors=[dict(a, uv=["178", 85])]), "invalid_number"),
            (dict(sizes=[["448", 320], [448, 320]]), "invalid_number"),
            (dict(per_frame={"2": []}), "invalid_per_frame"),
            (dict(per_frame={0: [], "0": []}), "invalid_per_frame"),
        ]:
            with self.subTest(change=change), patch.object(Path, "read_bytes") as image, \
                 patch.object(Path, "read_text") as heldout:
                result = stills.solve_stills(["a.png", "b.png"], dict(config, **change),
                                             checks="check.json")
                self.assertFalse(result["ok"])
                self.assertEqual(result["reason"], reason)
                image.assert_not_called()
                heldout.assert_not_called()

    def test_declared_roles_and_strict_check_document(self):
        images, config, checks = prepared()
        config["anchors"] = [dict(a, role="train", split="fit") for a in config["anchors"]]
        checks["observed"] = [dict(a, role="check", split="holdout") for a in checks["observed"]]
        good, _ = solve(images, config, checks)
        self.assertTrue(good["ok"], good)
        bad, _ = solve(images, config, dict(checks, anchors=[]))
        self.assertFalse(bad["ok"])
        self.assertEqual(bad["reason"], "invalid_fields")
        encoded = [cv.imencode(".png", im)[1].tobytes() for im in images]
        duplicate = '{"observed": [], "observed": ' + json.dumps(checks["observed"]) + '}'
        with patch.object(Path, "read_bytes", side_effect=encoded), \
             patch.object(Path, "read_text", return_value=duplicate):
            bad = stills.solve_stills(["a.png", "b.png"], config, checks="check.json")
        self.assertFalse(bad["ok"])
        self.assertEqual(bad["reason"], "duplicate_check_field")

    def test_no_validation_file_on_failed_geometry(self):
        images, config, checks = prepared()
        for change in [dict(min_ray=18.), dict(max_points=5),
                       dict(sizes=[[900, 900], [900, 900]]), dict(max_side=3)]:
            out, reads = solve(images, dict(config, **change), checks)
            self.assertFalse(out["ok"])
            self.assertEqual(reads, 0)
        with patch.object(stills.sfm_pair, "match_pair",
                          return_value=(np.ones((2, 25, 2)), np.ones((25, 3)), {})):
            result, reads = solve(images, config, checks)
        self.assertEqual(result["reason"], "concentrated_tracks")
        self.assertFalse(result["ok"])
        self.assertEqual(reads, 0)

    def test_bad_seeds_invalid_ids_and_noninvertible_rays(self):
        images, config, checks = prepared()
        first, second = config["cameras"]
        for change, reason in [
            (dict(cameras=[first, first]), "coincident_seeds"),
            (dict(cameras=[first, dict(second, k1=-.5)]), "unstable_radial_inverse"),
            (dict(cameras=[first, dict(second, fx_px=-1)]), "unusable_camera"),
            (dict(anchors=config["anchors"]*2), "duplicate_observation"),
        ]:
            out, reads = solve(images, dict(config, **change), checks)
            self.assertFalse(out["ok"])
            self.assertEqual(out["reason"], reason)
            self.assertEqual(reads, 0)

    def test_rotation_cannot_become_stereo_via_an_assumed_baseline(self):
        images, config = make_scene()
        config.update(max_side=224, max_points=96)
        # Same optical centre, true pure rotation but a wrong seed translation.
        K = np.array([[520., 0., 223.5], [0., 520., 159.5], [0., 0., 1.]])
        rotation = cv.Rodrigues(np.array([0., -.105, 0.]))[0]
        images[1] = cv.warpPerspective(images[0], K @ rotation @ np.linalg.inv(K), (448, 320))
        out, _ = solve(images, config)
        self.assertFalse(out["ok"])
        self.assertIn(out["reason"], {"rotation_explains_tracks", "insufficient_geometric_matches",
                                      "concentrated_tracks", "unreliable_geometry"})

    def test_calibrated_planar_stereo_is_distinct_from_a_pan(self):
        images, config = make_scene()
        config.update(max_side=224, max_points=96)
        rng = np.random.default_rng(934)
        b = np.roll(images[0], -26, axis=1)
        images[1] = np.clip(b + rng.normal(0., .6, b.shape), 0, 255).astype(np.uint8)
        out, _ = solve(images, config, geometry=True)
        self.assertTrue(out["ok"], out.get("reason"))
        self.assertAlmostEqual(np.median(out["geometry"]["z"]), 8., delta=.1)
        self.assertGreater(out["baseline"]["rotation_residual_p90_px"], .75)
        self.assertIn("zoom_or_plane_ambiguous", out["warnings"])

    def test_digital_zoom_mimics_approach_to_a_plane(self):
        images, config = make_scene()
        config.update(max_side=288, max_points=72)
        zoom = 1.12
        homography = np.diag([zoom, zoom, 1.])
        homography[:2, 2] = np.array([223.5, 159.5]) * (1-zoom)
        images[1] = cv.warpPerspective(images[0], homography, (448, 320))
        config["cameras"][1]["position"] = [0., 0., 8 * (1-1/zoom)]
        out, _ = solve(images, config)
        self.assertTrue(out["ok"], out)
        self.assertLess(out["baseline"]["train_feature_p95_px"], .2)
        self.assertIn("zoom_or_plane_ambiguous", out["warnings"])
        similarity = out["matching"]["similarity"]
        self.assertTrue(similarity["ambiguous"])
        self.assertAlmostEqual(similarity["scale"], zoom, delta=.002)
        self.assertLess(similarity["p90_px"], .4)
        # Correct focal metadata exposes the missing translational parallax.
        config["cameras"][1]["fx_px"] *= zoom
        corrected, _ = solve(images, config)
        self.assertFalse(corrected["ok"])
        self.assertIn(corrected["reason"], {"rotation_explains_tracks",
                                            "insufficient_geometric_matches"})

    def test_validation_coordinates_never_choose_solution(self):
        images, config, checks = prepared()
        shifted = {"observed": [dict(c, uv=[c["uv"][0]+31., c["uv"][1]])
                                for c in checks["observed"]]}
        a, _ = solve(images, config, checks, model=RelativeDepth(), geometry=True)
        b, _ = solve(images, config, shifted, model=RelativeDepth(), geometry=True)
        self.assertTrue(a["ok"] and b["ok"])
        self.assertEqual(a["selected"], b["selected"])
        np.testing.assert_allclose(a["geometry"]["points"], b["geometry"]["points"])
        self.assertGreater(b["evaluation"]["paired"][b["selected"]]["median_px"], 30.)
        self.assertLess(a["evaluation"]["paired"][a["selected"]]["median_px"], .2)


if __name__ == "__main__":
    unittest.main()
