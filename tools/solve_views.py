"""Local camera recovery, independent checks and map alignment. Outputs JSON on stdout."""
from __future__ import annotations
import argparse
import json
import math
from pathlib import Path
import sys
import unicodedata

SAMPLE = ("start","end","sample_fps","indices","max_side","roi","exclude",
          "per_frame","max_frames","shot","dynamic","min_sharpness","min_motion")
LENS = ("focal_px","k1","seed","max_points","fixed_intrinsics")
ORIENTATION = ("rotation_metadata_deg","decoder_auto_rotates")
SETUP = ("Use Python 3.10+ with NumPy, SciPy and OpenCV. From the skill directory run "
         "python -m pip install -r tools/requirements-sfm.txt")
_ready = False


def _require_sfm():
    """Load the existing Python API once. CLI help needs only the standard library."""
    global _ready, np, cv, aligned, similarity, video_cameras, predict_video, score, paired_scores
    global prepare_video, isolate_pixels, _mask, solve_video, solve_tracks, refit_solution
    if _ready:
        return
    if sys.version_info < (3,10):
        raise ImportError(SETUP)
    try:
        # Check NumPy first so the OpenCV bootstrap cannot print its own pip hint.
        import numpy as np
        import cv2 as cv
        from sfm_check import (aligned, similarity, video_cameras, predict_video, score,
                               paired_scores)
        from sfm_frames import prepare_video, isolate_pixels, _mask
        from sfm_video import solve_video, solve_tracks, refit_solution
    except (ImportError,OSError):
        raise ImportError(SETUP) from None
    _ready = True


class InputError(ValueError):
    """A constant, public explanation of a local interface error."""


def _fields(obj, allowed):
    if not isinstance(obj,dict) or obj.keys()-set(allowed):
        raise InputError("Unexpected JSON keys or missing object")


def _orientation(manifest):
    """Optional OpenCV metadata pair copied from a previous sampling report."""
    if not any(k in manifest for k in ORIENTATION):
        return None
    angle,auto = (manifest.get(k) for k in ORIENTATION)
    if type(angle) not in (float,int) or not math.isfinite(angle) or type(auto) is not bool:
        raise InputError("Supply rotation_metadata_deg (finite number) and decoder_auto_rotates (boolean) together, or omit both")
    return angle,auto


def _match_orientation(expected,decoded):
    # A half-turn preserves the dimensions. Check both raw decoder properties
    # without applying a second rotation or changing the meaning of old marks.
    if expected is not None and (not decoded or
            decoded.get("rotation_metadata_deg") != expected[0] or
            decoded.get("decoder_auto_rotates") is not expected[1]):
        raise InputError("Frozen video orientation differs from decoding. Verify the clip and labels before solving")


def _read(path):
    def unique(items):
        obj = dict(items)
        if len(obj) != len(items):
            raise InputError("Duplicate JSON field")
        return obj
    data = json.loads(Path(path).read_text(encoding="utf-8-sig"),object_pairs_hook=unique)
    if not isinstance(data,dict):
        raise InputError("Use a JSON object")
    return data


def _identity(raw):
    if not isinstance(raw, str) or not raw or raw.strip()!=raw:
        raise InputError("Expected a nonempty point ID without surrounding whitespace")
    key = " ".join(unicodedata.normalize("NFKC",raw).casefold().split())
    if any(unicodedata.category(c).startswith("C") for c in key):
        raise InputError("Invalid point ID")
    return key


def _tracks(rows):
    """Catch repeated observations and aliases before they can inflate coverage."""
    names, seen = {}, {}
    for row in rows:
        raw, view = row["id"], row["view"]
        name = _identity(raw)
        if names.setdefault(name,raw)!=raw or type(view) is not int:
            raise InputError("Ambiguous track name or frame number")
        uv = np.asarray(row["uv"],float)
        if uv.shape!=(2,) or not np.isfinite(uv).all():
            raise InputError("Invalid image coordinate")
        other = seen.setdefault(view,{})
        if name in other or any(math.dist(uv,q)<1. for q in other.values()):
            raise InputError("Reused observation or track in the same view")
        other[name] = uv
    return set(names)


def _indexed(rows):
    result = {}
    for row in rows:
        _fields(row,("id","local","target"))
        key = _identity(row["id"])
        if key in result:
            raise InputError("Expected unique named 3D pairs")
        result[key] = row
    return result


