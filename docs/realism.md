# Architectural detail and multiview review

Start with the [two synthetic sites](structures.md). Keep the camera and the model that you want to improve. This example uses the bundled sites without any external data.

```sh
node -e "const s=require('./examples/structures.json'); for(const item of s.items) item.detail='architectural'; console.log(JSON.stringify(s))" > close.json
node city.mjs dusk examples/structures.geojson --structures close.json --look examples/optics.json --out close --strict
node city.mjs verify-dusk --out close --strict
```

Use these settings on visible buildings only. A loft gets front-facing glazing, interior planes and metal edges. Check the silhouette after adding fins. A shell gets a graded pattern of rounded openings, an inner lip and seat geometry. The shell's optional `architecture` object accepts `openingWidthRatio`, `porosityStart`, `porosityEnd`, `edgeRadius` and `panelRelief`. The pattern is an inference. Divide the projected aperture area by the projected panel area at corresponding slopes. Record perspective, occlusion, threshold sensitivity and unmatched cells. Reserve absolute error claims for registered cameras.

## Freeze camera evidence

Mark tower base and tip, determine the camera and extract clear rows before inspecting the candidates. Use `axisCamera` in [multiview.mjs](../lib/multiview.mjs) for a known eye, focal length and axis, or supply a calibrated matrix. Record which fields were estimates. The rectified approximation is suitable only when perspective has been corrected. See [synthetic camera tests](../test/multiview.test.mjs).

Create a views file with `owner` matching the GLB parent node, `trainingHashes` listing SHA-256 digests of fitting images and a `views` array. For each view include a unique `id`, `sourceSha256`, `role` (`regression` for known controls or `holdout` for validation), pixel `width` and `height`, the 16 column-major elements of a world-to-clip `matrix`, and `observations` as a list of `{"y":250,"widthPx":71}` readings in the original image. The origin is at the top left. Use distinct rows in the unobstructed part of each image. Preserve the photo, its rights and the frozen observation digest locally.

```sh
node city.mjs multiview views.json --before reference.glb --after control.glb > control.json
node city.mjs multiview views.json --before reference.glb --after candidate.glb > candidate.json
node --input-type=module -e "import {readFileSync} from 'node:fs'; import {selectProfile} from './lib/selection.mjs'; const read=p=>JSON.parse(readFileSync(p)); console.log(selectProfile(read('control.json'),read('candidate.json')))"
```

The optional [loft fit](../lib/loft-fit.mjs) uses at least two training views with height and diameter corrections in metres. Keep the engineering anchors fixed. Compare the exported geometry of each fit to the same reference using the same camera file. The default selection keeps the control unless the mean absolute width error improves by more than 0.1 px and no validation view regresses by more than 0.1 px. Cameras are weighted equally. Inspect per-view relative error when photo scales differ. Selection consumes the validation images. Freeze the winner and test a fresh photograph before reporting independent accuracy. Glass colour, survey accuracy and interiors require separate evidence.

## Light, inspect and deliver

Set `optics.atmosphere` to `true` for the [district lighting and Cycles probe workflow](atmosphere.md). The optional `optics` in [the look file](../examples/optics.json) controls sun elevation in degrees (1–60), exposure in EV (−2 to 2), contact darkening (0–1), bloom (0–0.5) and a relative temperature shift (−0.4 to 0.4). Use matched exposures to compare appearance. Screen-space effects depend on depth and resolution. Verify the offline HTML on the target device.

For an optional 16:9 still, choose an unobstructed camera. Use Chrome with local playwright-core and Blender with Cycles. Set DEPS to the directory containing playwright-core. Run from this package directory. Replace 0 with a comma-separated list of camera indices as needed.

```sh
node tools/capture-dusk.mjs close stills all 3840 2160
PLATE=1 node tools/capture-dusk.mjs close plates 0 1920 1080
blender --background --factory-startup --disable-autoexec --python-exit-code 7 --python tools/trace-structure.py -- close rays 0 1920 14 -0.07 cpu
node tools/finish-trace.mjs close plates rays stills-traced
```

The foreground is a Cycles render of the exported landmark. The background is WebGL. This combination has no depth test against foreground streets, trees or intervening buildings. Inspect registration and silhouettes, reject occluded shots and retain passes.json. Use the real-time viewer for camera motion unless every frame has been separately traced and verified.
