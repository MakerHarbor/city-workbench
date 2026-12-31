# Check sightlines and camera clearance

Use [checkViewClearance](../lib/view-clearance.mjs) to test estimated cameras against the geometry used for rendering and navigation. The module accepts plain arrays and synchronous queries supplied by the host. It needs no renderer, package installation, network or source media.

Start with individual views. Give every observation a stable ID. Retain the original frame number or approximate time as source metadata outside the sequence index. Keep assumptions about lens, crop, registration, support elevations and eye height alongside the result. The same observations may help position a structure and catch a collision. Such a check measures consistency. Reserve separate observations for accuracy claims as described in the [multiview guide](../docs/multiview.md).

## Try a short synthetic path

Run the following from the skill root with Node 20 or newer using `node --input-type=module -` and standard input. A plane supplies the floor. A narrow obstruction at the far right intersects one corner of the image. A curb separately blocks the second walking step. The callbacks stand in for the host's geometry tests.

```js
import assert from 'node:assert/strict'
import {checkViewClearance, clearanceScout} from './lib/view-clearance.mjs'
import {scoutFrames} from './lib/frame-scout.mjs'
import {reviewReport} from './lib/render-review.mjs'

const views = ['start', 'end'].map((id, i) => ({
  id, position: [i * .5, 1.6, 0], quaternion: [0, 0, 0, 1],
  focal: 100, viewport: [200, 100], floor: 0
}))
const scene = {
  support: () => ({object: 'paving', height: 0}),
  cast({origin, direction, near, far}) {
    const t = -2 / direction[2]
    if (t < near || t > far) return null
    const x = origin[0] + t * direction[0]
    const y = origin[1] + t * direction[1]
    return x > 1.9 && y < 1 ? {object: 'panel', distance: t, blocked: true} : null
  },
  resolve: ({to}) => [Math.min(to[0], .3), to[1], to[2]]
}
const result = checkViewClearance({
  views, scene, mode: 'walk', eyeHeight: 1.65,
  limits: {maxStep: .25, maxGap: .6, eye: [1.5, 1.8]}
})
assert.equal(result.metrics.rays.centre.blocked, 0)
assert.equal(result.metrics.rays.edge.blocked, 2)
assert.equal(result.metrics.firstMotionFailure.step, 2)

const {samples, options} = clearanceScout(result)
const scout = scoutFrames(samples, options)
assert.equal(scout.firstFailure.object, 'panel')
const {metrics, firstFailure, uncovered} = result
const report = reviewReport({
  subject: 'Camera clearance', expected: 'Open view and supported passage',
  protectedScope: ['Original poses'], metrics, firstFailure, uncovered
})
assert.equal(report.ok, false)

const clear = checkViewClearance({
  views, scene: {...scene, cast: () => null, resolve: ({to}) => to},
  mode: 'walk', eyeHeight: 1.65, limits: {maxStep: .25}
})
assert.equal(clear.ok, true)
```

Run `node --test test/view-clearance.test.mjs` for the portable checks. For a project regression, keep all camera data and tolerances fixed, change only the suspect mesh in a disposable scene, rebuild spatial indices and compare the same views and movement in both directions. Keep comparison data in memory.

## Supply cameras

Call `checkViewClearance({views, scene, up, mode, eyeHeight, limits})`. Use a common right-handed linear coordinate system for all positions and surfaces. Defaults below suit a metre-scale scene. Set the distance limits explicitly for a different unit. A fitted scale remains in model units until measured controls validate it.

| Field | Contract |
| --- | --- |
| `views` | Nonempty ordered array of observations with unique string `id` values. |
| `position` | Three finite numbers in world coordinates. |
| `quaternion` | Camera to world rotation in `[x,y,z,w]` order, unit length within 0.001. Local X points right, Y up and −Z forward. |
| `viewport` | Rectified width and height in pixels, each at least two. Use pixel coordinates from the same crop. |
| `focal`, `principal` | Focal length in pixels with square pixels. Principal point defaults to half width and half height. Origin at top left, second axis downward. |
| `floor` | Optional reference elevation measured along `up`. Required on every view for a fixed motion eye. |
| `cut` | Set true on the first view of a separate sequence to reset motion. |
| `up` | World vertical unit vector, default `[0,1,0]`. |

Use undistorted pinhole observations. Rectify and recalculate intrinsics first when a camera has lens distortion. A nonzero `k1` is rejected. For a world-to-camera rotation with right, down and forward camera axes, transpose it, then flip the signs of its second and third columns before converting to a quaternion. Apply any local-to-world registration once to both poses and geometry. Rotate directions without translation or scale. Verify a known optical ray after conversion.

## Inject real scene queries

