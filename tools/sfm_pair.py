"""Anchored two-view reconstruction. Returned lengths inherit the seed units.

Coordinate convention: image pixels measured right/down from top left, camera
x/y/z right/down/forward. A camera maps (X - position) @ rotation_cw.T.
No image, path or weight is persisted here. The optimiser sees only training
observations and feature tracks. Evaluation has a separate entry point.
"""
from __future__ import annotations

import math
import cv2
import numpy as np
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation


def _parts(c):
    R = np.asarray(c["rotation_cw"], float)
    centre = np.asarray(c["position"], float)
    pp = np.asarray(c["principal_px"], float)
    f, k = float(c["fx_px"]), float(c.get("k1", 0.))
    if (centre.shape != (3,) or R.shape != (3, 3) or pp.shape != (2,) or
            not np.isfinite(np.r_[f, k, centre, pp, R.ravel()]).all() or f <= 0 or
            np.max(np.abs(R @ R.T - np.eye(3))) > 1e-4 or np.linalg.det(R) < .9999):
        raise ValueError("Expected finite, right-handed camera with positive focal")
    return R, centre, pp, f, k


def rays(uv, camera):
    """Iteratively invert the one-coefficient radial model for observed pixels."""
    _, _, pp, f, k = _parts(camera)
    observed = (np.asarray(uv, float) - pp) / f
    ray = observed.copy()
    for _ in range(10 if k else 0):
        rad = 1 + k * (ray * ray).sum(-1, keepdims=True)
        if np.any(rad < .5):
            raise ValueError("Non-invertible radial model")
        ray = observed / rad
    return ray


def project(points, camera):
    R, centre, pp, f, k = _parts(camera)
    q = (np.asarray(points, float).reshape(-1, 3) - centre) @ R.T
    n = q[:, :2] / np.maximum(q[:, 2:], 1e-7)
    return pp + f*n*(1 + k*(n*n).sum(-1, keepdims=True)), q[:, 2]


def _quality(uv, xyz, cameras, min_ray, max_px):
    calc = [project(xyz, c) for c in cameras]
    z = np.array([r[1] for r in calc])
    delta = np.array([r[0] for r in calc]) - uv
    err = np.linalg.norm(delta, axis=2)
    dirs = np.asarray([xyz - c["position"] for c in cameras])
    dirs /= np.maximum(np.linalg.norm(dirs, axis=2, keepdims=True), 1e-12)
    angle = np.rad2deg(np.arccos(np.clip((dirs[0]*dirs[1]).sum(-1), -1, 1)))
    good = (np.isfinite(xyz).all(1) & (z > 0).all(0) & (angle >= min_ray) &
            (angle < 165) & (err.max(0) <= max_px))
    return good, err, angle, z


def triangulate(uv, cameras, min_ray=1.25, max_px=4.):
    """uv shape (2,N,2); return xyz and a positive-depth/parallax/error mask."""
    uv = np.asarray(uv, float)
    if uv.ndim != 3 or uv.shape[::2] != (2, 2) or not np.isfinite(uv).all() or len(cameras) != 2:
        raise ValueError("Expected a finite pair of pixel arrays")
    if not uv.shape[1]:
        return np.empty((0, 3)), np.zeros(0, bool)
    Ps, xy = [], []
    for view, c in enumerate(cameras):
        R, origin = _parts(c)[:2]
        Ps.append(np.column_stack([R, -R @ origin]))
        xy.append(np.ascontiguousarray(rays(uv[view], c).T))
    q = cv2.triangulatePoints(*Ps, *xy)
    valid = np.abs(q[3]) > 1e-10
    xyz = (q[:3] / np.where(valid, q[3], 1)).T
    valid &= _quality(uv, xyz, cameras, min_ray, max_px)[0]
    return xyz, valid


