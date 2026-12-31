# Recover and check geometry from local media

Use this path to recover a sparse set of camera poses, static 3D points or a transform into a project frame. Keep the existing model while evaluating candidates. No command edits a map, saves decoded media or contacts a remote service. The examples use fictional file names and coordinates.

## Prepare once

Run from the directory containing SKILL.md. Use an isolated Python 3.10+ environment with NumPy, SciPy and headless OpenCV. The Node renderer does not need Python. For the optional depth check use ONNX Runtime or its Windows DirectML build in the same environment. Keep one runtime provider distribution per environment.

```sh
python -m pip install -r tools/requirements-sfm.txt
python -B -m unittest discover -s test -p "test_sfm*.py"
python -B tools/solve_views.py --help
```

The synthetic tests work without ONNX or media. Pin the environment and source SHA-256 for a study. Store footage, dates, calibration and mark files in the authorized project. Use neutral track names. CLI JSON may contain those names, coordinates and diagnostics. Keep it local. Exit 0 means the primary solve ran, 1 means the candidate was rejected, and 2 signals a command or input problem. A successful exit does not approve use of a model. Include `--geometry` only when sparse arrays are needed.

## Freeze the comparison

1. Record camera, lens, stabilization, orientation, resolution and any resampling. Separate capture date, file date and archive date. Split changes to glass, canopies and signs into different sessions. Never recover poses from an artist-edited camera path.
2. Screen for glare, scene cuts, rolling shutter and perspective changes. Seek lateral motion, multiple depths and textured stationary surfaces. Exclude moving objects, subtitles, reflections, rotating screens and portable fittings. No generated imagery may supply features.
3. Split physical IDs across **all** views, including repeated corners and shared objects. Predeclare broad excluded regions for evaluation. Set aside checkpoints before solving. Never derive a lens prior, scene scale, selection mask, acceptance limit or registration transform from them. Renew the holdout after changing a method in response to its score.
4. Freeze thresholds and versions. Compare each method in the same pixel frame and unit system with the same support and visibility. Distinguish manually chosen tracks aided by optical flow from fully manual measurement. Record missing frames and failed fits even when another variant succeeds.

Use one canonical spelling per ID. JSON must have unique fields and use the documented roles. IDs are checked after Unicode normalization, whitespace handling and case folding. Two observations of the same point in one view, aliases occupying the same pixel, and repeated coordinates disguised by a new ID can invalidate a split. Keep a physical-point ledger even when IDs differ. An adjacent point on the same sign or line can share substantial uncertainty.

## One moving shot

```sh
python -B tools/solve_views.py video sweep.mp4 --config screen.json
python -B tools/solve_views.py video sweep.mp4 --config train.json --checks reserved.json --geometry
```

For screening, `screen.json` can contain `{"start":1.4,"end":4.6,"sample_fps":5,"max_side":1280,"roi":[0.04,0.1,0.95,0.72]}`. The end time is exclusive. Video timestamps use nominal FPS. Choose exact frame IDs on variable-rate or edited material and verify their decoded contents. Inspect `sampling.shots`, `frames`, output size and accepted `indices`. The automatic choice favours a shot with motion away from a single homography. A high homography fraction warns of a planar scene or zoom. A low fraction alone cannot establish parallax.

[Frame selection](../tools/sfm_frames.py) uses shot boundaries, sharpness, near duplicates and motion inconsistent with static surroundings. A motion mask can miss a stationary pedestrian or reject a foreground building. Inspect the result, then define explicit static regions. `roi` is a normalized rectangle [left, top, right, bottom] or polygon of [x,y] vertices. `exclude` is an array of regions. `per_frame` maps original frame numbers as strings to extra exclusions. Set `dynamic` to false only with a separately justified static mask. `erode_px` shrinks the eligible region after resizing.

For CLI solves the static mask is applied before resizing and flow analysis. The final valid mask is applied again before feature extraction and optional depth inference. Outside pixels are neutralized locally with a tapered edge. This supplies no synthetic scene detail. Exclusion limits automatic sampling and matching. Inspect **all** manually supplied tracks independently, even when a track lies outside the automatic region. Use original, zero-based frame numbers for `per_frame`, including on trimmed samples.

