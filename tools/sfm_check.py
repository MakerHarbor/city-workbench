"""Evaluation and registration for calibrated multi-view results.

The solver gets training observations only. After its final pose graph is
frozen, two *support* observations triangulate each untouched check feature.
An interior frame is scored without refining any camera or point with it.
Incomplete methods must report coverage and paired comparisons separately.
"""
from __future__ import annotations
from collections import defaultdict
import numpy as np
from sfm_pair import project, triangulate


def _index(rows):
    d = {}
    for row in rows:
        key = row["view"], row["id"]
        if key in d:
            raise ValueError("Duplicate view/point id")
        xy = np.asarray(row["uv"], float)
        if xy.shape != (2,) or not np.isfinite(xy).all():
            raise ValueError("Invalid observation")
        d[key] = xy
    return d


def score(observed, predictions):
    ref, pred = _index(observed), _index(predictions)
    if not ref or not set(pred) <= set(ref):
        raise ValueError("Unknown evaluation observations")
    errors = [dict(view=k[0], id=k[1], error_px=float(np.linalg.norm(v-ref[k])))
              for k,v in pred.items()]
    e = np.asarray([x["error_px"] for x in errors])
    return dict(valid=len(e), total=len(ref), coverage=len(e)/len(ref),
                valid_groups=len({k[1] for k in pred}), groups=len({k[1] for k in ref}),
                median_px=float(np.median(e)) if len(e) else None,
                p95_px=float(np.percentile(e, 95)) if len(e) else None,
                rmse_px=float(np.sqrt(np.mean(e*e))) if len(e) else None,
                missing=[list(k) for k in ref if k not in pred], errors=errors)


def paired_scores(observed, methods):
    """Report whole coverage AND errors on a strictly identical visible subset."""
    observed = list(observed)
    methods = {k:list(v) for k,v in methods.items()}
    ref = _index(observed)
    if not ref or not methods:
        raise ValueError("Missing evaluation set or predictions")
    common = set(ref)
    for rows in methods.values():
        common.intersection_update(_index(rows))
    summary = {name:score(observed, rows) for name,rows in methods.items()}
    def subset(rows):
        return [r for r in rows if (r["view"],r["id"]) in common]
    paired = {name:score(subset(observed), subset(rows)) for name,rows in methods.items()} if common else {}
    return dict(methods=summary, shared_count=len(common),
                shared_coverage=len(common)/len(ref), paired=paired)


def video_cameras(solution, frame_ids):
    """Preserve the original frame numbers. Missing poses remain missing."""
    frame_ids = list(frame_ids)
    if len(set(frame_ids)) != len(frame_ids):
        raise ValueError("Repeated frame number")
    result = {}
    if not solution["ok"]:
        return result
    indices = list(solution["registered"])
    if (len(solution["R"]) != len(frame_ids) or len(solution["t"]) != len(frame_ids)
            or any(not isinstance(i,(int,np.integer)) or isinstance(i,(bool,np.bool_))
                   or not 0 <= i < len(frame_ids) for i in indices)
            or len(set(indices)) != len(indices)):
        raise ValueError("Registered frames do not match the frame list")
    for i in indices:
        R = np.asarray(solution["R"][i], float)
        t = np.asarray(solution["t"][i], float)
        result[frame_ids[i]] = dict(rotation_cw=R,position=-R.T@t,
                                    principal_px=solution["principal_px"],
                                    fx_px=solution["focal_px"], k1=solution["k1"])
    return result


def support_points(cameras, support, *, forbidden_ids=(), min_ray=1., max_error=8.):
    """One triangulation per isolated feature. Retain reasons for every omission."""
    pairs = defaultdict(list)
    blocked = set(forbidden_ids)
    for (v,k),uv in _index(support).items():
        if k in blocked:
            raise ValueError("A training track was reused as a check point")
        pairs[k].append((v,uv))
    points, missed = {}, {}
    for key, rows in pairs.items():
        if len(rows) != 2:
            raise ValueError("Each check requires exactly two support views")
        if any(v not in cameras for v,_ in rows):
            missed[key] = "unregistered_support"
            continue
        xyz, good = triangulate(np.array([[p] for _,p in rows]),
                                [cameras[v] for v,_ in rows], min_ray, max_error)
        if good[0]:
            points[key] = xyz[0]
        else:
            missed[key] = "angle_depth_or_support_error"
    return points, missed


def predict_video(cameras,support,requests,*,forbidden_ids=(),min_ray=1.,max_error=8.):
    """requests contains only id/view fields, never validation pixel positions."""
    support = list(support)
    pts, missed = support_points(cameras,support,forbidden_ids=forbidden_ids,
                                min_ray=min_ray,max_error=max_error)
    used = set(_index(support))
    valid_ids = {k for _,k in used}
    result = []
    seen = set()
    for req in requests:
        v,k = req["view"],req["id"]
        if (v,k) in seen:
            raise ValueError("Duplicate prediction request")
        seen.add((v,k))
        if "uv" in req or (v,k) in used or k not in valid_ids:
            raise ValueError("Evaluation coordinates or support observations reached prediction")
        if v not in cameras or k not in pts:
            continue
        uv,z = project([pts[k]],cameras[v])
        if z[0] > 0 and np.isfinite(uv).all():
            result.append(dict(view=v,id=k,uv=uv[0].tolist()))
    return result, missed, pts


def similarity(src, dst, *, max_rms=None):
    """Proper Sim(3) for paired, external reference points. No mirroring.

    A scale-free reconstruction aligned to a model remains in model units.
    Reserve *other* points when assessing the registration.
    """
    if max_rms is not None and (not np.isfinite(max_rms) or max_rms < 0):
        raise ValueError("Expected a nonnegative finite alignment tolerance")
    a,b = np.asarray(src,float),np.asarray(dst,float)
    if (a.ndim != 2 or a.shape != b.shape or len(a)<3 or a.shape[1] != 3 or
            not np.isfinite([a,b]).all()):
        raise ValueError("Need three or more finite 3D correspondences")
    ma,mb = a.mean(0),b.mean(0)
    x,y = a-ma,b-mb
    u,d,v = np.linalg.svd(y.T@x)
    if d[0] <= 0 or d[1] <= d[0]*1e-5:
        raise ValueError("Control geometry is collinear or degenerate")
    direction = np.array([1.,1.,np.sign(np.linalg.det(u@v))])
    R = (u*direction) @ v
    scale = float((d@direction)/(x*x).sum())
    t = mb-scale*R@ma
    rms = float(np.sqrt(np.mean(np.sum((scale*a@R.T+t-b)**2,axis=1))))
    if scale <= 0 or (max_rms is not None and rms>max_rms):
        raise ValueError("Alignment disagrees with the reference frame")
    return dict(scale=scale,rotation=R.tolist(),translation=t.tolist(),fit_rms=rms,
                count=len(a), conditioning=float(d[1]/d[0]))


def aligned(points, transform):
    return (np.asarray(points,float) @ np.array(transform["rotation"]).T *
            transform["scale"] + transform["translation"])
