"""Offline relative depth support for scenes with existing SfM geometry.

Use DepthAnything.predict on a BGR photo, calibrate_depth with reliable,
unoccluded training tracks, then fuse_depths across registered cameras.
All Z values are optical-axis depths in the caller's coordinate scale.
No input is downloaded. No image, feature, or depth map is persisted.

Only inference needs opencv-python-headless and onnxruntime (or the matching
DirectML package). Calibration and consistency checks need only NumPy.
"""

import argparse
from dataclasses import dataclass
import json
from pathlib import Path

import numpy as np


def _aligned_resize(image, height, width):
    """Bilinear interpolation preserving endpoints, in bounded row chunks."""
    h, w = image.shape
    if (h, w) == (height, width):
        return image
    out = np.empty((height, width), dtype=np.float32)
    x = np.linspace(0, w - 1, width)
    y = np.linspace(0, h - 1, height)
    x0, y0 = x.astype(int), y.astype(int)
    x1, y1 = np.minimum(x0 + 1, w - 1), np.minimum(y0 + 1, h - 1)
    dx = (x - x0).astype(np.float32)
    dy = (y - y0).astype(np.float32)
    for start in range(0, height, 128):
        rows = slice(start, start + 128)
        t = dy[rows, None]
        band = image[y0[rows]] * (1 - t) + image[y1[rows]] * t
        out[rows] = band[:, x0] * (1 - dx) + band[:, x1] * dx
    return out


def _preprocess(bgr):
    """Match the V2 reference resize, RGB order and normalization.

    Reference: https://github.com/DepthAnything/Depth-Anything-V2/blob/main/depth_anything_v2/dpt.py
    """
    import cv2

    if bgr.ndim != 3 or bgr.shape[-1] != 3 or bgr.dtype != np.uint8:
        raise ValueError("Expected an HxWx3 uint8 BGR image")
    h, w = bgr.shape[:2]
    if min(h, w) < 14 or max(h, w) > 4 * min(h, w):
        raise ValueError("Use a photo with at least 14 pixels per side and aspect ratio within 4:1")
    factor = 518 / min(h, w)
    oh, ow = (14 * round(k * factor / 14) for k in (h, w))
    rgb = np.empty((1, 3, oh, ow), dtype=np.float32)
    # One channel at a time avoids a full-size floating-point RGB copy.
    for i, (mean, std) in enumerate(zip((.485, .456, .406), (.229, .224, .225))):
        channel = bgr[:, :, 2 - i].astype(np.float32)
        scaled = cv2.resize(channel, (ow, oh), interpolation=cv2.INTER_CUBIC)
        rgb[0, i] = (scaled / 255 - mean) / std
        del channel
    return rgb


class DepthAnything:
    """Local V2 Small relative ONNX model. Use a trusted fixed model revision.

    Pass provider='dml' to request the DirectML provider on Windows, optionally
    specifying a device ID. Graph nodes may still execute on the CPU. Call
    predict serially on each session.
    """

    def __init__(self, model_path, provider="cpu", *, device_id=0, threads=2):
        import onnxruntime as ort

        if provider not in ("cpu", "dml") or threads < 1 or device_id < 0:
            raise ValueError("Invalid provider, device ID or thread count")
        path = Path(model_path)
        if not path.is_file():
            raise FileNotFoundError("Provide a trusted local ONNX model")
        providers = ["CPUExecutionProvider"]
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        if provider == "dml":
            if "DmlExecutionProvider" not in ort.get_available_providers():
                raise RuntimeError("DirectML unavailable. Request CPU explicitly to run on CPU.")
            options.enable_mem_pattern = False
            options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
            providers.insert(0, ("DmlExecutionProvider", {"device_id": device_id}))
        self._session = ort.InferenceSession(str(path), sess_options=options, providers=providers)
        self._session.disable_fallback()
        self.providers = self._session.get_providers()
        if provider == "dml" and "DmlExecutionProvider" not in self.providers:
            raise RuntimeError("DirectML provider initialization failed")
        inputs = self._session.get_inputs()
        outputs = self._session.get_outputs()
        if (len(inputs) != 1 or inputs[0].name != "pixel_values" or
                inputs[0].type != "tensor(float)" or
                "predicted_depth" not in {o.name for o in outputs}):
            raise ValueError("Expected a V2 relative ONNX export with pixel_values and predicted_depth")

    def predict(self, bgr):
        """Return HxW relative inverse depth, with larger values nearer."""
        tensor = _preprocess(np.asarray(bgr))
        result = self._session.run(["predicted_depth"], {"pixel_values": tensor})[0]
        if result.shape != (1, *tensor.shape[2:]) or not np.isfinite(result).all():
            raise RuntimeError("Invalid depth prediction")
        return _aligned_resize(result[0], *bgr.shape[:2])