After screening, a minimal automatic training file is

```json
{
  "indices": [10, 18, 26, 34, 42],
  "size": [1280, 720],
  "max_side": 1280,
  "focal_px": 980,
  "k1": 0,
  "roi": [0.04, 0.06, 0.96, 0.65],
  "erode_px": 10,
  "seed": 7
}
```

Use either exact indices or a time range. Labelled inputs require exact indices and output `size` in [width,height] order. Keep zeros at the first pixel centre and frame. Mark after orientation, in full output pixels, x right and y down. The ROI does not crop images. A filtered frame from a labelled run causes rejection. Review the original sample and its quality flags before creating a new split.

Read `frame_index.local_to_source` to translate the solver's zero-based frame indices into original video frame numbers. Both are measured in frames. For example, with `[10,18,26,34,42]`, local frame 2 is source frame 26. Older reports use `sampling.indices` for this same mapping.

| Frame field | Numbering |
| --- | --- |
| `methods.*.training.pairs[].pair`, `attempted_registration`, keys of `pnp_support`, positions in `support` and `feature_count` | Local |
| `depth.calibrations[].view` | Local |
| `methods.*.registered`, `failed`, geometry camera views and the first column of geometry observations | Source |
| Training and check file views, evaluation views and `per_frame` keys | Source |

Only translate frame fields. The second column of a geometry observation indexes the point array of that solution. A refit may renumber its points. The training report's `selected_indices` lists the points selected **before** refitting. It does not establish which observations survived.

Freeze the decode convention as well as `size`. A half-turn can leave the dimensions unchanged. Copy `sampling.rotation_metadata_deg` and `sampling.decoder_auto_rotates` from screening to the top level of both JSON files. For example, use `{"rotation_metadata_deg":180,"decoder_auto_rotates":true}` only if those are the measured values. Each file may omit both for compatibility. Specifying just one or supplying a mismatched pair is rejected. When orientation metadata is missing, verify a recognizable asymmetric feature by eye before reusing coordinates. Training metadata is checked before fitting. Check-file metadata is read with the withheld observations after fitting.

For manual and assisted variants add an array named `training` containing rows such as `{"id":"frame.A","view":10,"uv":[376.5,192]}` repeated across frames. Use well-spread, repeated static intersections. Allow at least six usable points in every view, seven distinct tracks and five observed from three or more views for the hand fit. Prefer substantially more support, with both near and distant features. The [solver](../tools/sfm_video.py) computes mutual RootSIFT, robust two-view initialization, triangulation and subsequent pose estimation. It refines cameras, one shared focal length, radial k1 and tracks with robust losses and outlier rejection. A supplied training set also initializes a joint assisted fit. Use a measured focal length when available. The default prior is 0.88 times the longer image side. Use `fixed_intrinsics:true` with explicit focal length only as a separate calibrated or sensitivity run.

The independent check file contains two support rays per new physical point and one or more **other** observations. This abbreviated example shows one point.

```json
{
  "support": [
    {"id":"jamb.R","view":10,"uv":[746,531]},
    {"id":"jamb.R","view":42,"uv":[588,524]}
  ],
  "observed": [
    {"id":"jamb.R","view":26,"uv":[667,528]}
  ]
}
```

All support and check points must lie outside the predeclared feature area with at least eight pixels of margin. Use a wider margin around uncertain or reflective features. The evaluator reads the file only when all candidate poses are fixed. Support rays triangulate the check point without changing the poses. Angles under 1° and support residuals above 8 px are rejected. Predictions on intermediate frames use no check coordinates. This tests multi-view consistency with independently reserved points in the same frames. It does not establish accuracy at unseen cameras or geographic accuracy.

When an assisted candidate fails but the hand solution passes, `fallback` may identify `hand`. The primary remains rejected. Inspect the termination status, final focal and k1 bounds, parallax, residuals and support of each method. Reaching a lens bound on a weak-baseline shot is a reason to reshoot or use separate calibration. Locking an assumed focal length can test sensitivity but cannot validate the assumption.

