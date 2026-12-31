# Check a two-bay curtain-wall panel

Use [panel-check.mjs](../lib/panel-check.mjs) when a panel must sit on a particular wall grid while a camera moves. Measure four corners and both ends of the middle mullion. A motionless panel can still be one bay out of position, and a panel that projects correctly can stand proud of the wall.

## Run a synthetic check

Run the block in PowerShell from the directory containing `SKILL.md` with Node 20 or newer. In another shell, pipe the JavaScript between the two here-string delimiters to `node --input-type=module -`. The example uses no renderer, network, files or external packages beyond the bundled module.

The wall is four metres wide. The middle two bays cover 150 × 150 pixels at the chosen depth. The camera moves 4 cm per frame. The example supplies synthetic visibility counts and changes one input at a time to isolate each rule.

```powershell
@'
import assert from 'node:assert/strict'
import {checkPanel, panelTarget, panelFromWall, projectPanel} from './lib/panel-check.mjs'

const grid = {
  origin: [-2, -1, -4], along: [1, 0, 0], up: [0, 1, 0],
  pitch: 1, rise: 2, column: 1, row: 0
}
const {uv} = panelTarget(grid)
const a = [-2, -1, -4, 0, 0], b = [2, -1, -4, 4, 0]
const c = [2, 1, -4, 4, 1], d = [-2, 1, -4, 0, 1]
const panel = panelFromWall([[a,b,c], [c,d,a]], uv)
const move = (dx, dz) => panel.map(([x,y,z]) => [x + dx, y, z + dz])
const viewport = [800, 600]
const matrix = i => [.75,0,0,0, 0,1,0,0, 0,0,-201/199,-1, -.03*(i-1),0,-40/199,0]
const clear = {tested: 22500, visible: 22500, spill: 0}
const frames = [1,2,3,4,5].map(frame => ({
  frame, matrix: matrix(frame), viewport, visibility: clear,
  points: frame <= 3 ? panel : move(0, .1*(frame-3))
}))
const run = (data = frames) => checkPanel({
  object: 'example panel', grid, frames: data, locked: [1,3], requireVisibility: true
})

const seated = run()
assert.ok(seated.pass && seated.checked === 3 && seated.afterLock === 2)
assert.equal(seated.max.driftPx, 0)
assert.deepEqual(projectPanel(panel, matrix(1), viewport)[0], [325,375])
assert.deepEqual(frames.slice(3).map(f => f.points[0][2]), [-3.9,-3.8])

const shifted = run(frames.map(f => ({...f, points: move(.25, 0)})))
assert.equal(shifted.firstIssue.rule, 'inPlaneM')
assert.equal(shifted.max.driftM, 0)
assert.ok(Math.abs(shifted.max.projectionPx - 18.75) < 1e-8)

const atTwo = edit => run(frames.map(f => f.frame === 2 ? {...f, ...edit} : f))
const lifted = atTwo({points: move(0, .12)})
const hidden = atTwo({visibility: {...clear, visible: 0}})
assert.equal(lifted.firstIssue.rule, 'planeM')
assert.equal(hidden.firstIssue.rule, 'missingFraction')
assert.equal(hidden.firstIssue.frame, 2)
console.log({pass: seated.pass, controls: [shifted, lifted, hidden].map(r => r.firstIssue)})
'@ | node --input-type=module -
```

The seated case passes. A 25 cm sideways shift produces 18.75 pixels of error even though its drift is zero. The premature 12 cm lift and total occlusion both fail on frame 2. Run `node --test test/panel-check.test.mjs` for additional cases including a displaced mullion, missing frames and a second camera.

## Freeze the reference before sampling

Use one world coordinate system in metres. Set `origin` at the intersection of grid lines 0 and 0. Set `along` and `up` to orthogonal unit vectors. The normal is `up × along`. Plane error uses the absolute distance. Set `pitch` to one bay width and `rise` to one storey height. For grid coordinates `(u,v)`, the reference position is `origin + u × pitch × along + v × rise × up`.

Use the independently chosen lower boundary indices `column = c` and `row = r`. Keep the following order for both `frame.points` and optional `frame.screen`. Left and right follow increasing grid coordinates, even if the camera reverses their order on screen.

