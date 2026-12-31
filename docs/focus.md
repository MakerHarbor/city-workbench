# From a camera path to a reviewed mesh

A moving camera may see a short podium for longer than a tall tower. Start with inexpensive envelopes. Rank those envelopes across the planned shots, assign scarce work, then check the accepted changes in the finished model.

## Run both examples offline

Use Node 20 or later in the directory containing city.mjs. No extra packages are required.

```sh
node city.mjs demo --focus examples/focus.json --out focused --strict
node city.mjs verify --strict --out focused
node city.mjs build examples/focus-block.geojson --focus examples/focus-photo.json --out roof --strict
node city.mjs verify --strict --out roof
```

The first example limits the work to 12 visible buildings and allows 3,600 additional façade triangles and 384 sky samples. In the second, open `roof/city.html` and orbit the sloped roof. Look for `focus.roofUpdate` equal to `target` and a preserved height of 30 metres in `roof/report.json`. The supplied points are synthetic and demonstrate the coordinate convention. To see the initial envelope, omit `--focus` and choose another output directory.

## Use your own scene

1. Check [the input format](format.md) and keep stable ID strings. Create a copy of [the focus brief](../examples/focus.json). Run `node city.mjs build block.geojson --focus brief.json --strict --out survey`. Read the issues, skipped features and height sources. Underground records are excluded. A feature tagged with underground floors alone can still have a visible exterior.
2. To score a film, add `views` using the [matrix and weight convention](priority-api.md). The default is three orthographic surveys. Supply actual camera matrices for screen time and preserve the delivery aspect ratio. Build twice at different planning resolutions when the cutoff matters. Opaque surfaces, including an imported landmark, can hide candidates. The score measures weighted visible building pixels. It omits human attention, transparency, haze and colour contrast.
3. Inspect `report.focus.ranking` by exact ID. Check `bestView`, `visibleViews`, `share` and `selected`. Compare the last selected building with the next one. Replan after a large change in camera path or geometry.
4. Inspect leading buildings in a suitable photo, if available. Record camera position, projection, controls, separate check points and either targets or roof samples as in [the photo contract](photo-fit.md). Points must be marked first. The CLI does not identify buildings or features from raw image pixels. Use `node city.mjs fit photo.json --strict` to check the observations alone. Record the original image dimensions and keep a reference to the unmodified image outside the shared examples.
5. Copy the observations object into `brief.photo`. First build without `applyPhoto` for review. Set `applyPhoto` to true to apply passing corrections to a fresh output. Coordinates must be flat `local-m`. The source file stays unchanged. The planner reruns after applying updates. Check `initialSelection`, `photoUpdates`, `roofUpdate`, `photo` and the final ranking. With `--strict`, unfulfilled requested corrections are issues and give exit 2. Keep the report for review.
6. Verify the manifest, open the HTML offline and inspect the GLB. For a fitted roof compare the upper envelope of the **actual projected triangles** at reserved image columns against the same columns in the original photo. Record the vertical RMS error and inspection view. A registered profile score can be better than the exported geometry. A second angle is needed to test depth and the far side.

## What changes

Both updates require selection in the first pass and passing camera checks. A height target must be a placeholder inside the original footprint at the expected elevation. Only unknown or assumed values may be filled. The result is marked `photo-estimate`. A roof correction requires a matching ordered outer ring, supplied maximum height and passing roof checks. It cuts the roof and walls together without changing that peak. A single photograph leaves unseen surfaces unverified.

The integrated defaults are 320 × 180, top 20, 8,000 extra façade triangles and 400 baked sky samples. The planner shares triangles by square root of visible pixels and sky samples by visible pixels. The mesh generator spends only on complete details that fit. Base geometry, roof shape, roads and imported models are outside the façade cap. Each selected volume samples its surrounding sky against nearby building boxes within 250 m. The estimated obstruction darkens the lower part of its vertex colours. This approximate bake is shared by HTML and GLB. It omits the landmark and terrain from the sky test.

Compare `detailTriangles` with `modelBudget` and `bakedSamples` with `renderBudget` per selected row. Subtract actual work from each pool to find unused capacity. The planner's `unallocated` counts only units that did not reach a row. Zero budgets allow a visibility-only run. The standalone `node city.mjs plan geometry.json` accepts already transformed triangles and camera matrices and writes the plan to stdout. Both standalone pools default to zero. Other renderers can use their own units if they separately enforce the caps and log actual work. GPU time and token consumption require separate measurements.
