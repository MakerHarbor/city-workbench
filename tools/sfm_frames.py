"""Select one shot and mask unreliable observations before local reconstruction.

All returned images are BGR uint8. A mask is uint8 HxW, 255 for eligible
pixels, 0 for exclusions. Coordinates always refer to the entire displayed
image. The video CLI suppresses explicitly excluded pixels before resizing
and analysis. The low-level reader can also return unchanged source pixels.
Motion detection is
a geometric heuristic. Use explicit exclusions for still people, reflections,
screens, titles, changing crops or motion parallel to the epipolar lines.

Requires NumPy and OpenCV. No decoded media or paths are written to disk.
"""
from __future__ import annotations

import math
from pathlib import Path

import cv2 as cv
import numpy as np


def _check_image(image):
    if (not isinstance(image, np.ndarray) or image.dtype != np.uint8 or
            image.ndim != 3 or image.shape[2] != 3 or min(image.shape[:2]) < 8):
        raise ValueError("Expected a nonempty BGR uint8 image at least 8 x 8")
    return image


def _resize(image, side):
    _check_image(image)
    if side is None or max(image.shape[:2]) <= side:
        return image
    if side < 8:
        raise ValueError("max_side must be at least 8")
    factor = side / max(image.shape[:2])
    h, w = (round(n * factor) for n in image.shape[:2])
    if min(h, w) < 8:
        raise ValueError("Image too narrow at this max_side")
    return cv.resize(image, (w, h), interpolation=cv.INTER_AREA)


def _polygon(points, w, h):
    p = np.asarray(points, dtype=np.float64)
    if p.shape == (4,):
        x0, y0, x1, y1 = p
        if x0 >= x1 or y0 >= y1:
            raise ValueError("An exclusion or ROI rectangle has no area")
        p = np.array([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])
    if (p.ndim != 2 or p.shape[1] != 2 or len(p) < 3 or
            not np.all((0 <= p) & (p <= 1))):
        raise ValueError("Use normalized polygons or rectangles in [0,1]")
    contour = np.rint(p * [w - 1, h - 1]).astype(np.int32)
    if cv.contourArea(contour) == 0:
        raise ValueError("Polygon has no area at the working resolution")
    return contour


def _mask(image, index, roi, exclude, per_frame):
    h, w = image.shape[:2]
    mask = np.full((h, w), 255 if roi is None else 0, np.uint8)
    if roi is not None:
        cv.fillPoly(mask, [_polygon(roi, w, h)], 255)
    local = per_frame or {}
    for poly in (*exclude, *local.get(index, local.get(str(index), ()))):
        cv.fillPoly(mask, [_polygon(poly, w, h)], 0)
    return mask


def prepare_images(paths_or_BGR_arrays, *, max_side=None, roi=None,
                   exclude=(), per_frame=None):
    """Prepare stills without assuming a temporal link, common size or optics.

    roi is one normalized polygon or (left, top, right, bottom). exclude
    contains normalized polygons or rectangles. per_frame maps a zero-based
    image index to additional exclusions. OpenCV applies EXIF orientation.
    """
    images, masks, frames = [], [], []
    for index, item in enumerate(paths_or_BGR_arrays):
        if isinstance(item, np.ndarray):
            image = item
        else:
            raw = np.frombuffer(Path(item).read_bytes(), dtype=np.uint8)
            image = cv.imdecode(raw, cv.IMREAD_COLOR) if raw.size else None
        output = _resize(image, max_side)
        mask = _mask(output, index, roi, exclude, per_frame)
        images.append(output)
        masks.append(mask)
        frames.append(dict(index=index, source_size=list(image.shape[1::-1]),
                           output_size=list(output.shape[1::-1]),
                           usable_fraction=round(cv.countNonZero(mask) / mask.size, 5)))
    if not images:
        raise ValueError("No stills supplied")
    return images, masks, dict(indices=list(range(len(images))), frames=frames)


def _analysis(image, mask):
    # Work at a consistent resolution, keeping all tests inside eligible pixels.
    gray = cv.cvtColor(_resize(image, 720), cv.COLOR_BGR2GRAY)
    h, w = gray.shape
    valid = cv.resize(mask, (w, h), interpolation=cv.INTER_NEAREST)
    valid = cv.erode(valid, np.ones((5, 5), np.uint8))
    sharpness = cv.meanStdDev(cv.Laplacian(gray, cv.CV_32F), mask=valid)[1][0, 0] ** 2
    return gray, valid, float(sharpness)


