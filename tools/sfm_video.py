"""Sparse structure from motion for preselected frames of one continuous shot.

Call solve_video with a fixed image size and mutually compatible intrinsics.
Masks must remove moving people, vehicles, captions, insets and reflections
that cannot support static geometry. Zero pixels are excluded. No image or
other data is written. A returned baseline is one arbitrary unit. Register
the result to independent, well-distributed site controls before using metres.
Only accept externally validated solutions. A low fit residual measures
internal consistency and cannot certify metric accuracy or scene identity.
"""
from itertools import combinations
import math

import cv2 as cv
import numpy as np
from types import SimpleNamespace
from scipy.sparse import csr_matrix, diags
from scipy.sparse.linalg import spsolve


def _camera(f, center):
    return np.array([[f, 0., center[0]], [0., f, center[1]], [0., 0., 1.]])


def _distortion(k):
    return np.array([k, 0., 0., 0., 0.])


def _rays(uv, K, k):
    xy = cv.undistortPoints(np.ascontiguousarray(uv, dtype=np.float64),
                            K, _distortion(k)).reshape(-1, 2)
    return np.column_stack((xy, np.ones(len(xy))))


def _unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1.e-12)


def _angle(a, b):
    return np.degrees(np.arccos(np.clip(np.sum(_unit(a) * _unit(b), axis=-1), -1., 1.)))


def _coverage(uv, wh):
    cell = np.clip(np.floor(4 * uv / wh), 0, 3).astype(int)
    return len(np.unique(4 * cell[:, 1] + cell[:, 0]))


def _features(detector, frame, mask):
    if frame.ndim == 3:
        frame = cv.cvtColor(frame, cv.COLOR_BGR2GRAY)
    # Exclude keypoints whose descriptor patches would cross a mask boundary.
    keep = None if mask is None else np.ascontiguousarray(mask > 0, dtype=np.uint8)
    keys, desc = detector.detectAndCompute(frame, keep)
    if desc is None:
        return np.empty((0, 2)), None
    dist = cv.distanceTransform(keep, cv.DIST_L2, 3) if keep is not None else None
    choose = []
    seen = set()
    for i, kp in enumerate(keys):
        x, y = map(round, kp.pt)
        if not (0 <= y < frame.shape[0] and 0 <= x < frame.shape[1]):
            continue
        if dist is not None and dist[y, x] < max(3., 4. * kp.size):
            continue
        # Multiple orientations at a pixel represent a single observation.
        if (x, y) not in seen:
            choose.append(i)
            seen.add((x, y))
    if len(choose) < 2:
        return np.empty((0, 2)), None
    d = desc[choose]
    d = np.sqrt(d / np.maximum(d.sum(axis=1, keepdims=True), 1.e-8))
    return np.array([keys[i].pt for i in choose]), d


def _matches(a, b):
    if a is None or b is None:
        return np.empty((0, 2), int), np.empty(0)
    matcher = cv.BFMatcher(cv.NORM_L2)

    def unique(x, y):
        return {m.queryIdx: (m.trainIdx, m.distance / n.distance)
                for m, n in matcher.knnMatch(x, y, k=2)
                if m.distance < .79 * n.distance}

    ab, ba = unique(a, b), unique(b, a)
    pairs = [(i, j, max(ratio, ba[j][1])) for i, (j, ratio) in ab.items()
             if j in ba and ba[j][0] == i]
    arr = np.asarray(pairs).reshape(-1, 3)
    return arr[:, :2].astype(int), arr[:, 2]


def _triangulate(ray_a, ray_b, A, B):
    p = cv.triangulatePoints(A, B, ray_a[:, :2].copy().T, ray_b[:, :2].copy().T).T
    result = np.full((len(p), 3), np.nan)
    np.divide(p[:, :3], p[:, 3:4], out=result, where=np.abs(p[:, 3:4]) > 1.e-12)
    return result