### Why a second viewing angle matters

The [synthetic degeneracy tests](../test/test_sfm_degeneracy.py) show two ways a plausible fit can mislead. A camera travelling parallel to a wall with a fixed optical axis can fit a 950 px lens to observations from a 700 px lens with almost zero training error. Even after restoring the true baseline the reconstructed depths are about 36% too large. In a different test, dropping a single frame of observations for the far points shortens their useful baselines. The global parallax check rejects the shot although a well-observed near region could support a separate study.

For a new capture, keep zoom and crop fixed, sweep across a shallow arc, vary the angle slightly and keep near and far static corners in view from start to finish. Around a subject 10 m away a lateral baseline of roughly 0.5–1 m can give about 3–6° of parallax near the optical axis. This is a framing estimate. Measure the rays of the tracks that actually survive. Include a reference dimension in depth and independent controls across more than one plane.

## Anchored still pair

```sh
python -B tools/solve_views.py pair left.jpg right.jpg --config pair.json --checks pair-checks.json
```

This mode needs approximate camera poses and a nonzero baseline in one frame. It supports different focal lengths and image resolutions. For an unknown pose, obtain a training-only camera solution first. A measured lens alone is insufficient. Example stereo pair with parallel cameras and an arbitrary unit baseline follows.

```json
{
  "sizes": [[1200,800],[1200,800]],
  "cameras": [
    {"position":[0,0,0],"rotation_cw":[[1,0,0],[0,1,0],[0,0,1]],"fx_px":900,"principal_px":[600,400],"k1":0},
    {"position":[1,0,0],"rotation_cw":[[1,0,0],[0,1,0],[0,0,1]],"fx_px":900,"principal_px":[600,400],"k1":0}
  ],
  "anchors": [
    {"id":"rail","view":0,"xyz":[0,0,9],"uv":[600,400],"sigma_px":2},
    {"id":"rail","view":1,"xyz":[0,0,9],"uv":[500,400],"sigma_px":2}
  ],
  "exclude": [[0.28,0.69,0.73,0.91]],
  "max_side": 1600
}
```

Each view uses its own calibration size. `rotation_cw` maps world displacements from `position` into right, down and forward camera axes. Use proper rotations. Distortion is applied to normalized image coordinates by the factor 1+k1·r². Only isotropic resampling is supported. Do not change a crop without updating the principal point and all marks.

[The two-view wrapper](../tools/sfm_stills.py) masks at source scale, erodes borders, checks spatial spread, rotation, inverse projection, anchor residuals and baseline drift. It uses [joint adjustment](../tools/sfm_pair.py) with priors. The default minimum ray angle is 1.25°, the reprojection gate is 3 calibration pixels and the default cap is 96 points. Inspect retained counts, hull area and ray angles. Repeating windows can have convincing but false matches along an epipolar line. Do not trust the training residual alone.

Use a scalar `max_side` or a per-image pair such as `[1600,2400]`. Freeze the choice before scoring. `feature_guard` records rejection of descriptors close enough to touch a masked boundary, accounting for the keypoint scale. `matching.similarity` compares a 2D similarity fit on normalized views. A very tight fit triggers `zoom_or_plane_ambiguous` even when a biased lens prior gives a plausible 3D solution. Test off-plane structure or a calibrated baseline before trusting that reconstruction. A warning alone cannot distinguish a flat wall from digital zoom.

`pair-checks.json` contains `{"observed":[{"id":"step","view":0,"xyz":[0,2.8,9],"uv":[600,680]}]}` with **independently known** XYZ and pixel observations. The illustrated row lies within the predeclared exclusion. Where no independent XYZ exists, use held-out image features and a training-only structural model through `adjust_pair` and [the evaluation module](../tools/sfm_check.py). Never create ground truth by triangulating a check point from the same pair of pixels to be scored.

## Optional relative depth