def register_points(config, checks=None):
    """The alignment is final before the registration checks are loaded."""
    _require_sfm()
    _fields(config, ("controls","max_fit_rms","unit"))
    pairs = _indexed(config["controls"])
    def coords(p,name):
        x = np.asarray([v[name] for v in p.values()],float)
        if x.shape != (len(p),3) or not np.isfinite(x).all():
            raise InputError("Expected XYZ positions")
        from scipy.spatial import cKDTree
        if cKDTree(x).query_pairs(1e-9):
            raise InputError("A registration coordinate was reused")
        return x
    a,b = coords(pairs,"local"),coords(pairs,"target")
    transform = similarity(a,b,max_rms=config.get("max_fit_rms"))
    def planar(x):
        singular = np.linalg.svd(x-x.mean(axis=0),compute_uv=False)
        return bool(singular[-1]<=singular[0]*1e-4)
    warnings = ["planar_controls"] if planar(a) or planar(b) else []
    result = dict(ok=True,transform=transform,unit=config.get("unit","model"),
                  warnings=warnings,applied=False)
    if checks:
        check = _read(checks)
        _fields(check,("observed",))
        hidden = _indexed(check["observed"])
        if not hidden or hidden.keys() & pairs.keys():
            raise InputError("Use separate registration controls and checks")
        src,dst = coords(hidden,"local"),coords(hidden,"target")
        for x,y in ((a,src),(b,dst)):
            if (np.linalg.norm(x[:,None]-y[None,:],axis=-1) < 1e-9).any():
                raise InputError("A registration coordinate was reused")
        delta = aligned(src,transform)-dst
        errors = np.linalg.norm(delta,axis=1)
        result["check"] = dict(count=len(errors),median=float(np.median(errors)),
             p95=float(np.percentile(errors,95)),xyz_bias=delta.mean(0).tolist(),
             max=float(errors.max()))
    return result


def _describe(s,ids,geometry):
    info = dict(ok=s["ok"],reason=s["reason"],
                registered=[ids[j] for j in s["registered"]],
                failed=[ids[j] for j in s["failed"]],
                training=s["report"])
    if s["ok"]:
        info.update(focal_px=s["focal_px"], k1=s["k1"], principal_px=s["principal_px"])
        if geometry:
            cams = video_cameras(s,ids)
            info["geometry"] = dict(cameras=[dict(view=j,**v) for j,v in cams.items()],
                points=s["points"], labels=s.get("point_ids"),
                observations=[[ids[int(j)],int(i),u,v] for j,i,u,v in s["observations"]])
    return info


def _evaluate(solutions,ids,path,training,images,sampling,*,decoded=None):
    data = _read(path)
    _fields(data,("observed","support",*ORIENTATION))
    _match_orientation(_orientation(data),decoded)
    observed, support = data["observed"],data["support"]
    for row in support+observed:
        _fields(row,("id","view","uv"))
    if _tracks(training) & _tracks(support+observed):
        raise InputError("Checks must use new physical points")
    if not observed or {r["id"] for r in observed} != {r["id"] for r in support}:
        raise InputError("Every held-out ID needs exactly two separate support rows")
    # The exclusion must already exist in the submitted ROI before either
    # tracking or depth inference. Never derive a fit mask from check pixels.
    masks = {j:_mask(im,j,sampling.get("roi"),sampling.get("exclude",()),
                     sampling.get("per_frame")) for j,im in zip(ids,images,strict=True)}
    for row in support+observed:
        j = row["view"]
        if not isinstance(row["id"],str) or not row["id"].strip():
            raise InputError("Checks require nonempty string IDs")
        if not isinstance(j,int) or isinstance(j,bool) or j not in ids:
            raise InputError("Check view outside the selected shot")
        x,y = row["uv"]
        H,W = masks[j].shape
        if not 0 <= x < W or not 0 <= y < H:
            raise InputError("Check outside the source image")
        if any(t["view"]==j and math.dist(t["uv"],(x,y)) < 1 for t in training):
            raise InputError("A training pixel was reused")
        if masks[j][max(0,int(y)-8):int(y)+9,max(0,int(x)-8):int(x)+9].any():
            raise InputError("Checks must be outside a predeclared feature region")
    req = [dict(view=r["view"],id=r["id"]) for r in observed]
    predicted,missing,coverage = {},{},{}
    for k,s in solutions.items():
        rows,reasons,_ = predict_video(video_cameras(s,ids),support,req,
                                       forbidden_ids={r["id"] for r in training})
        coverage[k] = score(observed,rows)
        missing[k] = reasons
        if s["ok"]:
            predicted[k] = rows
    return dict(coverage=coverage,missing_support=missing,
                shared=paired_scores(observed,predicted) if predicted else None)