def _pair(i, j, features, K, k1, wh, px, common=None):
    """Test competing planar and calibrated motion models on matched pixels."""
    ia, a = features[i]
    ib, b = features[j]
    known = common is not None
    if known:
        links = np.column_stack((common, common))
        costs = np.zeros(len(common))
    else:
        links, costs = _matches(a, b)
    info = dict(pair=[i, j], matches=len(links))
    accepted = np.zeros(len(links), bool)

    def result(reason, pose=None):
        info['reason'] = reason
        return info, links[accepted], costs[accepted], pose

    if len(links) < (7 if known else 12):
        return result('too_few_matches')
    u, v = ia[links[:, 0]], ib[links[:, 1]]
    ra, rb = _rays(u, K, k1), _rays(v, K, k1)
    xy = (ra @ K.T)[:, :2].copy()
    dest = (rb @ K.T)[:, :2].copy()
    info['flow_px'] = float(np.median(np.linalg.norm(u - v, axis=1)))
    H, _ = cv.findHomography(xy, dest, cv.USAC_MAGSAC, 2.4 * px)
    h_error = np.full(len(links), np.inf)
    if H is not None and np.isfinite(H).all():
        h_error = np.linalg.norm(cv.perspectiveTransform(xy[:, None], H)[:, 0] - dest, axis=1)
        accepted |= h_error < 2.5 * px
        # Local area scale at the principal point; near-identity indicates
        # neither zoom nor depth by itself. Test the rays as well.
        p = K[:2, 2]
        w = H[2, :2] @ p + H[2, 2]
        if abs(w) > 1.e-8:
            info['center_scale'] = float(np.sqrt(abs(np.linalg.det(H) / w ** 3)))
    info['homography_fraction'] = float(np.mean(accepted))
    if accepted.sum() >= (6 if known else 10):
        x, y = _unit(ra[accepted]), _unit(rb[accepted])
        left, _, vt = np.linalg.svd(y.T @ x)
        rot = left @ np.diag([1., 1., np.linalg.det(left @ vt)]) @ vt
        err = np.radians(_angle(ra @ rot.T, rb)) * K[0, 0]
        info['rotation_residual_px'] = float(np.median(err))
        if np.mean(err < 2.1 * px) > .8:
            return result('rotation_or_static')
    # Homography-supported matches can extend tracks even if this pair
    # cannot initialize a baseline. Never infer depth from those matches alone.
    if np.mean(accepted) > (.91 if known else .84):
        zoom = abs(info.get('center_scale', 1.) - 1.) > .012
        return result('planar_or_zoom' if zoom else 'planar_or_small_motion')

    # Some OpenCV releases signal a singular five-point polynomial with
    # an exception (e.g. a stationary matte around a zooming image).
    try:
        E, inliers = cv.findEssentialMat(xy, dest, K, method=cv.RANSAC, prob=.999,
                                         threshold=1.35 * px, maxIters=1400)
    except cv.error:
        return result('degenerate_correspondences')
    if E is None or inliers is None or len(E) != 3 or not np.isfinite(E).all():
        return result('no_essential_matrix')
    epi = inliers[:, 0] > 0
    info['essential_inliers'] = int(epi.sum())
    if epi.sum() < max(6 if known else 16, .42 * len(links)):
        return result('weak_epipolar_support')
    accepted |= epi
    count, R, t, flags, _ = cv.recoverPose(E, xy, dest, K, distanceThresh=150.,
                                            mask=inliers.copy())
    good = flags[:, 0] > 0
    info['positive'] = int(count)
    if count < max(6 if known else 24, .68 * epi.sum()):
        return result('weak_cheirality')
    angle = _angle(ra @ R.T, rb)
    info['angle_deg'] = float(np.median(angle[good]))
    if info['angle_deg'] < 1.45:
        return result('weak_parallax')
    good &= angle > .92
    relief = good & (h_error > 3.6 * px)
    info['off_plane'] = int(relief.sum())
    if relief.sum() < max(2 if known else 12, .14 * good.sum()):
        return result('homography_dominant')
    cells = min(_coverage(u[good], wh), _coverage(v[good], wh))
    info['cells'] = cells
    if (cells < (3 if known else 5) or
            min(_coverage(u[relief], wh), _coverage(v[relief], wh)) < (2 if known else 3)):
        return result('localized_motion')
    score = float(np.sqrt(good.sum() * relief.sum()) * min(6., info['angle_deg']) * cells)
    return result('usable', (score, i, j, R, t.ravel(), links[good], 'essential'))


def _tracks(features, edges):
    # Greedy association with a hard one-keypoint-per-frame constraint.
    groups, owner = {}, {}
    for _, a, b in sorted(edges):
        i = owner.get(a, a)
        j = owner.get(b, b)
        if i == j:
            continue
        g = groups.get(i, {a[0]: a[1]})
        h = groups.get(j, {b[0]: b[1]})
        if not g.keys().isdisjoint(h):
            continue
        if len(g) < len(h):
            i, j, g, h = j, i, h, g
        g.update(h)
        groups[i] = g
        groups.pop(j, None)
        for token in h.items():
            owner[token] = i
    ids = sorted(groups.values(), key=lambda g: -len(g))
    key = np.full((len(ids), len(features)), -1, int)
    uv = np.full((*key.shape, 2), np.nan)
    for n, track in enumerate(ids):
        for frame, idx in track.items():
            key[n, frame] = idx
            uv[n, frame] = features[frame][0][idx]
    return key, uv


def _project(xyz, R, t, K, k):
    x = xyz @ R.T + t
    good = np.isfinite(x).all(axis=1) & (x[:, 2] > 1.e-5)
    xy = x[:, :2] / np.where(good, x[:, 2], 1.)[:, None]
    factor = 1. + k * np.sum(xy * xy, axis=1, keepdims=True)
    uv = xy * factor * K[0, 0] + K[:2, 2]
    return np.where(good[:, None], uv, np.nan)


def _new_points(rays, uv, R, t, K, k, px, registered, possible):
    """Select the best supported, widest triangulation of each new track."""
    count = np.zeros(len(uv))
    xyz = np.full((len(uv), 3), np.nan)
    for a, b in combinations(registered, 2):
        seen = possible & np.isfinite(rays[:, [a, b], 0]).all(axis=1)
        ids = np.flatnonzero(seen)
        if not len(ids):
            continue
        angle = _angle(rays[ids, a] @ R[a], rays[ids, b] @ R[b])
        ids, angle = ids[angle > 1.], angle[angle > 1.]
        if not len(ids):
            continue
        X = _triangulate(rays[ids, a], rays[ids, b],
                         np.column_stack((R[a], t[a])), np.column_stack((R[b], t[b])))
        score = np.minimum(angle, 20.) / 25.
        for j in registered:
            p = _project(X, R[j], t[j], K, k)
            ok = np.linalg.norm(p - uv[ids, j], axis=1) < 3.2 * px
            score += ok
            if j in (a, b):
                score[~ok] = -np.inf
        win = score > count[ids]
        xyz[ids[win]] = X[win]
        count[ids[win]] = score[win]
    return xyz


