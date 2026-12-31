# Check one lighting or material input

Use this with the [render review](render-review.md). Freeze the view, clock, traffic, exposure, lights, seed and resolution. Choose a visible target rectangle and minimum responses **before** inspecting the results. Test the environment and each material binding separately. If several surfaces share a texture, switch only the binding under test.

## Minimal example

From the skill root, pass this example to `node --input-type=module` on standard input. The synthetic renderer changes two pixels. It prints `pass`.

```js
import {materialPixels,checkMaterialControl} from './lib/material-check.mjs'

const size={width:4,height:2}, roi=[0,0,2,1]
let gain=1
function capture(){
  const pixels=Buffer.alloc(24,100)
  pixels.fill(100+30*gain,0,6)
  return {pixels,state:{camera:[0,1,2],exposure:1,clock:0,settings:{value:gain}}}
}
const a=capture()
let b
try{
  gain=0
  b=capture()
}finally{
  gain=a.state.settings.value
}
const c=capture()
const states={before:a.state,muted:b.state,restored:c.state}
const read=(shot,roi)=>materialPixels(a.pixels,shot.pixels,{...size,roi})
const failure=checkMaterialControl({
  frame:0,object:'glass',roi,negative:false,wholeMin:.25,localMin:1,
  original:read(a),baseline:read(a,roi),global:read(b),local:read(b,roi),restored:read(c)
},{...size,states})
console.log(failure??'pass')
```

Run `node --test test/material-check.test.mjs` for the regression cases.

## Use measured frames

Draw and read back each frame independently. Record the actual camera pose, lens, clocks, exposure, lighting and controlled value after each draw. Keep separate snapshots and pixel buffers. Only one scalar under `settings` may change, at `path` (default `settings.value`). For texture slots, record the bound texture ID and use an empty string when unbound. Restore the original binding in `finally`, redraw, and stop on any state or RGB mismatch.

`materialPixels` accepts matching packed RGB or RGBA byte arrays and ignores alpha. Use drawing-buffer dimensions. The optional `roi` is a top-left pixel rectangle `[left, top, right, bottom]` with exclusive end edges. Set `bottomUp:true` for WebGL readback. A pixel counts as changed if any RGB channel differs by more than `threshold` (default 3). Use the same threshold in both functions.

- Positive controls must reach both changed fractions. A large change elsewhere can mask an unchanged target in a full-frame score.
- For an unrelated input, set `negative:true` and both minima to zero. Negative controls and restoration require **exact full-frame RGB equality**. Even a one-level change in a single channel fails. The response threshold applies only to positive controls.
- `checkMaterialControl` returns `null` on success or a failure for `reviewReport.firstFailure`. Inspect its frame, object, rule and before/after evidence. Invalid dimensions, rectangles or response limits throw.

For a series, declare the ordered `expected` rows outside the renderer with `frame`, `view`, `object`, `roi`, `negative`, `wholeMin` and `localMin`. Also call `checkMaterialCoverage(metrics,{width,height,threshold,expected})`. Supply those dimensions, threshold, distinct frame count (`frames`), ordered `tests` rows with numeric `restored.different` stored as `restored`, measured `viewRestored` and total `restoredPixels` in `metrics`. Require a complete plan and a successful per-control check for every row.

The check screens the frame and target for bright, clipped and black pixels. Display RGB cannot establish physical exposure, the correct reflection source or realism. Unrecorded state changes, animation and stochastic sampling can confound the result. Report untested views separately.