def _postfit_support(source,keep,control,weighted):
    """Compare surviving input observations, independent of compacted BA indices.

    Refits can discard rows and whole points but never edit measured pixels.
    Match (frame,u,v) exactly, including for unnamed automatic tracks. An
    ambiguous source pixel or a split/merged track invalidates the comparison.
    """
    original = {}
    observed = set()
    for view,track,u,v in source["observations"]:
        key = (view,u,v)
        if key in original or (view,track) in observed:
            raise ValueError("Duplicate source observation")
        original[key] = track
        observed.add((view,track))
    eligible = set(np.flatnonzero(keep))

    def identify(fit):
        tracks,rows = {},set()
        for view,index,u,v in fit["observations"]:
            track = original.get((view,u,v))
            if (track not in eligible or (view,track) in rows or
                    tracks.setdefault(index,track)!=track):
                raise ValueError("Unresolved refit observation")
            rows.add((view,track))
        if (set(tracks)!=set(range(len(fit["points"]))) or
                len(set(tracks.values()))!=len(tracks)):
            raise ValueError("Unresolved refit track")
        return set(tracks.values()),rows

    tracks_a,rows_a = identify(control)
    tracks_b,rows_b = identify(weighted)
    same_views = set(control["registered"])==set(weighted["registered"])
    return dict(control_tracks=len(tracks_a),weighted_tracks=len(tracks_b),
                shared_tracks=len(tracks_a&tracks_b),same_views=same_views,
                control_observations=len(rows_a),weighted_observations=len(rows_b),
                shared_observations=len(rows_a&rows_b),
                same=bool(same_views and rows_a and rows_a==rows_b))


def _with_depth(model,images,sols,base):
    from sfm_depth import check_reconstruction
    src = sols[base]
    if not src["ok"]:
        return {"accepted":False,"reason":"no_sfm_solution"}
    # No-method control isolates changes from the extra BA and pruning.
    try:
        sols["refit"] = refit_solution(src)
        keep,weight,info = check_reconstruction(model,images,src)
    except Exception:
        # A local inference failure never discards a usable sparse solution.
        return {"accepted":False,"reason":"depth_inference_failed"}
    if info["accepted"]:
        try:
            control = refit_solution(src,keep=keep)
            fitted = refit_solution(src,keep=keep,weight=np.where(keep,weight,1.))
        except Exception:
            return {"accepted":False,"reason":"depth_refit_failed"}
        info.update(control_ok=control["ok"],refit_ok=fitted["ok"])
        if not (control["ok"] and fitted["ok"]):
            info.update(accepted=False,reason="depth_refit_failed")
        else:
            # An identical starting mask does not imply identical inliers.
            # Keep unmatched candidates out of geometry and paired holdouts.
            try:
                final = _postfit_support(src,keep,control,fitted)
            except (KeyError,TypeError,ValueError):
                info.update(accepted=False,reason="unverifiable_track_support")
                return info
            info["postfit_support"] = final
            if not final["same"]:
                info.update(accepted=False,reason="changed_track_support")
                return info
        sols.update(depth_control=control,depth=fitted)
    return info

def solve_clip(path, config, *, model=None, checks=None, geometry=False):
    """Calibrate a single shot. Input/output view IDs are original frame numbers."""
    _require_sfm()
    _fields(config, (*SAMPLE,*LENS,*ORIENTATION,"training","size","erode_px","max_features"))
    orientation = _orientation(config)
    sampling = {k:config[k] for k in SAMPLE if k in config}
    args = {k:config[k] for k in LENS if k in config}
    if any(type(config[k]) is not bool for k in ("fixed_intrinsics","dynamic") if k in config):
        raise InputError("Boolean flags must be true or false")
    if args.get("fixed_intrinsics") and not args.get("focal_px"):
        raise InputError("Supply a focal length to lock the intrinsics")
    for key in ("shot","max_side","max_features","max_points","max_frames","erode_px","seed"):
        if key in config and config[key] is not None and type(config[key]) is not int:
            raise InputError("Expected integer index or limit")
    if "indices" in sampling:
        if any(type(i) is not int for i in sampling["indices"]):
            raise InputError("Frame numbers must be integers")
        frame_keys = set(map(str,sampling["indices"]))
        if any(str(k) not in frame_keys for k in (sampling.get("per_frame") or {})):
            raise InputError("Use original frame numbers for exclusions")
    images,masks,q = prepare_video(path,isolate=True,**sampling)
    _match_orientation(orientation,q)
    ids = q["indices"]
    train = config.get("training",[])
    if not isinstance(train,list):
        raise InputError("Expected a list of training rows")
    if (checks or train) and ("indices" not in sampling or "size" not in config):
        raise InputError("Freeze exact frame indices and output size for labelled data")
    if "size" in config and config["size"] != q["output_size"]:
        raise InputError("Unexpected resolution or orientation")
    radius = config.get("erode_px",0)
    if type(radius) is not int or not 0 <= radius <= 128:
        raise InputError("Invalid mask erosion")
    if radius:
        kernel = np.ones((2*radius+1,)*2,np.uint8)
        masks = [cv.erode(m,kernel) for m in masks]
    q["allowed_fraction"] = [cv.countNonZero(m)/m.size for m in masks]
    # Preserve the nested solver's local frame indices for existing callers.
    index = dict(base=0,unit="frame",local_to_source=list(ids),
                 training="local",depth_calibrations="local",reported_views="source")
    out = dict(ok=False,sampling=q,frame_index=index,scale="relative",applied=False)
    if (train or checks) and list(sampling["indices"]) != ids:
        return dict(out,reason="labelled_frame_rejected")
    if len(ids)<3:
        return dict(out,reason="need_three_frames")
    if train:
        for row in train:
            _fields(row,("id","view","uv","split","role"))
            if (type(row["view"]) is not int or row["view"] not in ids or
                    any(row.get(k,"train") not in ("train","fit") for k in ("split","role"))):
                raise InputError("Expected labelled training observations in the frozen shot")
        _tracks(train)
    # SIFT's maximum feature count and full-image depth priors are affected
    # by unmasked surroundings even if keypoint centres are constrained.
    images = [isolate_pixels(im,m) for im,m in zip(images,masks,strict=True)]
    local = [dict(r,view=ids.index(r["view"])) for r in train]
    kwargs = dict(args,max_features=config.get("max_features",2500))
    sols = {}
    if local:
        sols["hand"] = solve_tracks(local,q["output_size"],frame_count=len(ids),**args)
    sols["automatic"] = solve_video(images,masks,**kwargs)
    if local:
        sols["assisted"] = solve_video(images,masks,training_tracks=local,**kwargs)
    primary = "assisted" if local else "automatic"
    if local and not sols[primary]["ok"] and sols["hand"]["ok"]:
        # A usable reference is available. Never relabel it as an accepted hybrid.
        out["fallback"] = "hand"
    if model is not None:
        out["depth"] = _with_depth(model,images,sols,primary)
    out.update(ok=sols[primary]["ok"],reason=sols[primary]["reason"],primary=primary,
               methods={k:_describe(s,ids,geometry) for k,s in sols.items()})
    if checks:
        out["evaluation"] = _evaluate(sols,ids,checks,train,images,sampling,decoded=q)
    return out