def _pnp(X, uv, K, k, px, wh, known):
    minimum = 6 if known else 12
    if len(X) < minimum:
        return None
    dist = _distortion(k)
    ok, r, t, inliers = cv.solvePnPRansac(
        X, uv, K, dist, iterationsCount=300, reprojectionError=4. * px,
        confidence=.999, flags=cv.SOLVEPNP_EPNP)
    if not ok or inliers is None or len(inliers) < max(minimum, .35 * len(X)):
        return None
    ids = inliers.ravel()
    r, t = cv.solvePnPRefineLM(X[ids], uv[ids], K, dist, r, t)
    R = cv.Rodrigues(r)[0]
    projected = _project(X, R, t.ravel(), K, k)
    kept = np.linalg.norm(projected - uv, axis=1) < 4. * px
    if kept.sum() < max(minimum, .35 * len(X)) or _coverage(uv[kept], wh) < (3 if known else 4):
        return None
    return R, t.ravel(), int(kept.sum())


def _errors(xyz, uv, R, t, K, k, registered):
    err = np.full(uv.shape[:2], np.inf)
    for j in registered:
        v = _project(xyz, R[j], t[j], K, k)
        residual = np.linalg.norm(v - uv[:, j], axis=1)
        err[:, j] = np.where(np.isfinite(residual), residual, np.inf)
    return err


def _angles(xyz, keep, R, t, registered):
    """Largest angle between two valid, forward viewing rays per point."""
    best = np.zeros(len(keep))
    directions = {i: _unit(xyz + t[i] @ R[i]) for i in registered}
    for i, j in combinations(registered, 2):
        angle = _angle(directions[i], directions[j])
        best = np.maximum(best, np.where(keep[:, i] & keep[:, j], angle, 0.))
    return best


def _sparse_lm(evaluate, x, lo, hi, px, max_steps=140):
    # Damped reweighted least squares, using a sparse normal matrix. Free
    # cameras form a small block, with each point coupled only to its views.
    # Keep a direction on an active calibration boundary fixed when needed.
    def cost_of(res):
        return float(px * np.sum(np.hypot(px, res) - px))

    current, J = evaluate(x)
    cost = cost_of(current)
    damping = 1.e-3
    status = 0
    calls = 1
    for _ in range(max_steps):
        w = px / np.hypot(px, current)
        H = (J.T @ J.multiply(w[:, None])).tocsc()
        g = J.T @ (w * current)
        diag = np.maximum(H.diagonal(), 1.e-10)
        pg = g.copy()
        pg[((x == lo) & (g > 0.)) | ((x == hi) & (g < 0.))] = 0.
        optimality = float(np.max(np.abs(pg) / np.sqrt(diag)))
        if optimality < 1.e-5:
            status = 1
            break
        A = H + diags(diag * damping, format='csc')
        fixed = lo == hi
        step = np.zeros_like(x)
        for __ in range(4):
            rhs = -g - A @ step
            if fixed.any():
                step[~fixed] = spsolve(A[~fixed][:, ~fixed], rhs[~fixed])
            else:
                step = spsolve(A, rhs)
            trial = x + step
            outside = (trial < lo) | (trial > hi)
            if not (outside & ~fixed).any():
                break
            fixed |= outside
            step[:] = 0.
            step[fixed] = np.clip(trial, lo, hi)[fixed] - x[fixed]
        if not np.isfinite(step).all():
            break
        xt = np.clip(x + step, lo, hi)
        step = xt - x
        predicted = -np.dot(g, step) - .5 * np.dot(step, H @ step)
        new, new_j = evaluate(xt)
        calls += 1
        gain = cost - cost_of(new)
        rho = gain / predicted if predicted > 0. else -1.
        if np.isfinite(rho) and rho > 1.e-4:
            x, current, J = xt, new, new_j
            cost -= gain
            damping = max(1.e-12, damping * max(.333, 1. - (2. * min(rho, 1.) - 1.) ** 3))
            if gain <= 1.e-8 * max(1., cost) and optimality < 1.e-3:
                status = 2
                break
        else:
            damping *= 5.
            if damping > 1.e10:
                break
    active = ((x - lo) < 1.e-5) | ((hi - x) < 1.e-5)
    return SimpleNamespace(x=x, cost=cost, status=status, nfev=calls, active_mask=active,
                           optimality=optimality)