def _valid_mask(valid, shape):
    if valid is None:
        return np.ones(shape, dtype=bool)
    mask = np.asarray(valid)
    if mask.shape != shape or mask.dtype != bool:
        raise ValueError("valid must be a Boolean mask matching the depth observations")
    return mask.copy()


def _sample_local(raw, uv):
    """Bilinear lookup and a conservative foreground-edge check."""
    raw = np.asarray(raw)
    uv = np.asarray(uv, dtype=float)
    if raw.ndim != 2 or min(raw.shape) < 8 or uv.ndim != 2 or uv.shape[1] != 2:
        raise ValueError("Expected an HxW relative depth map and Nx2 image coordinates")
    h, w = raw.shape
    r = max(1, round(min(h, w) / 259))
    inside = (np.isfinite(uv).all(axis=1) & (uv >= r).all(axis=1)
              & (uv < [w - 1 - r, h - 1 - r]).all(axis=1))
    idx = np.flatnonzero(inside)
    x, y = uv[idx].T
    i, j = x.astype(int), y.astype(int)
    s, t = x - i, y - j
    a = raw[j, i] * (1 - s) + raw[j, i + 1] * s
    b = raw[j + 1, i] * (1 - s) + raw[j + 1, i + 1] * s
    score = a * (1 - t) + b * t
    patch = np.stack([raw[j + dy, i + dx] for dx in (-r, 0, r) for dy in (-r, 0, r)])
    lo = patch.min(axis=0)
    hi = patch.max(axis=0)
    # Avoid saturated far backgrounds, holes and mixed foreground/background.
    valid = (np.isfinite(patch).all(axis=0) & np.isfinite(score) & (score > 0)
             & (lo > 0) & ((hi - lo) < .15 * score))
    scores = np.full(len(uv), np.nan)
    scores[idx[valid]] = score[valid]
    return scores


def _fit_affine(x, z, cells):
    """Robust fit of 1/Z = a * x + b, balancing occupied image cells."""
    if len(x) < 12 or len(np.unique(cells)) < 4:
        return None
    low, high = np.percentile(x, [2, 98])
    spread = high - low
    if spread <= max(1e-8, 1e-4 * high):
        return None
    origin = np.median(x)
    mid_z = np.median(z)
    xn, yn = (x - origin) / spread, mid_z / z
    # Median pair slope on bounded quantiles keeps the initializer quadratic
    # in at most 160 observations, including large reconstructions.
    subset = np.argsort(xn)[np.linspace(0, len(x) - 1, min(len(x), 160)).astype(int)]
    left, right = np.triu_indices(len(subset), k=1)
    src, dst = subset[left], subset[right]
    dx = xn[dst] - xn[src]
    ok = dx > .1
    if ok.sum() < 12:
        return None
    a = np.median((yn[dst[ok]] - yn[src[ok]]) / dx[ok])
    b = np.median(yn - a * xn)
    mat = np.column_stack((xn, np.ones_like(xn)))
    cell_weights = 1 / np.bincount(cells)[cells]
    # Fit with soft robustness in relative inverse depth. Recompute scales
    # only from this fold's training tracks.
    for _ in range(8):
        err = (a * xn + b) / yn - 1
        center = np.median(err)
        sigma = max(.002, 1.4826 * np.median(np.abs(err - center)))
        weights = np.sqrt(cell_weights / (1 + ((err - center) / (2.5 * sigma)) ** 2))
        weights /= np.maximum(yn, .1)
        coefficients, _, rank, _ = np.linalg.lstsq(mat * weights[:, None], yn * weights, rcond=None)
        if rank < 2 or not np.isfinite(coefficients).all():
            return None
        a, b = coefficients
    if a <= 0:
        return None
    slope = a / (mid_z * spread)
    return slope, b / mid_z - slope * origin, low - .1 * spread, high + .1 * spread