def match_pair(images, masks, sizes, cameras, *, max_points=140, ratio=.8, min_ray=1.25, max_error=4.):
    """Mutual RootSIFT, seed geometry, spatial balancing in each view.

    sizes are [(width, height), ...] of the calibration images; input images
    may be at different isotropic scales. Nonzero mask pixels mean usable.
    """
    if len(images) != 2 or len(sizes) != 2 or len(masks) != 2:
        raise ValueError("Pair inputs must have two entries")
    raw, desc, zoom = [], [], []
    sift = cv2.SIFT_create(contrastThreshold=.014, edgeThreshold=12)
    for image, mask, size in zip(images, masks, sizes, strict=True):
        if image.dtype != np.uint8 or mask.shape != image.shape[:2] or mask.ndim != 2:
            raise ValueError("Expected uint8 image and a co-located valid mask")
        scale = np.array(size, float) / np.array(image.shape[1::-1], float)
        if not np.isfinite(scale).all() or min(scale) <= 0 or abs(scale[0]/scale[1]-1) > .005:
            raise ValueError("Calibration and input aspect ratios disagree")
        zoom.append(scale)
        gray = image if image.ndim == 2 else cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        kp, d = sift.detectAndCompute(gray, (mask != 0).astype(np.uint8)*255)
        if len(kp) < 2:
            raise ValueError("Too few unmasked features")
        raw.append(kp)
        desc.append(np.sqrt(d / np.maximum(d.sum(1, keepdims=True), 1e-7)))
    matcher = cv2.BFMatcher(cv2.NORM_L2)
    def best(a, b):
        pairs = matcher.knnMatch(a, b, k=2)
        return {m.queryIdx: (m.trainIdx, m.distance/max(n.distance, 1e-7))
                for pair in pairs if len(pair) == 2 for m,n in [pair]
                if m.distance < ratio*n.distance}
    lhs, rhs = best(*desc), best(*desc[::-1])
    rows = sorted((max(score, rhs[j][1]), i, j) for i, (j, score) in lhs.items()
                  if j in rhs and rhs[j][0] == i)
    if not rows:
        raise ValueError("No reciprocal matches")
    uv = np.array([[(np.array(raw[v][row[v+1]].pt)+.5)*zoom[v]-.5 for row in rows]
                   for v in range(2)])
    xyz, good = triangulate(uv, cameras, min_ray, max_error)
    # A close seed is stronger than accepting a free 2D homography in an
    # almost-planar scene. No anchor-free pose claim is made for these tracks.
    selected, hist = [], [{}, {}]
    for i in np.flatnonzero(good):
        cell = [tuple(np.floor(uv[j, i] / sizes[j] * [22, 15]).astype(int)) for j in range(2)]
        if any(h.get(key, 0) >= 4 for h, key in zip(hist, cell)):
            continue
        if selected:
            d = np.linalg.norm(uv[:, selected] - uv[:, i:i+1], axis=2)
            if np.min(d / np.array(sizes)[:, 0, None]) < .0025:
                continue
        for j in range(2):
            hist[j][cell[j]] = hist[j].get(cell[j], 0)+1
        selected.append(i)
        if len(selected) >= max_points:
            break
    if len(selected) < 12 or min(map(len, hist)) < 6:
        raise ValueError("Insufficient distributed correspondences after geometric checks")
    report = dict(keypoints=list(map(len, raw)), mutual=len(rows), geometric_inliers=int(good.sum()),
                  cells=list(map(len, hist)), retained=len(selected))
    return uv[:,selected], xyz[selected], report