def _bundle(xyz, uv, keep, R, t, K, k, registered, f0, k0, px, weight, fixed):
    """Robust BA. Fix one pose and the largest second-camera t component.

    The sparse Jacobian is assembled analytically per view. OpenCV supplies
    rotation and translation derivatives. Point derivatives follow by the
    chain rule from the translation columns.
    """
    # The parameters are log-f, k1, six values per adjustable pose, then point charts.
    # A frozen translation coordinate fixes the similarity gauge without
    # adding a high-weight pseudo-measurement.
    frames = np.asarray(registered)
    poses = np.stack([np.r_[cv.Rodrigues(R[j])[0].ravel(), t[j]] for j in frames])
    freeze = np.zeros(poses.shape, bool)
    freeze[0, :] = True
    freeze[1, 3 + np.argmax(np.abs(t[frames[1]]))] = True
    free = ~freeze
    pose_cols = np.full(poses.shape, -1)
    pose_cols[free] = np.arange(free.sum()) + 2
    xyz_cols = np.arange(xyz.size).reshape(xyz.shape) + 2 + free.sum()
    groups = []
    rows, cols = [], []
    row = 0
    for z, j in enumerate(frames):
        ids = np.flatnonzero(keep[:, j])
        if not len(ids):
            continue
        n = len(ids)
        start = np.r_[0, 1, pose_cols[z, free[z]]]
        jc = np.column_stack((np.tile(start, (n, 1)), xyz_cols[ids]))
        cols.append(np.repeat(jc, 2, axis=0).ravel())
        rows.append(np.repeat(np.arange(row, row + 2 * n), jc.shape[1]))
        groups.append((z, ids, uv[ids, j]))
        row += 2 * n
    rr = np.concatenate([*rows, [row, row+1]])
    cc = np.concatenate([*cols, [0, 1]])
    # Inverse range along a local bearing chart keeps distant points
    # numerically comparable with nearby scene details.
    bearing = _unit(xyz)
    axis = np.eye(3)[np.argmin(np.abs(bearing), axis=1)]
    du = _unit(np.cross(bearing, axis))
    dv = np.cross(bearing, du)
    params = np.zeros_like(xyz)
    params[:, 2] = 1. / np.linalg.norm(xyz, axis=1)
    init = np.r_[np.log(K[0, 0] / f0), k, poses[free], params.ravel()]
    # Conservative range for a conventional lens with only k1 modelled.
    radius = np.linalg.norm(K[:2, 2]) / f0
    span = min(.17, .08 / (radius * radius))
    lo, hi = np.full(len(init), -np.inf), np.full(len(init), np.inf)
    lo[:2], hi[:2] = [-.25, k0 - span], [.25, k0 + span]
    if fixed:
        lo[:2] = hi[:2] = init[:2]
    scale = np.sqrt(weight)

    def unpack(p):
        poses[free] = p[2:2 + free.sum()]
        ab = p[-xyz.size:].reshape(xyz.shape)
        inv = ab[:, 2:]
        # Preserve the sign for cheirality filtering after optimization.
        denom = np.where(np.abs(inv) < 1.e-9, 1.e-9, inv)
        X = (bearing + ab[:, 0:1]*du + ab[:, 1:2]*dv) / denom
        return X, _camera(f0 * math.exp(p[0]), K[:2, 2]), p[1], denom

    def evaluate(p):
        X, fit_K, fit_k, inv = unpack(p)
        basis = np.stack((du, dv, -X), axis=2) / inv[:, :, None]
        residuals, jac = [], []
        for z, ids, obs in groups:
            r, translation = poses[z, :3], poses[z, 3:]
            pred, slope = cv.projectPoints(X[ids], r, translation, fit_K, _distortion(fit_k))
            pp = pred.reshape(-1, 2)
            residuals.append(((pp - obs) * scale[ids, None]).ravel())
            dX = (slope[:, 3:6] @ cv.Rodrigues(r)[0]).reshape(-1, 2, 3)
            D = np.column_stack(((pp - K[:2, 2]).ravel(), slope[:, 10],
                                 slope[:, :6][:, free[z]], (dX @ basis[ids]).reshape(-1, 3)))
            jac.append((D * np.repeat(scale[ids], 2)[:, None]).ravel())
        residuals.append([p[0] / .10, (fit_k - k0) / .065])
        jac.append([10., 1. / .065])
        J = csr_matrix((np.concatenate(jac), (rr, cc)), shape=(row + 2, len(p)))
        return np.concatenate(residuals), J

    fit = _sparse_lm(evaluate, init, lo, hi, px)
    X, new_K, new_k, _ = unpack(fit.x)
    for z, j in enumerate(frames):
        R[j] = cv.Rodrigues(poses[z, :3])[0]
        t[j] = poses[z, 3:]
    details = dict(evaluations=int(fit.nfev), status=int(fit.status),
                   cost=float(fit.cost), scaled_gradient=float(fit.optimality),
                   focal_px=float(new_K[0, 0]), k1=float(new_k),
                   intrinsics_at_limit=bool(not fixed and fit.active_mask[:2].any()),
                   focal_bound=bool(not fixed and fit.active_mask[0]),
                   k1_bound=bool(not fixed and fit.active_mask[1]))
    return X, new_K, float(new_k), details


