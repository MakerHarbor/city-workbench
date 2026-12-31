# Shared lighting for a waterfront

See [the runnable example](realism.md) for a synthetic scene. Set `optics.atmosphere` in the [look file](../examples/optics.json) to `true` to activate the full effect. Leave the option out to keep earlier rendering defaults. Keep a neutral reference render.

- The bundled HDR's sun is aligned to the scene. The sky, direct light and water share one sun direction. The procedural cirrus and exposure controls approximate a time of day. The warm/cool split needs a floating-point colour buffer in WebGL.
- The tower uses existing local cube maps at 17% and 84% of probe height. Reflection rays sample an approximate cylinder and ground around the probe. Sky and distant rays retain their original directions. The two structures are excluded during probe capture to prevent feedback. Interreflection and unseen rooms remain approximate. The GLB contains meshes and base materials. WebGL shaders and the look live in the HTML.
- The background uses building tags where present, then stable choices per building. The façade family, tenant lights and windows are visual hypotheses. Check `qa.stats.buildings.cladding` after capture. Tree positions, leaf clumps and contact shadows are inferred. The planar reflection is distorted with directional waves. Check the far shore from a high camera for depth errors.
- Use a matching crop, subject scale and exposure. Inspect a cool glass section, warm side, neutral roof and two patches of unobstructed water. Save the exact rectangles, hashes and any rejected samples. Report changes in brightness separately from colour. For ripple contrast, compare the mean absolute centred second difference scaled by patch brightness. Check multiple pixel offsets and shift the boxes. This does not measure physical waves or geometric error. Once a photo informs a change it becomes a regression input.

For a repeatable pair of stills use the [surface comparison tool](surface-check.md). It reports the one-pixel signal. Inspect [glass and background families](facade-upgrade.md) and [shoreline shading](environment-upgrade.md) separately.

## Offline foreground lighting

Run in the package directory after the example. Choose clear views and set DEPS to a local dependency folder containing playwright-core. The tools also need Chrome, and the ray pass needs Blender with Cycles.

```sh
PLATE=1 PROBES=1 node tools/capture-dusk.mjs close plates 0 1920 1080
blender --background --factory-startup --disable-autoexec --python-exit-code 7 --python tools/trace-structure.py -- close rays 0 1920 18 -0.02 cpu probes=plates
node tools/finish-trace.mjs close plates rays traced
```

The capture writes low.hdr and high.hdr with RGBE radiance in Blender world orientation, plus a checksum, peak luminance and brightest direction in qa.json. These are local derivatives of the scene. Preserve the scene's notices and data terms. The Blender script checks both hashes and uses the target height to choose a level. Inspect exposure and white balance. A sky covered by a building can have a brightest point away from the sun. Reject a mismatched plate. The compositing step does not resolve foreground occlusion by other buildings.

## Restartable camera paths

Run the [disk and memory preflight](render-budget.md). Keep heavy jobs in one shared slot per scratch root. Preview a low-resolution camera path, then a lit frame at the target size before committing the whole batch. Export frames separately from the soundtrack, title plate and final encode. Use the [JPEG cache](../lib/frame-cache.mjs) inside that slot for jobs that need resumable frames. Give each job its own cache folder. For [in-memory render review](render-review.md), cache only the reference and draw the comparison anew.

```js
import {openFrameCache} from './lib/frame-cache.mjs'

export async function renderFrame(folder, index, inputs, drawJpeg) {
  const cache = openFrameCache(folder)
  const old = cache.read(index, inputs)
  if (old) return old
  return cache.save(index, inputs, await drawJpeg())
}
```

Both a cache hit and a successful save return a record with `index`, `key`, `bytes` and `sha256`. For frame 7 the image is `007.jpg` and the record is `007.jpg.json`. Opening the cache creates the folder if needed. **Version 2 invalidates older records on demand.** The first read of an old frame returns `null`. Render and save just that frame when requested. There is no directory sweep or bulk migration.

### Freeze the inputs

Use a nonnegative safe integer for `index`. Keep `inputs` unchanged from lookup through capture and save. Include every dependency that can change the pixels, such as scene, asset and overlay hashes, renderer revision, viewport, camera pose, time, seed, exposure and JPEG settings. The cache cannot detect a dependency the caller omits.

- Supply a nonempty plain object or dense array at the top level. Nested values may be plain objects, dense arrays, finite numbers, strings, booleans or explicit `null`. Objects may have a null prototype. Fields must be enumerable, string-keyed data properties. Field order is immaterial. Array order matters. A missing field differs from `null`, and `-0` differs from `0`.
- Convert poses and matrices to plain data. Hash binary assets separately. Cycles, proxies, accessors, hidden fields, sparse arrays, extra array properties, typed arrays, class instances, functions, symbols, big integers, `undefined`, `NaN` and infinities are rejected even on a cold read.

### Reuse or stop

The v2 key binds the frame index, digest of the canonical inputs, JPEG byte count and SHA-256 of the image. The reader checks the writer's exact record format, including field order and the final newline. It also checks the file length, image digest and JPEG start and end markers. Leave records as written.

| Result | Action |
| --- | --- |
| `read` returns a record | Reuse the verified file. |
| `read` returns `null` | Redraw the frame. A file may be missing, stale, inconsistent or damaged. Invalid JSON, duplicate fields or reformatting also cause a miss. |
| An operation throws | Stop and fix the cause. Invalid indices or inputs, a rejected capture, an invalid JPEG buffer on save, permission errors and failed writes require attention. Let the error propagate. |

Pass a Node `Buffer` to `save`. Each file is replaced via a temporary file, with the record committed last. If a failed write leaves a new image beside an old record, the next read rejects a mismatch. Do not clear the shared scratch root.

These checks establish file consistency. They cannot detect every JPEG decoding fault or a frozen camera. Decode the final film separately and verify frame count, motion and audio synchronization. Keep source data, measurement records and accepted masters outside the project-local cache.
