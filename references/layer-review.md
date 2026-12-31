# Review a building assembly

Run the commands from the skill root with Node 20 or newer. Send each JavaScript block separately to `node --input-type=module -` on standard input. These synthetic CPU examples need no renderer. Choose tolerances from the actual building, survey quality and intended view before testing.

Follow the [crew plan](crew.md) to assign each part, the shared assembly and an independent review. Freeze the object IDs, transforms, inputs, sample plan, camera, seed, expected change and protected surfaces. Keep the evidence local and use anonymous IDs in reports.

## Register the building

Use [metric-frame.mjs](../lib/metric-frame.mjs) with a bounded regional projection. Local +Z is up. Heading measures local +Y clockwise from north. World coordinates are east, up and south in metres. Use `metricFrame` for a known transform or `fitMetricFrame` for a horizontal similarity from at least two distinct fit controls. Vertical scale defaults to horizontal scale. The vertical offset needs paired heights in a common datum. Without them, keep the comparison two-dimensional.

Assign each physical point one role before fitting. Reserve `holdout` points for verification and give `missing` points a reason. Report horizontal and vertical counts and errors separately. An empty height sample has no accuracy estimate. The example uses synthetic metres per degree and an independent placement adapter. Even a mirrored placement can invert itself correctly.

```js
import assert from 'node:assert/strict'
import {fitMetricFrame,checkMetricFrame} from './lib/metric-frame.mjs'
const projection={crs:'WGS84',order:'lnglat',origin:[10,45],
  mx:100000,mn:110000,bounds:[-200,-200,200,200]}
const result=fitMetricFrame({projection,controls:[
  {id:'west',role:'fit',local:[0,0,0],geo:[10,45,12]},
  {id:'east',role:'fit',local:[10,0,0],geo:[10.0001,45,12]},
  {id:'lintel',role:'holdout',local:[0,11,3],geo:[10,45.0001,15]}
]})
const placement=sign=>({toWorld:([x,y,z])=>[sign*x,z+12,-y],
  fromWorld:([east,h,south])=>[sign*east,-south,h-12]})
assert.ok(checkMetricFrame(result.frame,placement(1)).ok)
assert.equal(checkMetricFrame(result.frame,placement(-1)).ok,false)
console.log(result.holdout.horizontal,result.holdout.vertical)
```

## Check parts and joins on CPU

Update world matrices before using [layer-review.mjs](../lib/layer-review.mjs). Give every call a named source `layer`. Inspect `firstFailure` for the object, rule and available world position. A missing selection or empty inventory fails.

- `checkLayerMeshes({layer,root})` also accepts `meshes` in place of `root`. It checks static triangle draws, indices, material groups, visibility, finite positions, area and UVs. Use `requireUV:true` for mapped parts. Bake instances and deformations to static meshes first.
- `checkSharedEdges` compares gaps and normal angles at common parameters, including interior angle extrema. Supply ordered `points`, a constant `normal` or per-point `normals`, and optionally a column-major affine `matrix` per side. Supply increasing `t` from 0 to 1 for unequal spacing. It defaults to uniform steps. Include every bend. Set `expectedAngleDeg` per joint for a deliberate fold. Unobserved curves between vertices remain unknown.
- `checkIntersections({layer,pairs:[{id,a,b}]})` tests selected mesh pairs for crossing faces and coplanar overlap. Shared edges may touch. Complete containment, unselected pairs and [route clearance](view-clearance.md) need separate checks.
- `checkReplacements({layer,retired,current,meshes,collisions,probes})` compares disjoint old and new registration IDs. Supply independently observed, nonempty inventories of IDs or `{id,position}` records. Every current ID must occur in the mesh list. Look for old faces inside surviving batches and old receivers or casters under the actual probe mask before assigning IDs.

The following example moves a cap in memory while keeping both ends fixed. The geometry repair resolves one check. The overall [handoff](../lib/handoff.mjs) stays incomplete until the visual and independent evidence layers are covered.