def _depths(scores, params):
    output = np.full_like(scores, np.nan, dtype=float)
    if params is None:
        return output
    a, b, low, high = params
    inv_z = a * scores + b
    valid = (scores >= low) & (scores <= high) & np.isfinite(inv_z) & (inv_z > 0)
    np.divide(1., inv_z, out=output, where=valid)
    return output


@dataclass
class DepthCalibration:
    """Apply the calibration to other samples of the same image only.

    crossfit holds per-track predictions made by excluding that image block.
    A refused calibration has no usable depth predictions. Diagnostics use
    fractional, unsigned relative Z errors. They assess consistency with the
    provided SfM scale, never its absolute accuracy.
    """
    report: dict
    crossfit: np.ndarray
    _params: tuple | None
    _shape: tuple

    @property
    def accepted(self):
        return self._params is not None

    def sample(self, raw, uv):
        """Predict Z for new, independently masked pixels of this frame."""
        if np.shape(raw) != self._shape:
            raise ValueError("Depth shape differs from the calibrated image")
        return _depths(_sample_local(raw, uv), self._params)


def calibrate_depth(raw, uv, z, *, valid=None):
    """Calibrate inverse depth with fixed spatial folds inside the training set.

    uv is Nx2, z is N optical-axis depths for the same static SfM tracks.
    Supply only fit tracks with reliable parallax, small reprojection errors
    and known visibility. Keep all independent evaluation points outside this
    function. Each 6x5 image cell belongs to one of four test folds.

    Acceptance requires 24 distinct pixels across at least six cells, a
    relative 10th to 90th percentile depth spread of 8%, at least 80% test
    support, median/P95 relative Z errors <=8%/20% and a 10% improvement
    over predicting the training fold's constant median depth. These are
    screening defaults. Check metric accuracy separately with surveyed data.
    """
    uv, z = np.asarray(uv, dtype=float), np.asarray(z, dtype=float)
    if z.ndim != 1 or uv.shape != (len(z), 2):
        raise ValueError("Expected one Z depth per Nx2 image point")
    usable = _valid_mask(valid, z.shape) & np.isfinite(z) & (z > 0)
    score = _sample_local(raw, uv)
    h, w = np.shape(raw)
    idx = np.flatnonzero(usable & np.isfinite(score))
    # A tracked corner duplicated at the same pixel cannot multiply support.
    _, first = np.unique(np.floor(uv[idx]).astype(int), axis=0, return_index=True)
    idx = idx[first]
    x, depth = score[idx], z[idx]
    col, row = np.floor(uv[idx] * [6 / w, 5 / h]).astype(int).T
    cells = col + 6 * row
    folds = (col + 2 * row) % 4
    report = {
        "accepted": False,
        "input": len(z),
        "usable": len(idx),
        "cells": len(np.unique(cells)),
        "folds": len(np.unique(folds)),
        "tested": 0,
        "coverage": 0.,
        "median_abs_rel": None,
        "p95_abs_rel": None,
        "constant_median_abs_rel": None,
    }

    def reject(reason):
        report["reason"] = reason
        return DepthCalibration(report, np.full(len(z), np.nan), None, (h, w))

    if len(idx) < 24:
        return reject("insufficient_static_support")
    if (report["cells"] < 6 or report["folds"] < 3 or
            len(np.unique(col)) < 3 or len(np.unique(row)) < 2):
        return reject("insufficient_spatial_coverage")
    p10, p90 = np.percentile(depth, [10, 90])
    report["relative_z_span"] = float((p90 - p10) / np.median(depth))
    if report["relative_z_span"] < .08:
        return reject("insufficient_depth_span")

    held_z = np.full(len(idx), np.nan)
    constant = np.empty_like(held_z)
    for fold in np.unique(folds):
        test = folds == fold
        train = ~test
        params = _fit_affine(x[train], depth[train], cells[train])
        if params is None:
            return reject("unsupported_spatial_fold")
        held_z[test] = _depths(x[test], params)
        constant[test] = np.median(depth[train])
    seen = np.isfinite(held_z)
    report["tested"] = int(seen.sum())
    report["coverage"] = float(seen.mean())
    if seen.any():
        err = np.abs(held_z[seen] / depth[seen] - 1)
        baseline = np.abs(constant[seen] / depth[seen] - 1)
        report["median_abs_rel"] = float(np.median(err))
        report["p95_abs_rel"] = float(np.percentile(err, 95))
        report["constant_median_abs_rel"] = float(np.median(baseline))
    if report["coverage"] < .8:
        return reject("insufficient_crossfit_support")
    if report["median_abs_rel"] > .08 or report["p95_abs_rel"] > .20:
        return reject("inconsistent_depth")
    if report["median_abs_rel"] >= .9 * report["constant_median_abs_rel"]:
        return reject("insufficient_gain")
    params = _fit_affine(x, depth, cells)
    if params is None:
        return reject("unstable_full_fit")
    result = np.full(len(z), np.nan)
    result[idx] = held_z
    report.update(accepted=True, reason="calibrated", inverse_slope=float(params[0]),
                  inverse_offset=float(params[1]))
    return DepthCalibration(report, result, params, (h, w))


