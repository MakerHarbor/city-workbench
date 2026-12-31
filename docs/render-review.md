# Verify a scene across frames

Run the commands from the skill directory with Node.js 20+. The [pixel comparator](surface-check.md) uses Python.

## Isolate browser testing

Run these two local checks before starting an automated browser. Neither starts one.

```sh
node tools/check-game-browser.mjs
node --test test/game-browser.test.mjs
```

The [static check](../tools/check-game-browser.mjs) verifies the launcher hash and scans for unguarded browser calls. The [offline tests](../test/game-browser.test.mjs) cover initialization, error handling and pointer lock simulation.

Use the [test launcher](../lib/game-browser.cjs) for captures and browser tests. Import it as `gameBrowser` and call `await gameBrowser.launch(chromium, options)`. Create a fresh offline context for each run. Keep the launcher separate from the viewer.

The launcher forces headless mode and awaits `context.addInitScript` before page creation. Each navigation, popup and subframe gets a simulated pointer owner, request and exit APIs including vendor variants, change events and Escape release. The shim blocks fullscreen requests and window focus. Never attach to a personal browser, drive the desktop, capture a physical cursor or invoke native pointer lock in automation. A failed guard or missing `window.__MH_NO_NATIVE_POINTER__` must stop the browser check. Continue with local CPU checks only until isolation is restored.

For the optional [integration fixture](../test/game-browser.integration.mjs), use existing local Playwright Core and Chrome. `DEPS` may point to the dependency directory and `CW_CHROME` to a browser executable. From the toolkit root in PowerShell, run the following after the static checks pass.

```powershell
$env:CW_GAME_BROWSER_CHECK = '1'
try { node --test test/game-browser.integration.mjs }
finally { Remove-Item Env:CW_GAME_BROWSER_CHECK }
```

The integration fixture checks the initial page, subframes, popups, navigation and reload. Test native pointer lock manually or in an isolated virtual machine.

## Start with a small check

These PowerShell examples only print JSON. In other shells, pass the same JSON over standard input.

```powershell
node tools/check-render.mjs probe --width 640 --height 360 --frames 33
'{"frames":9,"selected":[7,1,4,5,4],"cuts":[4,6]}' | node tools/check-render.mjs plan -
'{"samples":[{"frame":0,"position":[0,0,1.6],"quaternion":[0,0,0,1],"focal":35},{"frame":1,"position":[0.2,0,1.6],"quaternion":[0,0,0,1],"focal":35}]}' | node tools/check-render.mjs scout -
'{"subject":"arch","expected":"Hold the surveyed opening","protectedScope":["camera","opening"],"metrics":{"frames":2,"maxErrorM":0.001},"firstFailure":null,"uncovered":["interior"],"retest":{"frames":[0,1]}}' | node tools/check-render.mjs report -
```

The last command validates a supplied report. It cannot infer whether a scene passed from the metrics alone. Only use a null `firstFailure` after checking every declared rule.

| Command | Required input and interpretation |
| --- | --- |
| `probe` | Supply all three flags. It checks the current volume's space, estimates system RAM, and probes Node, Python and FFmpeg. Missing optional tools and an unmeasured GPU return null. |
| `scout` | Supply `samples` and optional `options` with cuts, waivers or limits. Use the [JS API](frame-scout.md) and [camera clearance adapter](../references/view-clearance.md) for live geometry queries. These callbacks run in your application and cannot be supplied as JSON. |
| `plan` | Supply the total frame count and a nonempty `selected` list. Optional `all:true` traverses both directions in full. Assign the first frame after each intended cut to `cuts`. |
| `panel` | Supply the [two-bay grid, frames, object and lock interval](panel-check.md). Require visibility when measurements exist. |
| `report` | Supply expected change, protected scope, actual metrics, failure context, uncovered work and retest for one clock. Preserve the original measurement threshold separately from the frame range. |

Each command after `probe` takes one UTF-8 JSON file or an explicit `-`. The reader accepts up to 8 MiB and 32 nested levels. Duplicate keys, invalid numbers and invalid command fields fail. Exit 0 means the command succeeded, exit 1 means a failed check or budget, exit 2 means malformed input. For `probe`, success concerns disk capacity only. Review memory and device limits separately. Use anonymous IDs and scrub paths and identifiers before supplying data. A valid report preserves its submitted content.

## Connect the scene once