```js
import assert from 'node:assert/strict'
import {checkSharedEdges} from './lib/layer-review.mjs'
import {handoffReport,compareHandoffs} from './lib/handoff.mjs'
const side=(object,z)=>({object,points:[[0,0,0],[1,0,z],[2,0,0]],normal:[0,0,1]})
function review(z){
  const report=checkSharedEdges({layer:'roof',gap:.003,
    edges:[{id:'joint',a:side('beam',0),b:side('cap',z)}]})
  return handoffReport({subject:'hall',expected:'Keep the cap flush',protectedScope:['beam'],
    checks:[{id:'joint',layer:'geometry',owner:'roof-team',object:'cap',location:'west bay',
      report,evidence:['joint-scan'],observed:report.metrics.edges,total:1,
      thresholds:{maxGap:{max:.003,unit:'m'}}}]})
}
const before=review(.02),after=review(0)
assert.equal(before.firstFailure.rule,'edgeGap')
assert.deepEqual(compareHandoffs(before,after).resolved,['joint'])
assert.equal(after.status,'incomplete')
console.log(before.reroute,after.uncovered)
```

## Isolate the four light contributions

This CPU fixture tests [lighting-variants.mjs](../lib/lighting-variants.mjs) with a synthetic pixel. A frozen buffer must fail. Keep these test values out of the building's visual evidence.

```js
import assert from 'node:assert/strict'
import {lightingVariants} from './lib/lighting-variants.mjs'
const lights={sun:1,environment:1,interior:1,reflection:1}
const controls=Object.fromEntries(Object.keys(lights).map(k=>[k,{targets:[[lights,k]]}]))
const state=()=>({camera:{id:'west'},exposure:1,clock:0,trafficTime:0})
const capture=()=>Uint8Array.of(20*Object.values(lights).reduce((a,b)=>a+b),0,0)
const spec={view:'west',width:1,height:1,state,controls,capture}
const result=lightingVariants(spec)
assert.ok(result.ok&&result.metrics.viewRestored)
const frozen=capture()
assert.equal(lightingVariants({...spec,capture:()=>frozen}).firstFailure.rule,'visible lighting response')
console.log(result.metrics.frames)
```

For real pixels, follow the [render review](../docs/render-review.md). Probe host capacity first. The probe leaves GPU status unknown. Call [withReviewBudget](../lib/render-review.mjs) once with `{workDir,width,height,frames,modelBytes}` and the render callback. It already acquires [withRenderSlot](../lib/render-budget.mjs) for the shared absolute work directory. Run the synchronous inspection inside the existing slot. Nested claims on the same directory can time out.

Inside the slot verify the active context with `describeWebGL(gl)` and check buffer limits. A masked or software renderer leaves hardware performance unverified. Warm the fixed view, including reflections. Budget nine normal draws per view plus warm-up and possible recovery draws. Pin the actual camera, exposure, scene clock, traffic time and seed in `state()`. Read packed RGB or RGBA bytes synchronously in `capture()`. Define each top-left `roi` as `[left,top,right,bottom)` and set `bottomUp:false` for top-down buffers.

Bind distinct positive intensities or boolean adapters such as `[sampler,'enabled',false]`. Mute one group at a time. At least `minFraction` of the selected pixels must exceed `threshold` in an RGB channel. Restored RGB must match across the entire frame. Supply a synchronous `restore(initial)` for external state. On failure preserve the first fault and check `metrics.viewRestored`. Discard an unverified context, reopen the frozen scene and repeat. Close owned render resources in `finally` before the slot returns.

## Repeat the review

Supply `handoffReport` with geometry, visual and evidence checks in review priority order. Each needs an owner, object, location, evidence IDs, observed and planned counts, numeric limits and a report or metrics. Separate `fit`, `regression` and `holdout` evidence. Only mark `independent:true` for withheld physical `sampleIds` disjoint from fitting and tuning. Record exclusions under `uncovered`. Partial coverage remains incomplete.

Use `reroute` to return the cause to its owner. Repair one change, rerun the failed and protected checks and reopen the saved assembly. Preserve the old report and call `compareHandoffs(before,after)` with the same scope, IDs, sample totals and limits. Check `changed`, `resolved` and `regressed`. Record independent acceptance in the [crew ledger](crew.md) only after checking the actual output and report. A digest identifies a snapshot without establishing measurement quality.

Run these checks independently. The lighting suite uses CPU buffers and a temporary slot.

```sh
node tools/check-render.mjs probe --width 640 --height 360 --frames 9
node --test test/metric-frame.test.mjs
node --test test/layer-review.test.mjs
node --test test/lighting-variants.test.mjs
node --test test/handoff.test.mjs
```