def fuse_depths(pred_z, geom_z, *, valid=None, min_views=2, max_rel=.12):
    """Check support for a common 3D point in distinct views with parallax.

    Both inputs are NxV arrays of per-camera Z. pred_z contains calibrated
    samples or held-block crossfit predictions. geom_z comes from projecting
    the same candidate 3D points into each camera. Flag only unmasked, visible
    observations in valid. This function cannot infer camera baseline.

    A nearer foreground or an inconsistent farther surface vetoes a track.
    The returned weights rank points within the supported set. Fall back to
    the original SfM reconstruction when no independent support is available.
    """
    pred, geom = np.asarray(pred_z, dtype=float), np.asarray(geom_z, dtype=float)
    if pred.ndim != 2 or geom.shape != pred.shape:
        raise ValueError("Expected matching NxV arrays of camera-axis depths")
    if (not isinstance(min_views, (int, np.integer)) or min_views < 2
            or not np.isfinite(max_rel) or not 0 < max_rel < 1):
        raise ValueError("Require at least two views and a fractional depth tolerance")
    eligible = _valid_mask(valid, geom.shape) & np.isfinite(geom) & (geom > 0)
    seen = eligible & np.isfinite(pred) & (pred > 0)
    delta = np.divide(pred, geom, out=np.ones_like(geom), where=seen) - 1
    foreground = (delta < -max_rel).any(axis=1)
    background = (delta > max_rel).any(axis=1)
    agrees = seen & (np.abs(delta) <= max_rel)
    count = agrees.sum(axis=1)
    keep = (count >= min_views) & ~foreground & ~background
    score = agrees / (1 + (delta / max_rel) ** 2)
    weight = keep * score.sum(axis=1) / np.maximum(1, eligible.sum(axis=1))
    report = {
        "tracks": len(geom), "views": geom.shape[1], "min_views": int(min_views),
        "kept": int(keep.sum()), "observed": int(seen.sum()),
        "possible_occlusion": int(foreground.sum()),
        "background_mismatch": int(background.sum()),
        "insufficient_views": int((seen.sum(axis=1) < min_views).sum()),
        "max_abs_rel": float(max_rel),
    }
    return keep, weight, report


def _parallax_mask(points, rotations, translations, visible, degrees):
    """Per observation, require a second forward ray with a useful angle."""
    support = np.zeros_like(visible)
    centers = -np.einsum("vi,vij->vj", translations, rotations)
    directions = points[:, None] - centers[None]
    lengths = np.linalg.norm(directions, axis=2, keepdims=True)
    directions /= np.where(lengths > 0, lengths, 1.)
    limit = np.cos(np.deg2rad(degrees))
    for j in range(1, visible.shape[1]):
        for i in range(j):
            shared = visible[:, i] & visible[:, j]
            if not shared.any():
                continue
            cosine = (directions[shared, i] * directions[shared, j]).sum(axis=1)
            strong = np.abs(cosine) < limit
            support[shared, i] |= strong
            support[shared, j] |= strong
    return support