def _pair_indices(n):
    # Prefer nearby frames for track continuity. Keep longer spans for
    # triangulation without quadratic descriptor matching on long sequences.
    spans = {1, 2, 3, 5, 8, n - 1, n // 2}
    return ((i, j) for i, j in combinations(range(n), 2) if n <= 10 or j - i in spans)


def _sample(uv, keep, wh, seed, max_points):
    """Prefer longer and spatially distributed tracks before optimization."""
    where = np.argmax(keep, axis=1)
    cell = np.clip((uv[np.arange(len(uv)), where] / wh * 6).astype(int), 0, 5)
    cell = 6 * cell[:, 1] + cell[:, 0]
    rng = np.random.default_rng(seed)
    order = np.lexsort((rng.random(len(uv)), -keep.sum(axis=1)))
    rank = np.zeros(len(order), int)
    count = np.zeros(36, int)
    for i in order:
        rank[i] = count[cell[i]]
        count[cell[i]] += 1
    return order[np.argsort(rank[order], kind='stable')[:max_points]]


def _zoom_sequence(pairs):
    """Reject a coherent zoom where long-baseline matches can span layers.

    Animated insets have moving edges and background matches that may survive
    individual epipolar tests. The dominant short-span transforms must also
    supply translation evidence before accepting the longer spans.
    """
    adjacent = [p for p in pairs if p['pair'][1] - p['pair'][0] == 1 and
                p.get('center_scale', 0.) > 0.]
    if len(adjacent) < 2:
        return False
    zoom = [math.log(p['center_scale']) for p in adjacent
            if p['homography_fraction'] >= .72 and p['reason'] != 'usable']
    if len(zoom) < .7 * len(adjacent):
        return False
    return (abs(sum(zoom)) > .095 and abs(np.median(zoom)) > .012 and
            abs(sum(zoom)) > .88 * sum(abs(v) for v in zoom))


def _setup(n, wh, focal_px, k1, max_features, max_points, seed):
    w, h = wh.astype(int).tolist()
    f0 = float(focal_px if focal_px is not None else .88 * max(h, w))
    if not np.isfinite([f0, k1]).all() or f0 <= 0 or abs(k1) > .5:
        raise ValueError('Invalid initial focal length or k1')
    if not (isinstance(max_features, int) and max_features >= 32 and
            isinstance(max_points, int) and max_points >= 24):
        raise ValueError('Use at least 32 requested features and 24 reconstructed points')
    if not isinstance(seed, int) or not 0 <= seed < 2 ** 31:
        raise ValueError('Expected a nonnegative signed 32-bit seed')
    center = wh * .5
    K = _camera(f0, center)
    px = float(np.clip(max(h, w) / 1152., .8, 1.8))
    pairs = []
    report = dict(frame_count=n, input_size=[w, h], focal_prior_px=f0,
                  k1_prior=float(k1), pairs=pairs, feature_count=[], pnp_support={},
                  scale='relative', fit_errors='in_sample')
    out = dict(ok=False, reason='', registered=[], failed=list(range(n)),
               seed_pair=None, focal_px=f0, k1=float(k1), principal_px=center.tolist(),
               R=np.full((n, 3, 3), np.nan), t=np.full((n, 3), np.nan),
               points=np.empty((0, 3)), observations=np.empty((0, 4)), report=report)

    return out, K, px


def _reject(out, reason):
    out['reason'] = reason
    return out


def solve_video(frames, masks=None, *, focal_px=None, k1=0., max_features=2500,
                max_points=600, seed=7, training_tracks=None, fixed_intrinsics=False):
    """Fit shared square-pixel f and radial k1 to one short shot.

    frames: equal-size uint8 gray or BGR arrays, ideally 5 to 12 keyframes.
    masks: one HxW array per frame, nonzero for allowed static texture.
    focal_px: starting focal length at the given image scale. Defaults to
        0.88 times the longer side. Supply a measured value where possible.
    k1: initial coefficient, OpenCV convention in normalized coordinates.
    training_tracks: optional hand-associated training rows as in solve_tracks.
        Initializes from these poses, triangulates additional automatic tracks
        and optimizes all observations jointly. Unnamed features have None IDs.
    fixed_intrinsics: lock f and k1 at given values for a separate calibrated
        or sensitivity run. A locked lens is an assumption unless measured.
    R and t map world XYZ to camera coordinates (x right, y down, z forward).
    Output 'observations' has frame ID, point ID, u, v per row. Indices start
    at zero in input order. Missing poses have NaNs. All positions are in
    arbitrary units, with a unit seed baseline and origin at seed camera A.
    Returns ok=False with empty geometry on insufficient evidence. 'report'
    contains JSON-compatible diagnostics. Fit errors are in sample only.
    """
    frames = list(frames)
    n = len(frames)
    if not n:
        raise ValueError('At least one frame is required')
    masks = [None] * n if masks is None else list(masks)
    if len(masks) != n:
        raise ValueError('Expected one static mask per frame')
    if not isinstance(frames[0], np.ndarray) or frames[0].ndim < 2:
        raise ValueError('Invalid frame array')
    h, w = frames[0].shape[:2]
    wh = np.array([w, h], float)
    for frame, mask in zip(frames, masks):
        if (not isinstance(frame, np.ndarray) or frame.dtype != np.uint8 or
                frame.shape not in ((h, w), (h, w, 3)) or min(h, w) < 32):
            raise ValueError('Use equal-size uint8 gray or BGR frames, at least 32x32')
        if mask is not None and (np.shape(mask) != (h, w) or not np.isfinite(mask).all()):
            raise ValueError('Each static mask must have frame dimensions and finite values')
    out, K, px = _setup(n, wh, focal_px, k1, max_features, max_points, seed)
    report = out['report']
    report.update(fixed_intrinsics=bool(fixed_intrinsics),
                  association='automatic' if training_tracks is None else 'hybrid')
    pairs = report['pairs']
    if n < 3:
        return _reject(out, 'need_three_frames')
    cv.setRNGSeed(seed)
    detector = cv.SIFT_create(nfeatures=max_features, contrastThreshold=.024)
    features = [_features(detector, im, mask) for im, mask in zip(frames, masks)]
    report['feature_count'] = [len(key) for key, _ in features]
    edges, seeds = [], []
    for i, j in _pair_indices(n):
        info, links, costs, pose = _pair(i, j, features, K, k1, wh, px)
        pairs.append(info)
        edges.extend((float(d), (i, int(a)), (j, int(b))) for (a, b), d in zip(links, costs))
        if pose is not None:
            seeds.append(pose)
    if _zoom_sequence(pairs):
        return _reject(out, 'zoom_or_dominant_plane')
    if training_tracks is not None:
        initial = solve_tracks(training_tracks, wh, focal_px=focal_px, k1=k1, seed=seed,
                               max_points=max_points, frame_count=n,
                               fixed_intrinsics=fixed_intrinsics)
        report['training_initialization'] = initial['reason']
        if not initial['ok']:
            return _reject(out, 'training_' + initial['reason'])
        ids, uv = _tracks(features, edges)
        return _augment(initial, ids, uv, out, px, seed, max_points)
    if not seeds:
        return _reject(out, 'no_reliable_baseline')
    ids, uv = _tracks(features, edges)
    return _fit_tracks(ids, uv, seeds, out, K, px, seed, max_points)


def _fit_tracks(ids, uv, seeds, out, K, px, seed, max_points, names=None):
    report = out['report']
    k1 = out['k1']
    wh = np.array(report['input_size'])
    known = names is not None
    minimum = 6 if known else 16
    min_tracks = 7 if known else 24
    report['matched_tracks'] = len(ids)
    rays = np.full((*uv.shape[:2], 3), np.nan)
    visible = ids >= 0
    rays[visible] = _rays(uv[visible], K, k1)
    R, t = out['R'].copy(), out['t'].copy()
    # A seed must extend into another frame. Avoid selecting isolated stills
    # even if their two-view score is high.
    for _, a, b, rot, trans, linked, mode in sorted(seeds, key=lambda s: -s[0]):
        R[a], t[a] = np.eye(3), 0.
        R[b], t[b] = rot, trans
        map_a = np.full(2 + max(linked[:, 0].max(), ids[:, a].max()), -2, int)
        map_a[linked[:, 0]] = linked[:, 1]
        possible = (map_a[ids[:, a]] == ids[:, b]) & (visible.sum(axis=1) >= 3)
        if possible.sum() < minimum:
            continue
        registered = [a, b]
        xyz = _new_points(rays, uv, R, t, K, k1, px, registered, possible)
        if np.isfinite(xyz[:, 0]).sum() < minimum:
            continue
        pending = sorted(set(range(len(R))) - set(registered))
        while pending:
            support = np.isfinite(xyz[:, 0, None]) & visible
            for j in sorted(pending, key=lambda j: -support[:, j].sum()):
                take = support[:, j]
                try:
                    pose = _pnp(xyz[take], uv[take, j], K, k1, px, wh, known)
                except cv.error:
                    # A singular subset can become usable with another view.
                    continue
                if pose is not None:
                    R[j], t[j], count = pose
                    report['pnp_support'][str(j)] = count
                    registered.append(j)
                    pending.remove(j)
                    break
            else:
                break
            if pending:
                missing = ~np.isfinite(xyz[:, 0]) & (visible[:, registered].sum(axis=1) >= 2)
                missing &= visible[:, j] & visible[:, pending].any(axis=1)
                extra = _new_points(rays, uv, R, t, K, k1, px, registered, missing)
                xyz[missing] = extra[missing]
        if len(registered) >= 3:
            break
    else:
        return _reject(out, 'insufficient_multiview_support')
    R[pending], t[pending] = np.nan, np.nan
    out['seed_pair'] = [a, b]
    report['initialization'] = mode
    report['attempted_registration'] = registered.copy()

    # Re-triangulate across all registered views, then omit weak tracks.
    possible = visible[:, registered].sum(axis=1) >= 2
    xyz = _new_points(rays, uv, R, t, K, k1, px, registered, possible)
    keep = _errors(xyz, uv, R, t, K, k1, registered) < 4. * px
    valid = keep.sum(axis=1) >= 2
    report['triangulated'] = int(valid.sum())
    if valid.sum() < min_tracks:
        return _reject(out, 'too_few_points')
    chosen = np.flatnonzero(valid)[_sample(uv[valid], keep[valid], wh, seed, max_points)]
    xyz, uv, keep = xyz[chosen], uv[chosen], keep[chosen]
    if known:
        names = np.asarray(names, dtype=object)[chosen]
    return _finish(out, xyz, uv, keep, R, t, K, float(k1), px, names)


def _finish(out, xyz, uv, keep, R, t, K, k, px, names, weight=None):
    report = out['report']
    registered = report['attempted_registration']
    b = registered[1]
    pending = sorted(set(range(len(R))) - set(registered))
    f0, k1 = report['focal_prior_px'], report['k1_prior']
    known = report['association'] == 'manual'
    min_tracks = 7 if known else 24
    min_triples = 5 if known else 12
    min_view = 6 if known else 10
    if weight is None:
        weight = np.ones(len(xyz))
    report['bundle'] = []
    for step in range(2):
        if (min(keep[:, registered].sum(axis=0)) < min_view or
                (keep.sum(axis=1) >= 3).sum() < min_triples):
            return _reject(out, 'weak_multiview_coverage')
        xyz, K, k, info = _bundle(xyz, uv, keep, R, t, K, k, registered, f0, k1,
                                  px, weight, report['fixed_intrinsics'])
        report['bundle'].append(info)
        err = _errors(xyz, uv, R, t, K, k, registered)
        keep &= err < (3. if step == 0 else 2.6) * px
        angles = _angles(xyz, keep, R, t, registered)
        valid = (keep.sum(axis=1) >= 2) & (angles > 1.)
        xyz, uv, keep = xyz[valid], uv[valid], keep[valid]
        err, angles = err[valid], angles[valid]
        if names is not None:
            names = names[valid]
        weight = weight[valid]
        if len(xyz) < min_tracks:
            return _reject(out, 'weak_triangulation')
    triple = keep.sum(axis=1) >= 3
    errors = err[keep]
    info = dict(point_count=len(xyz), triple_tracks=int(triple.sum()), observations=len(errors),
                angle_deg=float(np.median(angles)), median_px=float(np.median(errors)),
                p95_px=float(np.percentile(errors, 95)), support=keep.sum(axis=0).tolist())
    report.update(info)
    if triple.sum() < min_triples or min(keep[:, registered].sum(axis=0)) < min_view:
        return _reject(out, 'weak_multiview_coverage')
    if info['angle_deg'] < 1.45 or info['median_px'] > 1.15 * px:
        return _reject(out, 'unstable_geometry')
    if report['bundle'][-1]['intrinsics_at_limit']:
        return _reject(out, 'unstable_intrinsics')
    if report['bundle'][-1]['status'] == 0:
        return _reject(out, 'bundle_not_converged')
    # Bundle adjustment fixes one t component. Normalize the final gauge.
    norm = np.linalg.norm(t[b])
    centers = np.array([-t[i] @ R[i] for i in registered]) / norm
    if max(np.minimum(np.linalg.norm(centers - centers[0], axis=1),
                      np.linalg.norm(centers - centers[1], axis=1))) < .02:
        return _reject(out, 'repeated_viewpoint')
    j, m = np.nonzero(keep.T)
    if report['association'] == 'hybrid':
        report['automatic_points'] = int(sum(name is None for name in names))
        report['training_points'] = len(names) - report['automatic_points']
        if report['automatic_points'] < 12 or report['training_points'] < 7:
            return _reject(out, 'weak_mixed_support')
    if names is not None:
        out['point_ids'] = names.tolist()
    out['weight'] = weight.copy()
    out.update(ok=True, reason='ok', registered=sorted(registered), failed=pending,
               focal_px=float(K[0, 0]), k1=k, R=R, t=t / norm, points=xyz / norm,
               observations=np.column_stack((j, m, uv[m, j])))
    return out


def _lateral_seed(a, b, uv, common, K, k1, px, sign):
    """Resolve a planar initialization only with an explicit motion prior."""
    if len(common) < 7:
        return None
    x = _rays(uv[common, a], K, k1)
    y = _rays(uv[common, b], K, k1)
    H, consensus = cv.findHomography(x[:, :2].copy(), y[:, :2].copy(), cv.RANSAC,
                                      3. * px / K[0, 0])
    if H is None or not np.isfinite(H).all() or consensus.sum() < max(6, .55 * len(common)):
        return None
    try:
        _, rotations, translations, _ = cv.decomposeHomographyMat(H, np.eye(3))
    except cv.error:
        return None
    candidates = []
    for R, translation in zip(rotations, translations):
        t = _unit(translation.ravel())
        if not np.isfinite(R).all() or not np.isfinite(t).all():
            continue
        shift = -t @ R
        lateral = sign * shift[0]
        if lateral < .55:
            continue
        angle = _angle(x @ R.T, y)
        X = _triangulate(x, y, np.eye(3, 4), np.column_stack((R, t)))
        good = angle > 1.
        for j, rot, trans in ((a, np.eye(3), np.zeros(3)), (b, R, t)):
            error = _project(X, rot, trans, K, k1) - uv[common, j]
            good &= np.linalg.norm(error, axis=1) < 3.5 * px
        if good.sum() < max(6, .65 * len(common)) or np.median(angle[good]) < 1.45:
            continue
        score = good.sum() * min(6., np.median(angle[good])) * lateral
        # Prefer a supported essential matrix. These lower-ranked seeds
        # depend explicitly on the supplied motion direction.
        links = np.column_stack((common[good], common[good]))
        candidates.append((-1. / score, a, b, R, t, links, 'lateral_prior'))
    return max(candidates, key=lambda s: s[0], default=None)


def solve_tracks(tracks, image_size, *, focal_px=None, k1=0., max_points=600,
                 seed=7, frame_count=None, lateral_sign=None, fixed_intrinsics=False):
    """Fit hand-associated *training* tracks using the same camera and BA.

    Each row is {'view': zero-based frame index, 'id': feature name,
    'uv': [u, v]}. image_size is (width, height). Specify frame_count to
    include trailing frames without observations. 'point_ids' maps each
    final point back to its feature name. The small-sample thresholds are
    lower than solve_video (7 points, 6 per camera, 5 three-view tracks).

    If motion direction is independently known, lateral_sign may be +1
    (camera moving right) or -1 (left). This can disambiguate a homography
    seed. Such a solution is conditional on the prior. It cannot independently
    establish scene depth. Do not select it based on evaluation results.
    """
    wh = np.asarray(image_size, float)
    if (wh.shape != (2,) or not np.isfinite(wh).all() or (wh < 32).any()
            or not np.array_equal(wh, np.rint(wh))):
        raise ValueError('Expected image size as integer width and height')
    if lateral_sign not in (None, -1, 1):
        raise ValueError('Use lateral_sign +1, -1 or None')
    names, rows = {}, {}
    for row in tracks:
        if (not {'id', 'view', 'uv'} <= row.keys() or
                any(row[r] not in ('fit', 'train') for r in ('role', 'split') if r in row)):
            raise ValueError('Expected training observations with id, view and uv')
        name, j = row['id'], row['view']
        if not isinstance(name, str) or not name or not isinstance(j, (int, np.integer)) or j < 0:
            raise ValueError('Use nonempty feature names and nonnegative frame indices')
        idx = names.setdefault(name, len(names))
        xy = np.asarray(row['uv'], float)
        if xy.shape != (2,) or not ((xy >= 0) & (xy < wh)).all():
            raise ValueError('Training pixel is outside image')
        if (idx, j) in rows:
            raise ValueError('Duplicate feature in a frame')
        rows[idx, int(j)] = xy
    need = 1 + max((j for _, j in rows), default=-1)
    n = need if frame_count is None else frame_count
    if not isinstance(n, int) or n < need:
        raise ValueError('frame_count must include every view')
    out, K, px = _setup(n, wh, focal_px, k1, 32, max_points, seed)
    out['point_ids'] = []
    if n < 3:
        return _reject(out, 'need_three_frames')
    if len(names) < 7:
        return _reject(out, 'too_few_points')
    uv = np.full((len(names), n, 2), np.nan)
    for key, xy in rows.items():
        uv[key] = xy
    visible = np.isfinite(uv[:, :, 0])
    ids = np.where(visible, np.arange(len(names))[:, None], -1)
    features = [(uv[:, j], None) for j in range(n)]
    out['report'].update(feature_count=visible.sum(axis=0).tolist(),
                         association='manual', lateral_sign=lateral_sign,
                         fixed_intrinsics=bool(fixed_intrinsics),
                         matched_tracks=int((visible.sum(axis=1) >= 2).sum()))
    cv.setRNGSeed(seed)
    seeds = []
    for i, j in _pair_indices(n):
        common = np.flatnonzero(visible[:, i] & visible[:, j])
        info, _, _, pose = _pair(i, j, features, K, k1, wh, px, common)
        if pose is not None and lateral_sign is not None:
            shift = -pose[4] @ pose[3]
            if shift[0] * lateral_sign < .25:
                info['reason'] = 'motion_prior_conflict'
                pose = None
        if lateral_sign is not None and pose is None:
            pose = _lateral_seed(i, j, uv, common, K, k1, px, lateral_sign)
            info['lateral_candidate'] = pose is not None
        out['report']['pairs'].append(info)
        if pose is not None:
            seeds.append(pose)
    if _zoom_sequence(out['report']['pairs']):
        return _reject(out, 'zoom_or_dominant_plane')
    if not seeds:
        return _reject(out, 'no_reliable_baseline')
    return _fit_tracks(ids, uv, seeds, out, K, px, seed, max_points, list(names))


def _observed(solution):
    uv = np.full((len(solution['points']), len(solution['R']), 2), np.nan)
    rows = solution['observations']
    frame, point = rows[:, :2].astype(int).T
    uv[point, frame] = rows[:, 2:]
    return uv


def _augment(initial, ids, uv, out, px, seed, max_points):
    """Attach independent automatic matches to poses from training tracks."""
    report = out['report']
    report.update(matched_tracks=len(ids),
                  initialization='training_' + initial['report']['initialization'],
                  attempted_registration=initial['report']['attempted_registration'])
    out['seed_pair'] = list(initial['seed_pair'])
    registered = report['attempted_registration']
    wh = np.array(report['input_size'])
    K, k = _camera(initial['focal_px'], wh * .5), initial['k1']
    R, t = initial['R'].copy(), initial['t'].copy()
    manual = _observed(initial)
    space = max_points - len(manual)
    if space < 12 or len(ids) < 12:
        return _reject(out, 'too_few_automatic_tracks')
    # Avoid counting an already marked static corner twice. The test uses
    # training coordinates only. Check features must be masked by the caller.
    visible = ids >= 0
    for j in registered:
        named = manual[:, j]
        named = named[np.isfinite(named[:, 0])]
        rows = np.flatnonzero(visible[:, j])
        if not len(named) or not len(rows):
            continue
        from scipy.spatial import cKDTree
        distance, _ = cKDTree(named).query(uv[rows, j])
        visible[rows[distance < 3. * px], j] = False
    uv[~visible] = np.nan
    rays = np.full((*uv.shape[:2], 3), np.nan)
    if not visible.any():
        return _reject(out, 'too_few_automatic_tracks')
    rays[visible] = _rays(uv[visible], K, k)
    possible = visible[:, registered].sum(axis=1) >= 3
    xyz = _new_points(rays, uv, R, t, K, k, px, registered, possible)
    keep = _errors(xyz, uv, R, t, K, k, registered) < 3. * px
    valid = keep.sum(axis=1) >= 3
    report['triangulated'] = int(valid.sum())
    if valid.sum() < 12:
        return _reject(out, 'too_few_automatic_tracks')
    chosen = np.flatnonzero(valid)[_sample(uv[valid], keep[valid], wh, seed, space)]
    report['additional_tracks'] = len(chosen)
    xyz = np.concatenate([initial['points'], xyz[chosen]])
    uv = np.concatenate([manual, uv[chosen]])
    keep = np.concatenate([np.isfinite(manual[:, :, 0]), keep[chosen]])
    names = np.asarray(initial['point_ids'] + [None] * len(chosen), dtype=object)
    return _finish(out, xyz, uv, keep, R, t, K, k, px, names)


def refit_solution(solution, keep=None, weight=None):
    """Rerun BA on a previous successful solution without changing it.

    keep is a Boolean vector, weight a vector of positive finite per-track
    precisions. Supply one entry per original point. The residuals of each
    retained point are scaled by sqrt(weight). Reprojection checks remain
    unweighted, as in solve_video. External checks must stay independent of
    selection and weighting. This hook does not change the metric gauge.
    """
    if not solution.get('ok'):
        raise ValueError('Refitting requires a successful reconstruction')
    previous = solution['report']
    wh = np.asarray(previous['input_size'], float)
    out, _, px = _setup(len(solution['R']), wh, previous['focal_prior_px'],
                        previous['k1_prior'], 32, 600, 7)
    out['seed_pair'] = list(solution['seed_pair'])
    out['report'].update(association=previous['association'],
                         fixed_intrinsics=previous['fixed_intrinsics'],
                         initialization='refit',
                         attempted_registration=list(previous['attempted_registration']))
    n = len(solution['points'])
    chosen = np.ones(n, bool) if keep is None else np.asarray(keep)
    if chosen.shape != (n,) or chosen.dtype.kind != 'b':
        raise ValueError('Expected one Boolean per point')
    if weight is None:
        weight = solution.get('weight', np.ones(n))
    weight = np.asarray(weight, float)
    if weight.shape != (n,) or not np.isfinite(weight).all() or np.any(weight <= 0.):
        raise ValueError('Expected a finite positive precision per point')
    out['report']['selected_indices'] = np.flatnonzero(chosen).tolist()
    names = solution.get('point_ids')
    if names is not None:
        names = np.asarray(names, dtype=object)[chosen]
    uv = _observed(solution)[chosen]
    K = _camera(solution['focal_px'], wh * .5)
    return _finish(out, solution['points'][chosen], uv, np.isfinite(uv[:, :, 0]),
                   solution['R'].copy(), solution['t'].copy(), K, solution['k1'], px,
                   names, weight[chosen])