Pass `--model local-model.onnx` to use a local [Depth Anything V2 Small](https://github.com/DepthAnything/Depth-Anything-V2) model. The default runtime uses the CPU. For a compatible local DirectML runtime, use `--provider dml`.

[Depth checks](../tools/sfm_depth.py) use relative inverse depth only where sparse triangulation already exists. The per-camera fit holds out spatial blocks and requires at least 24 distinct usable samples across six cells. A camera must beat a constant baseline and satisfy the coverage and residual tests. Fused tracks require two supported views, sufficient ray angle and agreement within 12% of the geometric depth. The tools never add unknown surfaces from a single depth prediction.

Compare the weighted fit to an unweighted fit on the same observations. Video also runs a full-set unweighted `refit` to check the effect of extra optimization. After both subset fits converge, `depth.postfit_support` reports the number of surviving tracks and observations in each fit and in their intersection. Bundle adjustment can reject a different observation in each fit even at equal counts. The video check maps each surviving pixel back to an original track using its exact frame and measured coordinates, then compares the registered frames and the sets of (frame, original track) pairs. Anonymous points need no new labels. Neither fit can use the independent check file for this decision.

Inspect `depth.accepted` separately from the main solve. On rejection retain the sparse result. Report the reason, number of calibrated views and surviving tracks when available.

| Reason | Interpretation |
| --- | --- |
| `depth_model_unavailable` | The requested local model or provider could not be loaded. |
| `no_sfm_solution`, `no_consistent_depth_pairs` | Video lacks a usable primary fit or sufficiently supported depth pairs. |
| `depth_inference_failed`, `depth_refit_failed` | Video could not complete the depth check or a subset refit. |
| `depth_or_refit_failure` | An optional inference or refit raised an exception in still-pair mode. Other rejection codes identify specific calibration and support failures. |
| `changed_track_support` | The final point sets differ, or the video fits cover different observations or registered views. |
| `unverifiable_track_support` | A video measurement is duplicated, changed or cannot be mapped unambiguously to one original track. |

For the last two video rejections the unmatched subset fits are omitted from `methods` and from holdout scoring. The primary solution and full-set refit remain available. Even if the support check passes, compare **held-out** errors and coverage before attributing an improvement to depth. Depth calibration and training residuals alone cannot establish an improvement.

## Map registration and acceptance

```sh
python -B tools/solve_views.py align --config registration.json --checks control-checks.json
```

Use at least three well-distributed, non-collinear pairs in `controls`. Each row has `id`, `local` and `target`, with two [X,Y,Z] arrays. Optional `unit` names the target unit, and `max_fit_rms` bounds the control fit. Project geographic coordinates into one local Cartesian system first. The [registration helper](../tools/sfm_check.py) estimates one positive scale, a proper rotation and a translation. Apply to row vectors as `scale * local @ rotation.T + translation`. Independent pairs under `observed` in a separate file report median, P95, maximum and XYZ bias in target units.

`planar_controls` flags control geometry that does not constrain the side of a plane well. A proper 3D rotation can fit reflected points on a single plane exactly while moving points on the other side. Use at least one independent control away from the plane and verify handedness, the facade normal and which side faces the pavement.

After registration, [check the fitted cameras against the model](../references/view-clearance.md). Rectify each image and transfer its principal point and focal length to the same crop. Keep the floor reference separate from the fitted eye. Test the original views independently before proposing a path. A collision may reveal a wrong stair or wall even when reprojection errors are small. Keep this consistency check separate from held-out errors.

Report accepted and failed frames, unique physical points, per-method coverage, and median and P95 Euclidean pixel distance on the **same observations**. Report a rejected method with zero valid predictions and undefined error. With different coverage, show whole-set and intersection counts. Use consistent views, calibration, scale anchors and visibility. Record any change in geometry against external distances or a named model. Low image error may coexist with poor height, yaw or depth. Inferred eye height, an assumed width and an existing model provide scale conventions only. Reject a change if the improvement comes from lost coverage, the gain is mixed, or a required independent scale is absent. Preserve old geometry until the owner accepts the evidence.