| Sample | Position | Grid coordinate |
| --- | --- | --- |
| 0 | Lower left | c, r |
| 1 | Lower right | c + 2, r |
| 2 | Upper right | c + 2, r + 1 |
| 3 | Upper left | c, r + 1 |
| 4 | Lower mullion | c + 1, r |
| 5 | Upper mullion | c + 1, r + 1 |

For a separate mesh, transform its measured points into world space at each frame. For a shader-defined panel, select only the triangles submitted for that wall and active detail level. Respect the current index buffer, draw range and transforms. Supply each triangle to `panelFromWall(triangles, uv)` as three vertices of the form `[x,y,z,bay,row]`. Use the shader's continuous grid coordinates before applying `fract`. The helper interpolates the positions at `panelTarget(grid).uv` and rejects missing or conflicting samples. Keep the reference fixed throughout the comparison.

## Match the actual cameras

Supply a 16-number column-major WebGL matrix for each frame. It multiplies a world-space column vector by view and then projection. In Three.js, update the camera matrices and use `camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse).toArray()`. Preserve the lens, roll, clipping planes and any view offset. Use `viewport = [width,height]` in physical render pixels with coordinates local to that viewport.

For clip coordinates `(x,y,z,w)`, `projectPanel` requires `w > 1e-9` and `-w ≤ z ≤ w`. It returns top-left pixel coordinates `[(1+x/w) × width/2, (1-y/w) × height/2]` or `null` for invalid depth. The check also requires every projected point to lie within the viewport. If another camera draws the panel, pass its six independently projected pixels in `frame.screen`, transformed into the same output viewport. Otherwise the checker projects `frame.points` with the supplied matrix.

## Measure visibility in the renderer

Set `requireVisibility: true` for visual acceptance. The checker consumes counts supplied by the renderer. Without counts, a geometry-only pass leaves visibility in `uncovered`.

1. Render the same camera and geometry in memory. Give each bay a distinct flat ID while retaining depth testing, depth writes, clipping, occluders and the order of any overlay passes. Avoid postprocessing and colour blending in the ID readback. Document any transparency the ID pass cannot represent.
2. Project the reference halves using samples `[0,4,5,3]` and `[4,1,2,5]`. Compare pixel centres in the same coordinate system. Flip WebGL readback rows to match the top-left origin. Reserve a fixed edge margin, for example one pixel on either side of each boundary.
3. Supply `visibility.tested` as the number of expected interior pixels, `visible` as the number with the correct bay ID, and `spill` as tagged pixels outside their own expanded reference half. Keep hidden interior pixels in the denominator. A zero interior count provides no evidence. Repeat at higher resolution or report the limitation.
4. Verify the measurement with a temporary opaque blocker. Check that the missing fraction rises while the metric fit remains unchanged.

## Separate seating from release

Choose the inclusive `locked` interval from the shot plan before evaluating poses. Supply a strictly increasing integer frame sequence with every locked frame present. The checker counts earlier and later samples in `preRoll` and `afterLock`. Validate those phases separately, including the first visible frame, intended lift start, direction, handoff and final pose. For multiple seated segments, run a separate check for each. State whether the samples include shutter times between frame centres.

| Default limit | Meaning |
| --- | --- |
| `planeM` 0.003, `inPlaneM` 0.004 | Maximum normal and in-wall position errors in metres |
| `projectionPx` 0.5 | Maximum pixel distance between reference and observation |
| `driftM` 0.002, `driftPx` 0.35 | Change in the registration residual between adjacent frames |
| `missingFraction` 0.08, `spillFraction` 0.01 | Missing and spilled pixels, each divided by tested interior pixels |

Set any overrides in `thresholds` before the run. Read `pass`, `max`, `uncovered` and `failures` together. The first failed rule records `frame`, `object`, `rule`, `range`, `before`, `after` and, where applicable, `sample`. For error limits, `before` is the ideal zero residual and `after` is the measured error. Preserve the actual control run separately when reporting a change. These measurements describe registration to the model. Physical accuracy requires independent survey evidence.