1. **Declare the comparison.** Freeze a source camera track and digest. Specify the frame count, sampling convention and physical units. List expected changes, protected surfaces, allowable cuts and thresholds before viewing the candidate. Lock code, asset and dependency versions, random streams, lens, clock, independent traffic phase, lighting, exposure, output colour space, resolution and samples. Ensure the playback button and the seek API agree on the last frame. A sequence of N exposures at F fps samples times 0 through (N−1)/F and may hold the last exposure to N/F.
2. **Inspect every pose on CPU.** Run [scoutFrames](frame-scout.md). Include visible objects by stable ID and test only relevant bounds against the real mesh. Check the clearance, facing, level selection and occlusion wherever the shot depends on them. Keep the first failure and its two neighbours. Stop before drawing unsafe transforms. Include both sides of cuts and LOD changes in the GPU list. A cut exempts a transition, never an invalid value.
3. **Reserve resources.** Use [withReviewBudget](../lib/render-review.mjs) once per shared [render slot](render-budget.md), with the same absolute work directory for dependent jobs. It rechecks disk after the wait and rejects an estimated working set above total RAM. Free RAM warnings are advisory. System RAM estimates exclude a measurement of VRAM. Inside an isolated browser, install `initSeed` before loading the code and run `describeWebGL(gl)` on the active context. Record the renderer, WebGL version, draw buffer, samples and precision. Reject unsupported texture and renderbuffer sizes. A software or masked renderer cannot verify hardware performance.
4. **Render independent observations.** Warm up scene compilation and reflections at a declared pose. Use [viewOrder](../lib/view-order.mjs) for interleaved direct seeks, forward and reverse traversal, and a return through another region. Render every scheduled step. Check camera state against an independently decoded track. A frozen image can repeat perfectly. Inspect uniqueness on moving shots, actual draw counts, opacity, dynamic range and clipping. Legitimate holds may repeat. Include user input, cancelled transitions and restoration in separate interaction tests.
5. **Cache the reference only.** Hash the actual source and buffers with `digestReview`. Use `fixedFrameKey` or `referenceCache` with the exact settings below. Capture top-left opaque RGBA before the default drawing buffer is discarded. A cache hit provides the direct reference. Always evaluate the other route anew. Reserve enough memory for the selected frames or batch the comparisons. For full sweeps retain a per-frame digest and state, and rerun failing windows for local diagnosis. A changed dependency requires a fresh key. Prefer the [on-disk frame cache](../lib/frame-cache.mjs) for resumable encodes only when the job calls for durable media.
6. **Isolate the change.** Compare states with `assertFrameState`. For each intentional experiment use `singleChange(before,after,'settings.value')` and restore the original in a finally block. Test [environment and material bindings](material-check.md) separately. Check the [pane and its mullion](panel-check.md) against a fixed reference, sample depth-tested visibility and inspect actual shading on the intended lines. Deliberately offset one pane and one shader line in memory. Verify that the relevant rules fail.
7. **Check appearance.** Use [SSIM and CIEDE2000](surface-check.md) at the same verified camera, scale and exposure. Use `compareSurfaces` with explicit `minSSIM`, `maxP95`, `maxTileMean` and `minTileSSIM`. Examine the worst local window. Report motion between adjacent frames separately. Use [independent held-out observations](multiview.md) for physical accuracy.
8. **Close the loop.** A geometry pass and a pixel pass answer different questions. Report both. For each subsystem use `reviewReport` with a subject and the fields shown above. A failure needs `frame`, `object`, `rule`, a local inclusive `range`, and `before` and `after`. Neighbours are adjacent frame numbers or snapshots, with null at a boundary. For two routes at one time, use two snapshots containing the same frame index and the values being compared. Fix the cause, recheck its window and rerun the protected views. Reopen the final artifact independently and verify the saved bytes against the reviewed build. Distinguish measured coverage from untested cases.

## Try a reference key

Pass this block to `node --input-type=module -` on standard input. These miniature test values illustrate invalidation. Substitute measured settings and real source bytes in a scene adapter.

```js
import assert from 'node:assert/strict'
import {digestReview,referenceCache,singleChange} from './lib/render-review.mjs'
const reference = {
  code:digestReview('fixture code'), assets:digestReview('fixture scene'),
  engine:'fixture v1', renderer:'CPU test', frame:0, fps:24, seed:7, clock:0, trafficTime:0,
  camera:{eye:[0,1.6,2],target:[0,1.6,0],fov:43}, width:2, height:1, exposure:1,
  settings:{samples:1,encoding:'sRGB',value:.6}
}
const cache = referenceCache(8)
const pixels = Buffer.from([70,80,90,255,50,60,70,255])
cache.put(reference,pixels)
assert.deepEqual(cache.get(reference),pixels)
const edit = structuredClone(reference)
edit.settings.value = .5
assert.equal(singleChange(reference,edit,'settings.value').before,.6)
assert.equal(cache.get(edit),null)
cache.clear()
```

```sh
node --test test/check-render.test.mjs test/frame-scout.test.mjs test/view-order.test.mjs test/render-review.test.mjs test/panel-check.test.mjs test/material-check.test.mjs test/surface-bridge.test.mjs
python -B tools/test-surface.py
```
