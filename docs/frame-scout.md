# Check a camera sequence on the CPU

Use [scoutFrames](../lib/frame-scout.mjs) to locate discontinuities, check sampled clearances and choose frames for visual review. It runs synchronously in Node 20 or newer without a renderer, installation step or network connection.

For registered photographs or a proposed walk, [check support, sightlines and passage](../references/view-clearance.md) first. Pass the `samples` and `options` from `clearanceScout(result)` to `scoutFrames`. Frame IDs here index the ordered observations. Keep their mapping to source times and retain cuts between independent views.

## Try a synthetic shot

Run this ES module from the skill root with `node --input-type=module -` and the block below on standard input. The camera moves in metres above a plane at Z = 0. A wall at X = 5 bounds the shot. The lamp turns off at frame 12 and the second shot begins at frame 40.

```js
import assert from 'node:assert/strict'
import {scoutFrames} from './lib/frame-scout.mjs'

const samples = [[10, 0], [11, .125], [12, .25], [40, 4.625], [41, 4.75]]
  .map(([frame, x]) => ({
    frame, position: [x, 0, 1.6], quaternion: [0, 0, 0, 1], focal: 35,
    objects: {
      lamp: {position: [3, 1, 0], visible: frame !== 12, lod: frame === 10 ? 1 : 0}
    }
  }))

const options = {
  limits: {position: .25, maxLod: 1},
  cuts: [40],
  allow: [{frame: 12, object: 'lamp', rule: 'visibility'}],
  spatial({position: [x, , z]}) {
    return [
      {object: 'ground', rule: 'eyeHeight', value: z, range: [1.4, 1.8]},
      {object: 'wall', rule: 'clearance', value: 5 - x, range: [.25, null]}
    ]
  }
}

const pass = scoutFrames(samples, options)
assert.equal(pass.ok, true)
assert.equal(pass.summary.spatialChecks, 10)
assert.equal(pass.summary.allowed, 1)

// Negative controls change one thing at a time and leave the input intact.
const unexpected = scoutFrames(samples, {...options, allow: []})
assert.equal(unexpected.firstFailure.rule, 'visibility')
const close = structuredClone(samples)
close[4].position[0] = 4.875
const failure = scoutFrames(close, options)
assert.equal(failure.summary.failures, 1)
assert.deepEqual(failure.firstFailure, {
  frame: 41, object: 'wall', rule: 'clearance',
  range: [.25, null], before: .375, after: .125
})
console.log(pass.summary, failure.firstFailure, failure.gpuFrames)
```

The last step equals the 0.25 m motion limit. The signed distance to the wall drops to 0.125 m, so only the clearance check fails. In a scene adapter, replace the plane equations with queries on the actual surfaces. Inject a missing surface or an incorrect level and assert the expected failure rule before relying on a clean run.

## Inputs and thresholds

`scoutFrames(samples, {limits, cuts, allow, spatial})` takes a nonempty array. All options are optional. Use complete snapshots at the intended playback cadence and keep a single coordinate frame and lens unit throughout.

| Sample field | Contract |
| --- | --- |
| `frame` | Nonnegative safe integer. The first ID may be nonzero. Subsequent IDs advance by one except at declared cuts. |
| `position` | Three finite numbers in a plain array. |
| `quaternion` | Four finite numbers in `[x, y, z, w]` order. Convert scalar-first source data before calling. |
| `focal` | Finite positive focal length, for example in millimetres. |
| `objects` | Optional plain object keyed by stable names such as `lamp` or `tree`. Reserve `camera` for the camera. Each entry may supply `position`, `quaternion`, three-component `scale`, boolean `visible` and integer `lod`. Keep tracked fields present across samples. |

Set limits per sample interval. At 24 samples per second a 2.4 m/s displacement budget corresponds to `position: .1`. Record the chosen units, cadence and limits with the result.

| Limit | Default | Test |
| --- | ---: | --- |
| `position` | 1 | Maximum Euclidean position step for the camera or an object. |
| `rotationDeg` | 12 | Maximum shortest rotation in degrees. Opposite quaternion signs describe the same orientation. |
| `focal` | 4 | Maximum absolute change in focal length. |
| `scale` | 0.25 | Maximum Euclidean step of the object's three scale components. |
| `unitTolerance` | 0.001 | Maximum deviation of the quaternion norm from one. Must be below one. |
| `maxLod` | 31 | Largest accepted level of detail (LOD) index. Set this to the highest valid index. |
| `lodStep` | 1 | Maximum absolute change in level index. |
| `lodHold` | 2 | Minimum sample intervals between successive level changes on the same object. |

## Cuts, exceptions and spatial checks

- `cuts` contains the first frame ID of each new shot. A cut permits a forward gap and clears transition and probe history. IDs must still increase. Each new pose and its clearances are checked.
- `allow` waives a single transition identified by `frame`, `object` and `rule`. Use `presence` for appearing or disappearing IDs and `visibility` for a boolean toggle. Other eligible rules are `positionStep`, `rotationStep`, `scaleStep`, `focalStep`, `lodStep` and `lodHold`. A later reversal needs its own entry. Invalid values and failing spatial probes cannot be waived.
- `spatial(sample, previous)` returns an array of checks. Each `object` and `rule` pair must be unique within that sample. Bounds are inclusive. One `null` endpoint leaves that side open. Use a nonfinite value to flag a missing required hit. Returning no checks leaves that sample uncovered.
- `previous` is `null` on the first sample, after a cut or after an invalid camera pose. Invalid camera poses skip the callback. A bad option, malformed probe or thrown callback stops the call. Treat that as a failed inspection.

## Read the result

`ok` reflects the checks that ran. `firstFailure` is `null` on success. Otherwise inspect `frame`, `object`, `rule`, `range`, `before` and `after`. A derived measurement such as step length appears as `value`. Missing prior values appear as `"missing"`. The scan continues after sample failures. `summary.byRule` counts all violations, including multiple failures at one frame.

`peaks` records the largest observed step with its input frame ID and object. `gpuFrames` lists unique sorted IDs for the endpoints, nonzero step peaks, cuts, LOD changes, waived transitions and failures. It includes adjacent samples around events. Inspect those frames with the intended renderer, including both sides of a switch.

Compare `summary.spatialSamples` and `summary.spatialChecks` with the intended coverage. Check `uncovered` even on success. A callback that inspects one point on a wall only establishes clearance at that point. Add independent distance thresholds or reverse playback checks to verify LOD selection. Sampled states alone leave motion between frames, pixel visibility, shadows, reflections and transparency unresolved.