- `scene.support({position, up, id})` returns `{object, height}` or `null` if support is missing. Use the host's live support policy, including walkable stairs. Elevation equals the supporting point dotted with `up`. Missing support fails. A view must be above its support. The optional `limits.eye` pair checks the fitted eye above **actual** support. `limits.floor` bounds absolute error against the supplied reference floor, default 0.01.
- `scene.cast({origin, direction, near, far, id, kind, pixel})` returns the nearest eligible intersection as `{object, distance, blocked}` or `null`. Supply a nonempty object name and an explicit boolean identifying a prohibited obstruction. Include intended surfaces so an obstacle behind them cannot become the first hit. Use the scene's real transforms, material groups, relevant visible layers and an explicit policy for transparent geometry. Glass can obstruct a physical path while transmitting light. A ray hit alone does not measure opacity.
- The direction has unit length. A ray uses the rectified image centre, eight neighbours at 10% of the image dimensions, or one of eight side and corner samples half a pixel inside the frame. With an offset principal point the centre ray follows the image centre. Default `near` and `far` are 0 and 25. `requireCentre: true` makes an empty centre ray fail. Inspect `metrics.rays` for tested rays, hits and structural obstructions per group. A miss gives no evidence about geometry beyond the tested range.
- `scene.resolve({from, to, mode, id, step, steps})` returns the actual three-coordinate endpoint from the host's swept motion resolver, including collision stops. Each request begins at the previous resolved point. The first point of each segment after a cut is a seed. Check isolated poses with the surface and ray queries separately.

## Interpret movement and failures

`mode: 'sparse'` is the default. It checks stations independently without inventing travel between them. Only choose `'walk'` or `'fly'` for an explicitly hypothesized path. Set `eyeHeight` to a positive number to move at a fixed height above the **reference** floor. Omit it to move at fitted heights. Neither choice changes the still-view rays or fitted eye measurements.

Between consecutive stations within a shot the tool divides each straight chord into equal steps no longer than `limits.maxStep`, default 0.04. At most one million steps are accepted. The optional `maxGap` threshold flags excessive distance between original stations. Horizontal and vertical deviations from the requested point are tested independently using `horizontal` and `vertical`, default 0.001 and 0.01. `metrics.maxGap` and `widestPair` describe the longest requested chord. `maxStep` describes its sampling bound across all chords. `maxResolvedStep` records actual movement. A blocked point can cause subsequent deviations. Count failed steps separately from distinct obstacles. The first failed step includes requested and resolved positions. Substeps check the hypothesized motion only. They do not recover intermediate camera directions, elapsed time or unseen path curvature.

`firstFailure` contains the dense observation index and neighbouring frame indices expected by [reviewReport](../lib/render-review.mjs). Its `detail` holds the observation ID, measured value and threshold. The [frame scout](../docs/frame-scout.md) uses measurement ranges instead of frame windows. Call `clearanceScout(result)` to reuse its spatial probes with the original poses. It declares cuts between independent sparse observations. For continuous views set the scout's own translation, angular and focal limits for the actual sample cadence. Recompute after any pose, mesh or policy change. Check `uncovered` and inspect flagged frames before drawing visual conclusions.

## Check a visible feature through a gap

A sightline can pass through a narrow opening between the standard rays. Select a small patch inside a visible object or background feature. Also choose a patch where a foreground structure is expected. Record the selection before comparing models. Use the same crop, geometry layers, registration, thresholds and sampling grid for both. Test alternate camera solutions computed with the feature withheld. Keep those results separate from independent check points.

`checkReferencePatches({views, patches, scene})` reuses the camera convention above. It calls only `scene.cast` with `kind: 'reference'` and the patch name in `patch`. Set the far bound before an intended background feature if only foreground clutter is being checked. For physical visibility through a larger interval, query all relevant layers including the intended surface. Apply each instance transform. For cutout foliage, interpolate UVs and check texture alpha. Continue past rejected fragments. State any differences from GPU filtering and the detail level tested.

Each patch requires a stable `id`, the `view` ID, a half-open pixel rectangle `rect: [left,top,right,bottom]`, a grid `[columns,rows]`, finite `far` and an acceptable occluded fraction `blocked: [low,high]`. `near` defaults to zero and `minCoverage` defaults to one. Use at most one sample per pixel and a million across all patches. Each ray passes through a grid cell centre. Convert inclusive pixel indices by adding one to the right and bottom edges. Retain a margin for registration error. Dense rays from one image are correlated.

A query returns a classified nearest hit as above, `null` for a tested clear segment or `{unknown:true}` for an unclassified ray. Report the known-ray fraction alongside the interval from treating all unknowns as clear or all as blocked. A disjoint interval fails. A partially overlapping interval or insufficient coverage is uncertain. Only an interval fully contained in the tolerance with sufficient coverage passes. A failed or uncertain row sets `ok` to false. Review the earliest failure, dominant blockers and nearest hit. A clear result applies only to the selected layers and depth span.

Run the example below from the same directory. The synthetic overhang hides the left half of a window. The patch below the window stays clear.

```js
import assert from 'node:assert/strict'
import {checkReferencePatches} from './lib/view-clearance.mjs'
const views = [{id: 'east', position:[0,1,0], quaternion:[0,0,0,1],
  focal:110, viewport:[200,100]}]
const patches = [
  {id:'window',view:'east',rect:[80,30,120,50],grid:[10,5],far:5,blocked:[.45,.55]},
  {id:'base',view:'east',rect:[80,60,120,80],grid:[10,5],far:5,blocked:[0,.05]}
]
const scene = {
  cast({direction:[x,y,z],far}) {
    const d = -3/z
    return d <= far && x < 0 && y > 0 ? {object:'overhang',distance:d,blocked:true} : null
  }
}
const check = checkReferencePatches({views,patches,scene})
assert.equal(check.ok,true)
assert.deepEqual(check.rows.map(r => r.fraction),[.5,0])
```