def serialise(value):
    """Strict JSON, even with rejected cameras. Do not emit NaN pose arrays."""
    return json.dumps(value,ensure_ascii=True,allow_nan=False,
                      default=lambda x:x.tolist(),separators=(",",":"))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,epilog=SETUP)
    modes = parser.add_subparsers(dest="mode",required=True)
    for name,n in (("video",1),("pair",2),("align",0)):
        p = modes.add_parser(name)
        p.add_argument("--config",type=Path,required=name!="video")
        p.add_argument("--checks",type=Path,help="Independent JSON loaded only after fitting")
        if n:
            p.add_argument("inputs",type=Path,nargs=n)
            p.add_argument("--model",type=Path,help="Local relative-depth ONNX model")
            p.add_argument("--provider",choices=("cpu","dml"),default="cpu")
            p.add_argument("--geometry",action="store_true",help="Include recovered coordinates")
    args = parser.parse_args(argv)
    try:
        _require_sfm()
    except ImportError:
        print(serialise(dict(ok=False,error="ImportError",reason=SETUP)))
        return 2
    cv.setNumThreads(2)
    try:
        config = _read(args.config) if args.config else {}
        if args.mode=="align":
            result = register_points(config,args.checks)
        else:
            model = None
            if args.model:
                try:
                    from sfm_depth import DepthAnything
                    model = DepthAnything(args.model,provider=args.provider)
                except Exception:
                    # Runtime providers have their own exception classes and
                    # can include paths in messages. Depth is optional.
                    model = None
            opts = dict(model=model,checks=args.checks,geometry=args.geometry)
            if args.mode=="video":
                result = solve_clip(args.inputs[0],config,**opts)
            else:
                from sfm_stills import solve_stills
                result = solve_stills(args.inputs,config,**opts)
            if args.model and model is None:
                result["depth"] = dict(accepted=False,reason="depth_model_unavailable")
        line = serialise(result)
    except (OSError,RuntimeError,ValueError,KeyError,IndexError,TypeError,cv.error,
            ImportError,AttributeError,ArithmeticError,np.linalg.LinAlgError) as exc:
        # No paths, raw JSON or image bytes in machine-readable errors.
        reason = str(exc) if isinstance(exc,InputError) else "Check local inputs, calibration, model and optional dependencies"
        print(serialise(dict(ok=False,error=type(exc).__name__,reason=reason)))
        return 2
    print(line)
    return 0 if result["ok"] else 1


if __name__=="__main__":
    sys.exit(main())
else:
    # Preserve module-level solver hooks for callers that import solve_views.
    try:
        _require_sfm()
    except ImportError:
        pass  # main(["--help"]) still works without the solver packages.