def _tracks(left, right):
    a, mask_a, _ = left
    b, mask_b, _ = right
    p = cv.goodFeaturesToTrack(a, 850, .008, 7, mask=mask_a)
    if p is None:
        return np.empty((0, 2)), np.empty((0, 2)), 0
    flow = dict(winSize=(21, 21), maxLevel=3,
                criteria=(cv.TERM_CRITERIA_EPS | cv.TERM_CRITERIA_COUNT, 20, .03))
    q, ok, err = cv.calcOpticalFlowPyrLK(a, b, p, None, **flow)
    back, ok2, _ = cv.calcOpticalFlowPyrLK(b, a, q, None, **flow)
    keep = (ok & ok2).ravel().astype(bool)
    keep &= (np.linalg.norm((back-p).reshape(-1, 2), axis=1) < 1.3)
    keep &= err.ravel() < 29
    h, w = b.shape
    xy = np.rint(q.reshape(-1, 2)).astype(int)
    keep &= (xy[:, 0] >= 0) & (xy[:, 0] < w) & (xy[:, 1] >= 0) & (xy[:, 1] < h)
    ii = np.flatnonzero(keep)
    keep[ii] = mask_b[xy[ii, 1], xy[ii, 0]] > 0
    return p.reshape(-1, 2)[keep], q.reshape(-1, 2)[keep], len(p)


