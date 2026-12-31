# Plan detail work from the camera path

Use [planPriority](../lib/priority.mjs) once you know the intended views. It ranks objects by their visible screen area over time, distributes two integer budgets and queues the selected IDs for photographic review. A fixed camera watching a street and a moving camera passing over its roofs can produce different priorities from the same geometry.

## Try a visibility check

From the City Workbench directory, run the example with Node 20 or newer. No renderer or extra package is required.

```sh
node --input-type=module <<'JS'
import {planPriority} from './lib/priority.mjs'
const matrix = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]
function wall(id, right, depth) {
  const a=[-1,-1,depth], b=[right,-1,depth], c=[right,1,depth], d=[-1,1,depth]
  return {id,triangles:[[a,b,c],[a,c,d]]}
}
const plan = planPriority({
  objects:[
    wall('back',1,.4),
    wall('front',0,0),
    {...wall('landmark',-.5,-.5),occluderOnly:true}
  ],
  views:[{id:'street',matrix}],
  width:20, height:16, top:2, modelBudget:90, renderBudget:90
})
console.table(plan.ranking)
JS
```

The foreground landmark covers 80 samples and is already detailed. The rear wall wins 160 of the remaining 240 samples. The front wall wins 80. Each ID appears only once in the result even when its geometry contains duplicated faces.

## Input

Pass a single object with the following fields.

| Field | Meaning |
| --- | --- |
| `objects` | Nonempty array of objects with unique, nonempty string IDs and `triangles`. Set `occluderOnly: true` for an opaque object that should block the view but receive none of the budget. |
| `triangles` | Nonempty array per object. Each triangle is an array of three points. Each point contains three finite world coordinates `[x,y,z]`. Apply node transforms first. |
| `views` | Nonempty array. Each view has a unique, nonempty string `id`, a 16-number `matrix` and optional `weight` defaulting to 1. A weight can be zero to record an inspection view without changing rank. At least one weight must be positive. |
| `width`, `height` | Positive integer dimensions of the visibility approximation, default 320 × 180. Preserve the delivery aspect ratio. The two buffers use 12 bytes per sample and the implementation caps their combined size at 192 MiB. |
| `top` | Number of visible objects to select, default 20. Use zero for a ranking without work assignments. |
| `modelBudget`, `renderBudget` | Nonnegative integer caps, default zero. Use consistent units within each pool, such as additional triangles and material evaluation units. Specify what a unit buys in the consuming pipeline. |

Use standard WebGL clip coordinates with depth between −w and +w. Supply **projection × view** in column-major order. For a Three.js camera, update its projection and world matrices before obtaining `new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).toArray()`. A Three.js WebGPU or reversed-depth projection requires conversion first. Use the same world axes for geometry and cameras. City Workbench's GLB positions are east, up, negative north.

Use equally weighted views for every frame of constant-rate footage. When sampling one view per shot, weight each by the shot's duration. Use more views near fast turns and occlusions. Sample the full output resolution only when needed. A second pass at twice the width and height can reveal unstable rankings around the cutoff.

## Interpreting a plan

- `views` reports unweighted candidate samples in `pixels` and samples owned by excluded occluders in `occludedPixels`. The latter counts their visible silhouettes, including pixels facing empty space. The remaining pixels belong to the background.
- `ranking` includes all eligible IDs, including hidden objects. Each row records `pixels` summed with view weights, `share` of total weighted candidate pixels, one-based `rank`, and `selected`. Larger totals come first. Equal totals use string ID order. `topShare` is the combined fraction for selected IDs. All shares are zero when no eligible surfaces are visible.
- `peakPixels` and `bestView` identify the largest unweighted footprint among views with a positive weight, breaking ties by input view order. `visibleViews` counts those views where at least one sample survives depth testing. An invisible object has a null best view.
- `review` is `photo-pending` for selected IDs and `deferred` otherwise. Retrieve reference photos separately, check the ID, date, perspective and visible surfaces, and record any accepted changes. A best view helps pick an angle. It does not establish building identity or measured height.
- Only visible objects with `rank <= top` receive allocations. The model pool uses the square root of weighted pixels to preserve some detail for smaller objects. The render pool uses weighted pixels directly. For each pool, every selected row receives one unit first if possible. The remainder follows proportional shares, rounded down, with leftover units going to the largest fractional remainders and then the earlier ranks. The allocated total plus `unallocated` equals the supplied cap. A zero budget leaves visibility and review selection available.
- To enforce a budget, pass each selected row's integer caps to the corresponding mesh generator and material or sampling pass. Skip optional work when a row gets zero. Record actual cost by ID after generation and check against caps. Recompute visibility after geometry or camera changes. The plan alone cannot measure GPU time, model usage or output quality.

The CPU pass clips against six homogeneous frustum planes and tests depth at pixel centres. All triangles are opaque and two-sided. Exact depth ties favour an occluder, then ascending object ID. Small surfaces can fall between samples. Include terrain or foreground occluders explicitly. Fog, reflections, transparent glass, focus, typography and visual salience beyond area are outside this approximation.

Run `node --test test/priority.test.mjs` to verify clipping, perspective, occlusion, weighting, integer budgets and invalid input.