def adjust_pair(uv, xyz, initial, camera_fn, train_residual, *,
                feature_sigma=1.5, min_ray=1.25, max_error=3., weights=None):
    """Joint two-view robust bundle adjustment, including optional scene parameters.

    camera_fn(params) returns two camera mappings. train_residual(params)
    must constrain the gauge (pose AND scale) with training anchors or
    priors. The caller owns all structural constraints and their sigmas.
    """
    uv, xyz, initial = [np.asarray(a, float) for a in (uv, xyz, initial)]
    m, n = len(xyz), len(initial)
    weights = np.ones(m) if weights is None else np.asarray(weights, float)
    if (m < 12 or m > 256 or uv.shape != (2, m, 2) or xyz.shape != (m, 3) or
        weights.shape != (m,) or (weights <= 0).any() or feature_sigma <= 0 or
        not all(np.isfinite(a).all() for a in (uv, xyz, initial, weights))):
        raise ValueError("Invalid tracks, weights or initial parameters")
    first_train = np.asarray(train_residual(initial), float).ravel()
    if len(first_train) < 7:
        raise ValueError("Insufficient pose/scale constraints")
    _, old, _, _ = _quality(uv, xyz, camera_fn(initial), min_ray, max_error)
    seed = np.r_[initial, xyz.ravel()]
    # Scale observations in pixel units. Each xyz affects only its own two
    # projections. Finite differences for the small camera/shape block and
    # analytic point blocks avoid 3M additional camera evaluations per step.
    scales = np.sqrt(weights) / feature_sigma

    def cost(params):
        p = params[:n]
        w = params[n:].reshape(-1, 3)
        cams = camera_fn(p)
        delta = np.array([project(w, c)[0] for c in cams])-uv
        return np.r_[np.asarray(train_residual(p), float).ravel(), (delta*scales[None,:,None]).ravel()]

    def jac(params):
        p = params[:n]
        w = params[n:].reshape(-1, 3)
        J = np.zeros((len(first_train)+4*m, n+3*m))
        base = cost(params)
        for j in range(n):
            h = 2e-7 * max(1., abs(p[j]))
            moved = params.copy()
            moved[j] += h
            J[:, j] = (cost(moved)-base)/h
        for j, cam in enumerate(camera_fn(p)):
            r, o, _, f, k = _parts(cam)
            q = (w-o) @ r.T
            inv = 1./np.maximum(q[:,2], 1e-7)
            a = q[:,:2]*inv[:,None]
            # d(pixel)/d(x,y) with radial distortion, then perspective.
            outer = a[:,:,None]*a[:,None,:]
            d = (1+k*(a*a).sum(1))[:,None,None]*np.eye(2) + 2*k*outer
            proj = np.broadcast_to(np.eye(2,3), (m,2,3)).copy()
            proj[:,:,2] = -a*(q[:,2:] > 1e-7)
            block = (d @ proj @ r) * (inv*f*scales)[:,None,None]
            row0 = len(first_train)+j*2*m+2*np.arange(m)
            col0 = n+3*np.arange(m)
            J[row0[:,None,None]+np.arange(2)[None,:,None],
              col0[:,None,None]+np.arange(3)[None,None,:]] = block
        return J

    result = least_squares(cost, seed, jac=jac, loss="soft_l1", x_scale="jac", max_nfev=120)
    if not result.success or not np.isfinite(result.x).all():
        raise RuntimeError("Bundle adjustment did not converge")
    p = result.x[:n]
    pts = result.x[n:].reshape(-1,3)
    cams = camera_fn(p)
    keep, errors, angles, z = _quality(uv, pts, cams, min_ray, max_error)
    if keep.sum() < 12 or keep.mean() < .5:
        raise ValueError("Unreliable two-view solution")
    report = dict(iterations=result.nfev, accepted=int(keep.sum()), rejected=int((~keep).sum()),
                  ray_deg_median=float(np.median(angles[keep])),
                  train_feature_before_px=float(np.median(old[:,keep])),
                  train_feature_after_px=float(np.median(errors[:,keep])),
                  train_feature_p95_px=float(np.percentile(errors[:,keep],95)))
    return dict(params=p, cameras=cams, points=pts[keep], uv=uv[:,keep],
                z=z[:,keep], angles=angles[keep], valid=keep, report=report)


def refine_cameras(uv, xyz, initial_cameras, anchors=(), **options):
    """Fit nominal poses with soft camera priors and optional fixed 3D anchors.

    anchors: rows of {view: 0|1, xyz: [x,y,z], uv: [x,y], sigma_px: ...}.
    Unsurveyed inputs cannot produce a surveyed output. Seed translations
    use the same unit as the prior geometry and the returned point cloud.
    """
    parts = list(map(_parts, initial_cameras))
    baseline = np.linalg.norm(parts[0][1]-parts[1][1])
    if baseline < 1e-8:
        raise ValueError("Coincident seed cameras")
    scales = np.array([.035*baseline]*3+[.016]*3+[.018,.016])
    def cameras(p):
        out = []
        for offset, (r,o,c,f,k) in zip(p.reshape(2,8), parts, strict=True):
            v = offset*scales
            out.append(dict(rotation_cw=Rotation.from_rotvec(v[3:6]).as_matrix() @ r,
                            position=o+v[:3], principal_px=c, fx_px=f*math.exp(v[6]), k1=k+v[7]))
        return out
    def train(p):
        cams = cameras(p)
        a = list(p)
        for row in anchors:
            if row["view"] not in (0,1) or row.get("sigma_px", 2.) <= 0:
                raise ValueError("Invalid training anchor")
            pixel = project([row["xyz"]], cams[row["view"]])[0][0]
            a.extend((pixel-row["uv"])/row.get("sigma_px",2.))
        return np.asarray(a)
    return adjust_pair(uv, xyz, np.zeros(16), cameras, train, **options)