def _moving(a, b, H, valid_a, valid_b, outliers, stationary):
    # Test the texture around coherent outlier tracks in each image. Do not
    # use plane residuals alone on a moving camera with foreground parallax.
    h, w = a.shape
    dynamic = np.zeros_like(a)
    if not stationary and not len(outliers):
        return dynamic
    options = dict(dsize=(w, h), flags=cv.INTER_LINEAR | cv.WARP_INVERSE_MAP)
    other = cv.warpPerspective(b, H, **options)
    valid = (valid_a > 0) & (cv.warpPerspective(valid_b, H, **options) > 250)
    if not np.any(valid):
        return dynamic
    diff = cv.GaussianBlur(a, (5, 5), 1).astype(np.int16) - cv.GaussianBlur(other, (5, 5), 1)
    err = np.abs(diff - np.median(diff[valid]))
    threshold = max(21, 4.5 * np.median(err[valid]))
    changed = (valid & (err > threshold)).astype(np.uint8) * 255
    changed = cv.morphologyEx(changed, cv.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    if not stationary:
        near = np.zeros_like(a)
        for point in np.rint(outliers).astype(int):
            cv.circle(near, tuple(point), 22, 255, -1)
        changed &= near
    _, labels, stats, _ = cv.connectedComponentsWithStats(changed)
    minimum = max(16, int(w * h * .00015))
    keep = (stats[:, cv.CC_STAT_AREA] >= minimum).astype(np.uint8) * 255
    keep[0] = 0
    dynamic = keep[labels]
    for point in np.rint(outliers).astype(int):
        cv.circle(dynamic, tuple(point), 6, 255, -1)
    return cv.dilate(dynamic, cv.getStructuringElement(cv.MORPH_ELLIPSE, (15, 15)))


def _motion_consensus(p, q, candidates, flow, motion, size):
    # A fast pan can put most of one static wall outside the foreground
    # homography. Retest the two-view geometry and require local agreement
    # before suppressing a region. On a dominant plane the epipolar model
    # is ambiguous and can erroneously absorb a moving object.
    method = getattr(cv, "USAC_MAGSAC", cv.FM_RANSAC)
    _, inliers = cv.findFundamentalMat(p, q, method, 1.5, .997, 1500)
    if inliers is not None and np.mean(inliers) > .6:
        candidates &= (inliers.ravel() == 0) | (flow < .45)
    if np.any(candidates):
        xy = p[candidates]
        vectors = q[candidates] - xy
        near = np.sum((xy[:, None] - xy)**2, axis=2) < (.09 * size)**2
        similar = np.sum((vectors[:, None] - vectors)**2, axis=2) < max(4, .14 * motion)**2
        candidates[candidates] = (near & similar).sum(axis=1) >= 3
    return candidates


def _cut_under_overlay(a, b, common):
    # A persistent headline can supply every good track across an edit.
    # For a nominally static image, compare texture agreement in independent
    # cells, so one high-contrast sticker cannot dominate the decision.
    def texture(im):
        return cv.GaussianBlur(im, (3, 3), .9).astype(np.float32) - cv.GaussianBlur(im, (9, 9), 2)
    def cells(values):
        return cv.resize(values, (12, 9), interpolation=cv.INTER_AREA)
    valid = (common > 0).astype(np.float32)
    x, y = texture(a)*valid, texture(b)*valid
    denominator = np.sqrt(cells(x*x)*cells(y*y))
    textured = (cells(valid) > .5) & (denominator > 6)
    changed = cells(x*y) < .3 * denominator
    return np.count_nonzero(textured) >= 6 and np.mean(changed[textured]) > .56


def _pair(left, right, dynamic=True):
    a, valid_a, _ = left
    b, valid_b, _ = right
    p, q, total = _tracks(left, right)
    common = valid_a & valid_b
    delta = cv.mean(cv.absdiff(a, b), mask=common)[0]
    info = dict(tracks=len(p), motion_px=0., homography_fraction=0.,
                residual_p90_px=None, cut=False)
    H = None
    if len(p) >= 8:
        H, _ = cv.findHomography(p, q, cv.RANSAC, 1.75, maxIters=700, confidence=.995)
    if H is None or not np.isfinite(H).all() or np.linalg.cond(H) > 1e8:
        info["cut"] = delta > 8 or not cv.countNonZero(common)
        return info, None, None
    projected = cv.perspectiveTransform(p[:, None], H)[:, 0]
    error = np.linalg.norm(projected - q, axis=1)
    plane = error <= 1.75
    flow = np.linalg.norm(q - p, axis=1)
    reliable = plane.copy()
    # Preserve static points on different planes when a second geometric
    # constraint supports them. On a stationary camera F is undetermined.
    if len(p) >= 24 and np.mean(plane) < .94 and np.median(flow) > 1.3:
        _, epipolar = cv.findFundamentalMat(p, q, cv.FM_RANSAC, .9, .997, 800)
        if epipolar is not None and np.mean(epipolar) > .55:
            reliable |= epipolar.ravel().astype(bool)
    n = int(np.count_nonzero(reliable))
    info["cut"] = bool(n < max(8, .058*total) or (delta > 24 and n < .13*total))
    info["homography_fraction"] = round(float(np.mean(plane)), 4)
    if n:
        info["motion_px"] = round(float(np.median(flow[reliable])), 4)
        info["residual_p90_px"] = round(float(np.percentile(error[reliable], 90)), 4)
    if not info["cut"] and info["motion_px"] < .75 and delta > 8:
        info["cut"] = bool(_cut_under_overlay(a, b, common))
    if info["cut"] or not dynamic:
        return info, None, None
    stationary = info["motion_px"] < .75
    outliers = (~reliable & (error > 2.6)) | ((flow < .45) & (error > 3))
    if info["motion_px"] > 12 and len(p) >= 24 and np.mean(plane) < .9 and np.any(outliers):
        outliers = _motion_consensus(p, q, outliers, flow, info["motion_px"], max(a.shape))
    mask_a = _moving(a, b, H, valid_a, valid_b, p[outliers], stationary)
    mask_b = _moving(b, a, np.linalg.inv(H), valid_b, valid_a, q[outliers], stationary)
    return info, mask_a, mask_b


def _ids(indices):
    ids = list(indices)
    if (not ids or any(isinstance(i, bool) or not isinstance(i, (int, np.integer)) or i < 0 for i in ids)
            or any(a >= b for a, b in zip(ids, ids[1:]))):
        raise ValueError("indices must be increasing nonnegative frame numbers")
    return list(map(int, ids))


def prepare_sequence(arrays, *, fps, indices=None, max_side=1280, roi=None,
                     exclude=(), per_frame=None, shot=None, dynamic=True,
                     min_sharpness=12., min_motion=1.25):
    """Select frames from a sampled, chronological, fixed-rate sequence.

    indices are original zero-based frame numbers, also used in per_frame.
    shot is an optional zero-based detected shot. Motion and residuals are
    in analysis pixels (long side <=720). Residuals to a single homography
    screen for planar sequences. Only the later solver can verify parallax.
    """
    if not math.isfinite(fps) or fps <= 0:
        raise ValueError("fps must be finite and positive")
    if not all(math.isfinite(x) and x >= 0 for x in (min_sharpness, min_motion)):
        raise ValueError("Thresholds must be finite and nonnegative")
    raw = [_check_image(a) for a in arrays]
    if not raw or any(a.shape != raw[0].shape for a in raw):
        raise ValueError("Expected one or more equally sized frames")
    ids = list(range(len(raw))) if indices is None else _ids(indices)
    if len(ids) != len(raw):
        raise ValueError("indices length does not match sampled frames")
    source_size = list(raw[0].shape[1::-1])
    images = [_resize(img, max_side) for img in raw]
    target = images[0].shape[1::-1]
    masks = [_mask(img, idx, roi, exclude, per_frame) for idx, img in zip(ids, images)]
    regions = [cv.countNonZero(mask) for mask in masks]
    features = [_analysis(img, m) for img, m in zip(images, masks)]
    records, segments = [], [[]]
    for j, (idx, view) in enumerate(zip(ids, features)):
        record = dict(index=idx, time=round(idx / fps, 6), sharpness=round(view[2], 3),
                      cut=False, reason=None)
        if j:
            pair, before, after = _pair(features[j-1], view, dynamic)
            record.update(pair)
            if pair["cut"]:
                segments.append([])
            elif before is not None:
                for k, exclusion in ((j-1, before), (j, after)):
                    masks[k][cv.resize(exclusion, target, interpolation=cv.INTER_NEAREST) > 0] = 0
        record["shot"] = len(segments)-1
        segments[-1].append(j)
        records.append(record)

    shots = []
    for sid, positions in enumerate(segments):
        keep, fractions = [], []
        for j in positions:
            m, record = masks[j], records[j]
            active = cv.countNonZero(m)
            record["usable_fraction"] = round(active / m.size, 5)
            record["dynamic_fraction"] = round(1 - active / regions[j], 5) if regions[j] else 0.
            if record["usable_fraction"] < .04:
                record["reason"] = "masked"
            elif record["sharpness"] < min_sharpness:
                record["reason"] = "blur"
            elif keep:
                pair = record if keep[-1] == j-1 else _pair(features[keep[-1]], features[j], False)[0]
                if not pair["cut"] and pair["motion_px"] < min_motion:
                    record["reason"] = "duplicate"
                elif not pair["cut"]:
                    fractions.append(pair["homography_fraction"])
            if record["reason"] is None:
                keep.append(j)
        planar = (round(float(np.median(fractions)), 4) if fractions else None)
        shots.append(dict(id=sid, sampled=len(positions), accepted=len(keep),
                          start_index=ids[positions[0]], end_index=ids[positions[-1]],
                          indices=[ids[k] for k in keep], median_h_fraction=planar,
                          plane_warning=planar is None or planar >= .92))
    if shot is None:
        shot = max(shots, key=lambda s: (s["accepted"] >= 3 and not s["plane_warning"],
                                         s["accepted"], s["sampled"]))["id"]
    if not isinstance(shot, int) or not 0 <= shot < len(shots):
        raise ValueError("shot is outside the detected range")
    selected = [j for j in segments[shot] if records[j]["reason"] is None]
    qc = dict(fps=float(fps), source_size=source_size, output_size=list(target),
              analysis_size=list(features[0][0].shape[::-1]), selected_shot=shot,
              indices=[ids[k] for k in selected], times=[records[k]["time"] for k in selected],
              shots=shots, frames=records)
    return [images[k] for k in selected], [masks[k] for k in selected], qc


def isolate_pixels(image, mask):
    """Neutralize excluded samples without creating a hard keypoint-rich edge.

    Only authorized pixels take part in the narrow inner taper. Returned
    arrays preserve the original pixel frame and never modify the input.
    """
    if mask.shape != image.shape[:2] or mask.dtype != np.uint8:
        raise ValueError("Mask dimensions must match the image")
    if cv.countNonZero(mask) == mask.size:
        return image
    out = np.full_like(image, 127)
    cv.copyTo(image, mask, out)
    distance = cv.distanceTransform(mask, cv.DIST_L2, 3)
    band = (distance > 0) & (distance < 6.)
    t = (distance[band]/6.)[:,None]
    out[band] = np.rint(127. + (image[band].astype(np.float32)-127.)*t*t*(3.-2.*t)).astype(np.uint8)
    return out


def prepare_video(path, *, start=0., end=None, sample_fps=5., indices=None, max_side=1280,
                  roi=None, exclude=(), per_frame=None, max_frames=80, shot=None,
                  dynamic=True, min_sharpness=12., min_motion=1.25, isolate=False):
    """Read one local clip. Sample [start,end) seconds by frame index.

    A known-length interval is evenly thinned to max_frames samples before
    motion tests. Unknown-length input stops at the cap. Source timing uses
    nominal fps. Alternatively pass explicit zero-based indices to decode
    sequentially from frame zero and bypass any timestamp seek or rounding.
    The ordinary shot and quality gates still apply. Check qc["indices"]
    against requested indices or inspect qc["frames"] for rejected samples.
    Set isolate=True to suppress static exclusions at the decoded resolution
    before resize, shot detection, optical flow, and quality screening.
    """
    if not math.isfinite(start) or start < 0 or (end is not None and
            (not math.isfinite(end) or end <= start)):
        raise ValueError("Expected a finite nonnegative start before end")
    if not math.isfinite(sample_fps) or sample_fps <= 0 or not isinstance(max_frames, int) or max_frames < 1:
        raise ValueError("Invalid sample rate or frame cap")
    exact = _ids(indices) if indices is not None else None
    if exact and (start or end is not None or len(exact) > max_frames):
        raise ValueError("Explicit indices need no start/end and must fit max_frames")
    source = Path(path)
    if not source.is_file():
        raise ValueError("A local video file is required")
    capture = cv.VideoCapture(str(source.resolve()))
    try:
        fps = capture.get(cv.CAP_PROP_FPS)
        if not capture.isOpened() or not math.isfinite(fps) or fps <= 0:
            raise ValueError("Cannot decode video with a usable frame rate")
        count = round(capture.get(cv.CAP_PROP_FRAME_COUNT))
        orientation = capture.get(cv.CAP_PROP_ORIENTATION_META)
        orient_auto = capture.get(cv.CAP_PROP_ORIENTATION_AUTO)
        if exact:
            first, stop, stride = 0, exact[-1]+1, 0.
        else:
            first = math.ceil(start * fps - 1e-7)
            stop = math.ceil(end * fps - 1e-7) if end is not None else None
            if count > 0:
                stop = min(count, stop) if stop is not None else count
            stride = max(1., fps/sample_fps)
            if stop is not None:
                stride = max(stride, (stop-first)/max_frames)
        if first and (not capture.set(cv.CAP_PROP_POS_FRAMES, first) or
                      abs(capture.get(cv.CAP_PROP_POS_FRAMES) - first) >= .5):
            raise ValueError("Frame-accurate seek unavailable")
        index = first
        frames, ids = [], []
        while len(frames) < max_frames and (stop is None or index < stop):
            if not capture.grab():
                break
            wanted = exact[len(frames)] if exact else first + math.floor(len(frames) * stride + 1e-8)
            if index == wanted:
                ok, image = capture.retrieve()
                if not ok or image is None:
                    raise ValueError("Video decoding failed at a sampled frame")
                if not frames:
                    size = list(image.shape[1::-1])
                elif list(image.shape[1::-1]) != size:
                    raise ValueError("Input resolution changed")
                ids.append(index)
                if isolate and (roi is not None or exclude or per_frame):
                    image = isolate_pixels(image, _mask(image,index,roi,exclude,per_frame))
                frames.append(_resize(image, max_side))
            index += 1
        if exact and ids != exact:
            raise ValueError("A requested frame could not be decoded")
        if not frames:
            raise ValueError("No decodable samples in requested interval")
    finally:
        capture.release()
    images, masks, qc = prepare_sequence(
        frames, fps=fps, indices=ids, max_side=None, roi=roi, exclude=exclude,
        per_frame=per_frame, shot=shot, dynamic=dynamic, min_sharpness=min_sharpness,
        min_motion=min_motion)
    qc.update(source_size=size, nominal_sample_fps=None if exact else fps/stride, source_frames=count,
              time_source="nominal_fps", sampled_frames=len(frames), static_pixels_isolated=bool(isolate),
              rotation_metadata_deg=orientation if math.isfinite(orientation) else None,
              decoder_auto_rotates=bool(orient_auto) if math.isfinite(orient_auto) else None,
              truncated=stop is None and len(frames) == max_frames)
    return images, masks, qc
