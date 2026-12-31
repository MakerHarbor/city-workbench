"""Local anchored stereo fit and post-fit evaluation on unseen coordinates.

Training config: two cameras (see sfm_pair), two [width, height] calibration
sizes, optional anchors [{id, view, xyz, uv, sigma_px}], normalized masks
(roi, exclude, per_frame), max_side (default 1600, null preserves source),
max_points, min_ray, max_error. Coordinates are calibration pixels throughout.
Depth support only changes the weight of existing two-view measurements.
Optional role and split are train/fit for anchors and check/validation/
heldout/holdout/test for independent observations. Unknown fields fail closed.

Independent checks use a separate JSON file with an observed list in the
same format as anchors. Mask the reserved regions in the training config
BEFORE measurement. Never seed poses, scales or tuning from check data.
Only validate externally fixed XYZ. A two-image fit inherits the units and
limitations of its training frame, including any unverified camera scale.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import unicodedata

import cv2 as cv
import numpy as np

import sfm_check
import sfm_depth
import sfm_frames
import sfm_pair


class _Reject(ValueError):
    """Path-free code suitable for the public diagnostic."""


def _require(condition, reason):
    if not condition:
        raise _Reject(reason)


def _fields(item, required, optional=()):
    _require(isinstance(item, dict) and set(required) <= item.keys()
             and item.keys() <= set(required).union(optional), "invalid_fields")


def _check_config(config):
    _fields(config, ("cameras", "sizes"), ("anchors", "roi", "exclude", "per_frame",
                                           "max_side", "max_points", "min_ray", "max_error"))
    _require(isinstance(config["cameras"], (tuple, list)) and len(config["cameras"]) == 2,
             "expected_two_cameras")
    _require(isinstance(config.get("exclude", ()), (tuple, list)), "invalid_exclusions")
    local = config.get("per_frame")
    if local is not None:
        _require(isinstance(local, dict)
                 and all(type(k) in (int, str) and str(k) in ("0", "1")
                         and isinstance(v, (tuple, list)) for k, v in local.items())
                 and len({str(k) for k in local}) == len(local), "invalid_per_frame")


def _number(value):
    _require(isinstance(value, (int, float, np.integer, np.floating))
             and not isinstance(value, bool) and math.isfinite(value), "invalid_number")
    return float(value)


def _numeric_array(data):
    # np.asarray(..., float) alone silently accepts JSON strings and booleans,
    # even inside a rotation, calibration size or image coordinate.
    raw = np.asarray(data, dtype=object)
    return np.asarray([_number(x) for x in raw.flat], dtype=float).reshape(raw.shape)


def _vector(data, count):
    v = _numeric_array(data)
    _require(v.shape == (count,), "invalid_coordinate")
    return v


def _camera(c, size):
    # sfm_pair checks orthogonality, handedness and finite positive focal.
    _fields(c, ("position", "principal_px", "rotation_cw", "fx_px"), ("k1",))
    cam = dict(position=_vector(c["position"], 3), principal_px=_vector(c["principal_px"], 2),
               rotation_cw=_numeric_array(c["rotation_cw"]), fx_px=_number(c["fx_px"]),
               k1=_number(c.get("k1", 0.)))
    pp = cam["principal_px"]
    corners = np.array([[0, 0], [size[0]-1, 0], [0, size[1]-1], size-1])
    query = pp + (corners - pp)[:, None, :] * np.linspace(0, 1, 21)[None, :, None]
    try:
        rays = sfm_pair.rays(query.reshape(-1, 2), cam)
    except ValueError:
        raise _Reject("unusable_camera") from None
    # Detect radial fold-over and fixed-point inversions that silently stall.
    radial = cam["k1"] * np.sum(rays*rays, axis=1)
    back = pp + cam["fx_px"] * rays * (1 + radial[:, None])
    err = np.max(np.linalg.norm(back-query.reshape(-1, 2), axis=1))
    _require(np.all(1+3*radial > 0) and err < .05, "unstable_radial_inverse")
    return cam


def _identifier(value):
    _require(type(value) in (int, str), "invalid_observation_id")
    key = unicodedata.normalize("NFKC", str(value)).casefold()
    _require(key.strip() and not any(unicodedata.category(ch).startswith("C") for ch in key),
             "invalid_observation_id")
    return " ".join(key.split())


def _rows(rows, sizes, tolerance, *, checks=False):
    result, coordinates, names, used = [], {}, {}, set()
    _require(isinstance(rows, (tuple, list)), "invalid_observation_list")
    roles = ("check", "validation", "heldout", "holdout", "test") if checks else ("train", "fit")
    for row in rows:
        _fields(row, ("id", "view", "xyz", "uv"), ("sigma_px", "role", "split"))
        _require(all(row[k] in roles for k in ("role", "split") if k in row),
                 "invalid_observation_role")
        v, key = row["view"], _identifier(row["id"])
        _require(type(v) is int and v in (0, 1), "invalid_observation_id")
        _require((v, key) not in used, "duplicate_observation")
        _require(names.setdefault(key, row["id"]) == row["id"], "ambiguous_observation_id")
        used.add((v, key))
        xyz, uv = _vector(row["xyz"], 3), _vector(row["uv"], 2)
        sigma = _number(row.get("sigma_px", 2.))
        _require(sigma > 0 and np.all(uv >= 0) and np.all(uv < sizes[v]), "invalid_observation")
        if key in coordinates:
            _require(np.linalg.norm(xyz-coordinates[key]) <= tolerance, "inconsistent_xyz")
        else:
            _require(not any(np.linalg.norm(xyz-a) <= tolerance for a in coordinates.values()),
                     "aliased_observation")
        coordinates[key] = xyz
        _require(not any(a["view"] == v and np.linalg.norm(uv-a["uv"]) < .5 for a in result),
                 "duplicate_observation_pixel")
        result.append(dict(view=v, id=key, xyz=xyz, uv=uv, sigma_px=sigma))
    return result


def _feature_mask(image, allowed):
    # SIFT's mask gates centres only. Reject larger supports on the redacted
    # image before the frozen matcher computes any descriptors. Its 4x4 grid
    # and interpolation span a radius up to ~5.31 * KeyPoint.size. Include
    # extra margin for the scale pyramid, gradients, centre rounding and
    # the six-pixel inner taper of sfm_frames.isolate_pixels.
    detector = cv.erode(allowed, np.ones((21, 21), np.uint8),
                        borderType=cv.BORDER_CONSTANT, borderValue=0)
    _require(cv.countNonZero(detector) > 0, "empty_training_region")
    excluded = allowed.size - cv.countNonZero(allowed)
    report = dict(excluded_pixels=excluded, detector_candidates=None, footprint_rejections=0)
    if excluded:
        distance = cv.distanceTransform(allowed, cv.DIST_L2, cv.DIST_MASK_PRECISE)
        sift = cv.SIFT_create(contrastThreshold=.014, edgeThreshold=12)
        points = sift.detect(cv.cvtColor(image, cv.COLOR_BGR2GRAY), detector)
        report["detector_candidates"] = len(points)
        for point in points:
            x, y = map(round, point.pt)
            if distance[y, x] <= 7.5 * point.size + 8:
                cv.circle(detector, (x, y), 1, 0, -1)
                report["footprint_rejections"] += 1
    return detector, report


def _prepare(paths, config, sizes):
    requested = config.get("max_side", 1600)
    limits = requested if isinstance(requested,(tuple,list)) else (requested,requested)
    _require(len(limits) == 2 and all(v is None or type(v) is int and v >= 32 for v in limits),
             "invalid_max_side")
    # Remove excluded pixels at original resolution, before resampling,
    # descriptors, neural inference and any matching statistic.
    raw, original_masks, _ = sfm_frames.prepare_images(
        paths, roi=config.get("roi"), exclude=config.get("exclude", ()),
        per_frame=config.get("per_frame"))
    images, masks, reports = [], [], []
    for v, (photo, allowed) in enumerate(zip(raw, original_masks)):
        limit = limits[v]
        h, w = allowed.shape
        ratio = w / h * sizes[v, 1] / sizes[v, 0]
        _require(abs(ratio-1) <= .005, "calibration_aspect_mismatch")
        clean = photo.copy()
        clean[allowed == 0] = 127
        if limit and max(h, w) > limit:
            scale = limit / max(h, w)
            target = round(w * scale), round(h * scale)
            _require(min(target) >= 8, "resolution_too_small")
            clean = cv.resize(clean, target, interpolation=cv.INTER_AREA)
            blocked = cv.resize((allowed == 0).astype(np.float32), target,
                                interpolation=cv.INTER_AREA)
            allowed = (blocked == 0).astype(np.uint8)*255
        clean = sfm_frames.isolate_pixels(clean, allowed)
        # Leave a buffer around artificial boundaries. Only the original
        # exclusion polygons count as withheld in the independent checks.
        detector, report = _feature_mask(clean, allowed)
        reports.append(dict(report, view=v, working_size=list(clean.shape[1::-1])))
        images.append(clean)
        masks.append(detector)
    return images, masks, original_masks, reports


def _spread(uv, sizes):
    area, conditions = [], []
    for px, size in zip(uv, sizes):
        normalized = px / size
        hull = cv.convexHull(normalized.astype(np.float32))
        area.append(float(cv.contourArea(hull)))
        singular = np.linalg.svd(normalized-normalized.mean(axis=0), compute_uv=False)
        conditions.append(float(singular[1]/max(singular[0], 1e-12)))
    _require(min(area) >= .01 and min(conditions) >= .04, "concentrated_tracks")
    return dict(hull_fraction=area, axis_ratio=conditions)


def _baseline(cameras):
    return float(np.linalg.norm(cameras[1]["position"]-cameras[0]["position"]))


def _similarity(uv, cameras):
    # Fixed focal lengths and k1 define normalized coordinates. A crop/zoom
    # with an incorrect focal seed can mimic motion toward a flat surface.
    # Fit an orientation-preserving 2D similarity, trimming a few outliers
    # once, but report residuals on ALL tracks in second-view pixels.
    a, b = [xy[:, 0] + 1j * xy[:, 1] for xy in
            (sfm_pair.rays(p, c) for p, c in zip(uv, cameras))]
    keep = np.ones(len(a), bool)
    for _ in range(2):
        x, y = a - a[keep].mean(), b - b[keep].mean()
        factor = np.vdot(x[keep], y[keep]) / np.vdot(x[keep], x[keep]).real
        residual = np.abs(y-factor*x) * cameras[1]["fx_px"]
        keep = residual <= np.percentile(residual, 90)
    p50, p90 = np.percentile(residual, [50, 90])
    return dict(scale=float(abs(factor)), median_px=float(p50), p90_px=float(p90),
                ambiguous=bool(p50 <= .5 and p90 <= 1.5))


def _rotation_test(uv, cameras):
    # A supplied translation can assign spurious finite depths to a pan.
    # Test a free proper rotation on observed rays before trusting that prior.
    rays = []
    for p, c in zip(uv, cameras):
        d = np.column_stack((sfm_pair.rays(p, c), np.ones(len(p))))
        rays.append(d / np.linalg.norm(d, axis=1, keepdims=True))
    a, b = rays
    u, _, vt = np.linalg.svd(a.T @ b)
    aligned = a @ (u @ np.diag([1., 1., np.sign(np.linalg.det(u @ vt))]) @ vt)
    angle = np.arctan2(np.linalg.norm(np.cross(aligned, b), axis=1), (aligned*b).sum(axis=1))
    p50, p90 = np.percentile(min(c["fx_px"] for c in cameras)*angle, [50, 90])
    _require(p50 > .30 or p90 > .75, "rotation_explains_tracks")
    return dict(rotation_residual_p50_px=float(p50), rotation_residual_p90_px=float(p90))


def _anchor_fit(anchors, cameras):
    errors = []
    for a in anchors:
        pred, z = sfm_pair.project([a["xyz"]], cameras[a["view"]])
        _require(z[0] > 0, "anchor_behind_camera")
        errors.append(np.linalg.norm(pred[0]-a["uv"])/a["sigma_px"])
    if not errors:
        return None
    _require(np.median(errors) <= 3 and np.percentile(errors, 95) <= 8, "anchor_disagreement")
    return float(np.percentile(errors, 95))


def _fit(uv, xyz, cameras, sizes, anchors, gates, weights=None):
    result = sfm_pair.refine_cameras(uv, xyz, cameras, anchors, weights=weights, **gates)
    refined = [_camera(c, size) for c, size in zip(result["cameras"], sizes)]
    ratio = _baseline(refined) / _baseline(cameras)
    _require(.75 <= ratio <= 1.25, "unstable_scale")
    info = dict(result["report"], **_spread(result["uv"], sizes),
                **_rotation_test(result["uv"], refined),
                baseline_ratio=ratio, anchor_p95_sigma=_anchor_fit(anchors, refined))
    return result, info


def _supported_fit(model, images, sizes, base, uv, xyz, cameras, anchors,
                   gates, methods, info):
    # Convert calibration pixel centres to the actual input image sizes.
    strong = base["angles"] >= max(gates["min_ray"], 1.5)
    _require(strong.sum() >= 24, "insufficient_parallax_support")
    predictions = []
    info["calibrations"] = []
    for v, image in enumerate(images):
        work_uv = (base["uv"][v]+.5) * image.shape[1::-1] / sizes[v] - .5
        raw = model.predict(image)
        _require(np.shape(raw) == image.shape[:2], "depth_size_mismatch")
        cal = sfm_depth.calibrate_depth(raw, work_uv, base["z"][v], valid=strong)
        info["calibrations"].append(cal.report)
        predictions.append(cal.crossfit)
    _require(all(c["accepted"] for c in info["calibrations"]), "failed_depth_calibration")
    keep, weight, fusion = sfm_depth.fuse_depths(np.column_stack(predictions), base["z"].T)
    info["fusion"] = fusion
    _require(keep.sum() >= 24 and keep.mean() >= .6, "insufficient_two_view_support")
    take = np.flatnonzero(base["valid"])[keep]
    # Both ablations start from exactly the original triangulation, matching
    # image tracks, priors, calibration, and masks. Only weights differ.
    args = (uv[:, take], xyz[take], cameras, sizes, anchors, gates)
    control, info["control"] = _fit(*args)
    methods["depth_control"] = control["cameras"]
    weighted, info["candidate"] = _fit(*args, weights=weight[keep])
    methods["depth"] = weighted["cameras"]
    _require(np.array_equal(weighted["valid"], control["valid"]), "changed_track_support")
    a, b = info["control"], info["candidate"]
    _require(b["train_feature_p95_px"] <= 1.10*a["train_feature_p95_px"] + .025,
             "worse_training_residual")
    if anchors:
        baseline = _anchor_fit(anchors, base["cameras"])
        _require(b["anchor_p95_sigma"] <= 1.10*min(baseline, a["anchor_p95_sigma"]) + .025,
                 "worse_anchor_fit")
    info.update(accepted=True, reason="supported")
    return weighted


def _evaluate(checks, anchors, sizes, withheld, tolerance, methods, train_xyz):
    # The only point where validation data become available. This function
    # receives frozen cameras. No optimizer is called here or afterwards.
    def unique(items):
        obj = dict(items)
        _require(len(obj) == len(items), "duplicate_check_field")
        return obj
    payload = json.loads(Path(checks).read_text(encoding="utf-8-sig"), object_pairs_hook=unique)
    _fields(payload, ("observed",))
    observed = _rows(payload["observed"], sizes, tolerance, checks=True)
    _require(observed, "empty_checks")
    training_ids = {row["id"] for row in anchors}
    groups = {}
    requests = []
    for row in observed:
        key, v, uv = row["id"], row["view"], row["uv"]
        _require(key not in training_ids, "reused_training_id")
        _require(np.min(np.linalg.norm(train_xyz-row["xyz"], axis=1)) > tolerance,
                 "reused_training_xyz")
        _require(not any(a["view"] == v and np.linalg.norm(a["uv"]-uv) < .5
                         for a in anchors), "reused_training_pixel")
        mask = withheld[v]
        x, y = (uv+.5) * mask.shape[::-1] / sizes[v] - .5
        i, j = math.floor(x), math.floor(y)
        patch = mask[max(j, 0):j+2, max(i, 0):i+2]
        _require(patch.size and not patch.any(), "unmasked_check")
        # Replace private point labels with opaque group indices.
        row["id"] = groups.setdefault(key, len(groups))
        requests.append(dict(id=row["id"], view=v, xyz=row["xyz"]))
    predictions = {}
    for name, cams in methods.items():
        predictions[name] = []
        for req in requests:
            v = req["view"]
            xy, z = sfm_pair.project([req["xyz"]], cams[v])
            if z[0] > 0 and np.isfinite(xy).all():
                predictions[name].append(dict(id=req["id"], view=v, uv=xy[0].tolist()))
    return sfm_check.paired_scores(observed, predictions)


def _sparse(result):
    cameras = [{k: v.tolist() if isinstance(v, np.ndarray) else float(v)
                for k, v in c.items()} for c in result["cameras"]]
    return dict(cameras=cameras, **{k: result[k].tolist() for k in ("points", "uv", "z", "angles")})


def solve_stills(paths, config, *, model=None, checks=None, geometry=False):
    """Solve one anchored stereo pair, retaining geometry only on opt-in.

    Returns a JSON-compatible dictionary with ok, reason and diagnostics.
    All reported errors are in calibration pixels unless explicitly normalized.
    The optional depth model must already be initialized locally. Failure of
    depth support leaves the baseline untouched. Evaluation never selects
    between methods and reports missing observations as lost coverage.
    Check warnings even on success. An image-space similarity can indicate
    pure digital zoom or a flat plane under a plausible pose prior.
    """
    out = dict(ok=False, reason="invalid_configuration", warnings=[])
    try:
        _check_config(config)
        _require(not isinstance(paths, (str, bytes)), "invalid_configuration")
        paths = list(paths)
        _require(len(paths) == 2 and all(isinstance(p, (str, Path)) for p in paths),
                 "expected_two_local_images")
        _require(checks is None or Path(checks) not in map(Path, paths), "checks_alias_input")
        sizes = _numeric_array(config["sizes"])
        _require(sizes.shape == (2, 2) and np.equal(np.floor(sizes), sizes).all()
                 and np.all(sizes >= 8),
                 "invalid_calibration_sizes")
        cameras = [_camera(c, size) for c, size in zip(config["cameras"], sizes)]
        baseline = _baseline(cameras)
        _require(np.isfinite(baseline) and baseline > 1e-8, "coincident_seeds")
        tolerance = max(1e-9, baseline*1e-6)
        anchors = _rows(config.get("anchors", []), sizes, tolerance)
        out["scale"] = dict(units="seed", seed_baseline=baseline, anchors=len(anchors))
        count = config.get("max_points", 96)
        gates = dict(min_ray=_number(config.get("min_ray", 1.25)),
                     max_error=_number(config.get("max_error", 3.)))
        _require(type(count) is int and 12 <= count <= 256 and .25 <= gates["min_ray"] < 90
                 and 0 < gates["max_error"] < float("inf"), "invalid_gates")
        out["reason"] = "image_or_mask_error"
        images, masks, withheld, out["feature_guard"] = _prepare(paths, config, sizes)
        out["reason"] = "insufficient_geometric_matches"
        uv, xyz, out["matching"] = sfm_pair.match_pair(
            images, masks, sizes, cameras, max_points=count, **gates)
        out["matching"].update(_spread(uv, sizes))
        out["matching"].update(_rotation_test(uv, cameras))
        similarity = _similarity(uv, cameras)
        out["matching"]["similarity"] = similarity
        if similarity["ambiguous"]:
            out["warnings"].append("zoom_or_plane_ambiguous")
        out["reason"] = "unreliable_geometry"
        base, out["baseline"] = _fit(uv, xyz, cameras, sizes, anchors, gates)
        methods = {"seed": cameras, "baseline": base["cameras"]}
        selected = base
        out["selected"] = "baseline"
        depth = dict(requested=model is not None, accepted=False, reason="not_requested")
        out["depth"] = depth
        if model is not None:
            try:
                selected = _supported_fit(model, images, sizes, base, uv, xyz, cameras,
                                          anchors, gates, methods, depth)
                out["selected"] = "depth"
            except _Reject as exc:
                depth["reason"] = str(exc)
            except Exception:
                # Optional provider failures must not leak filenames or
                # invalidate an independently usable geometric solution.
                depth["reason"] = "depth_or_refit_failure"
        if checks is not None:
            out["reason"] = "invalid_checks"
            training = np.vstack([xyz, base["points"], selected["points"]] +
                                 [a["xyz"] for a in anchors])
            out["evaluation"] = _evaluate(checks, anchors, sizes, withheld, tolerance,
                                          methods, training)
        if geometry:
            out["geometry"] = _sparse(selected)
        json.dumps(out, allow_nan=False)
        out.update(ok=True, reason="solved")
    except _Reject as exc:
        out["reason"] = str(exc)
    except (ValueError, RuntimeError, ArithmeticError, OSError, KeyError, TypeError,
            IndexError, cv.error, np.linalg.LinAlgError):
        # Keep a path-free stage on malformed input or solver failure.
        return dict(ok=False, reason=out["reason"], warnings=out["warnings"])
    return out