def check_reconstruction(model, frames, solution, *, min_angle_deg=1.5, valid=None):
    """Evaluate a frozen sparse solution from sfm_video.solve_video.

    Supply the original unaltered BGR frames in solver order and scale.
    Each observation row is [view, point, u, v]. Optional valid is a Boolean
    NxV mask for training tracks only. Keep external checks out of every fit.
    Returns an advisory (keep, weight, report) without changing any geometry.
    No depth inference is attempted for failed or low-parallax solutions.
    """
    if not solution.get("ok", False):
        return (np.zeros(0, dtype=bool), np.zeros(0),
                {"accepted": False, "reason": "no_sfm_solution", "kept": 0, "calibrations": []})
    points = np.asarray(solution["points"], dtype=float)
    R = np.asarray(solution["R"], dtype=float)
    t = np.asarray(solution["t"], dtype=float)
    obs = np.asarray(solution["observations"], dtype=float)
    n, v = len(points), len(R)
    if (points.shape != (n, 3) or R.shape != (v, 3, 3) or t.shape != (v, 3)
            or obs.ndim != 2 or obs.shape[1] != 4 or not np.isfinite(obs).all()
            or not np.isfinite(points).all() or not 0 < min_angle_deg < 90):
        raise ValueError("Invalid sparse point, camera, observation or parallax data")
    if (np.any(obs[:, :2] != np.floor(obs[:, :2])) or np.any(obs[:, :2] < 0)
            or np.any(obs[:, :2] >= [v, n])
            or len(np.unique(obs[:, :2], axis=0)) != len(obs)):
        raise ValueError("Expected distinct in-range frame and point ID pairs")
    view, point = obs[:, :2].astype(int).T
    indices = np.unique(view)
    if (not np.isfinite(t[indices]).all() or not np.isfinite(R[indices]).all()
            or not np.allclose(R[indices] @ R[indices].transpose(0, 2, 1), np.eye(3), atol=1e-5)
            or not np.allclose(np.linalg.det(R[indices]), 1.)):
        raise ValueError("Observed cameras must have valid world-to-camera poses")
    uv = np.full((n, v, 2), np.nan)
    uv[point, view] = obs[:, 2:4]
    geom = points @ R[:, 2].T + t[:, 2]
    visible = _valid_mask(valid, geom.shape) & np.isfinite(uv).all(axis=2) & (geom > 0)
    possible = _parallax_mask(points, R, t, visible, min_angle_deg)
    predicted = np.full_like(geom, np.nan)
    checks = []
    for j, frame in enumerate(frames):
        if j >= v:
            raise ValueError("More frames than poses")
        count = int(possible[:, j].sum())
        info = {"view": j, "accepted": False, "eligible": count}
        if count < 24:
            info["reason"] = "insufficient_parallax_support"
        elif np.ndim(frame) != 3 or np.shape(frame)[2] != 3:
            info["reason"] = "requires_colour_frame"
        else:
            cal = calibrate_depth(model.predict(frame), uv[:, j], geom[:, j], valid=possible[:, j])
            predicted[:, j] = cal.crossfit
            info.update(cal.report)
        checks.append(info)
    if len(checks) != v:
        raise ValueError("Fewer frames than poses")
    # A rejected camera might have provided the only adequate baseline.
    # Require a second strong view among the surviving predictions too.
    supported = _parallax_mask(points, R, t, possible & np.isfinite(predicted), min_angle_deg)
    keep, weight, report = fuse_depths(predicted, geom, valid=supported)
    reason = "supported" if keep.any() else "no_consistent_depth_pairs"
    report.update(accepted=bool(keep.any()), reason=reason, min_angle_deg=float(min_angle_deg),
                  geometric_tracks=int(possible.any(axis=1).sum()), calibrations=checks)
    return keep, weight, report


def main():
    """Print offline inference diagnostics only, without any filenames."""
    import cv2

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True, help="local V2 Small relative ONNX")
    parser.add_argument("--provider", choices=("cpu", "dml"), default="cpu")
    parser.add_argument("--device-id", type=int, default=0)
    parser.add_argument("images", nargs="+", type=Path)
    args = parser.parse_args()
    model = DepthAnything(args.model, args.provider, device_id=args.device_id)
    reports = []
    for number, file in enumerate(args.images, 1):
        if not file.is_file():
            parser.error(f"image {number} is unavailable")
        image = cv2.imdecode(np.fromfile(file, dtype=np.uint8), cv2.IMREAD_COLOR)
        if image is None:
            parser.error(f"cannot decode image {number}")
        raw = model.predict(image)
        reports.append({"index": number, "width": image.shape[1], "height": image.shape[0],
                        "positive_fraction": float((raw > 0).mean()),
                        "relative_q05_q50_q95": np.percentile(raw, [5, 50, 95]).tolist()})
        del image, raw
    print(json.dumps({"providers": model.providers, "quantity": "relative inverse depth",
                      "images": reports}, allow_nan=False))


if __name__ == "__main__":
    main()
