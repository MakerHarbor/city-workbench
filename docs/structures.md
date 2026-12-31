# Structure recipes and independent checks

Run from the toolkit root with Node 20+. These are two explicit shape families. Picking a family, identifying site features, reading published dimensions and placing initial photo guides require judgement. The solver, meshing, replacement, export and width comparison then run offline.

For interior depth, varying roof perforations, glass, optical controls, multiple test views and optional Cycles output, see [close-up review](realism.md).

## Two runnable synthetic sites

```sh
node city.mjs dusk examples/structures.geojson --structures examples/structures.json --out dist-structures --strict
node city.mjs verify-dusk --out dist-structures --strict
node city.mjs dusk examples/arena.geojson --structures examples/arena.json --out dist-arena --strict
node city.mjs verify-dusk --out dist-arena --strict
```

Open either `dusk.html` and choose **Show structural frame**. Return to finished surfaces and orbit past the back. Inspect a grazing angle for gaps. The standalone `landmarks.glb` contains just the tagged structures in metres, with the viewer's indices, vertices, vertex tints and PBR factors. Scene lights, custom glass shading, reflections and reveal belong to the viewer. The visibility planner projects the generated triangles as opaque occluders. Ordinary detail budgets exclude these triangles. The ground and coarse city shading still use simplified envelopes. Print mode adds a light-space shadow map for structural detail.

## Site and measurement contract

- Supply a flat `local-m` core with stable string IDs. GeoJSON is east/north. Mesh coordinates are east/up/south. Put referenced auxiliary polygons in `recipe.features` or `land.landmarks` using the same origin. Keep copies consistent. Only IDs in the core are removed. See [layer rules](dusk.md).
- A recipe has a nonempty `items` array. Each item selects an existing core `id` and a `kind`. Include `sources` with URL and purpose and `estimates` for inferred details. Declare the required visible credit in the look file.
- Do not mix `--structures` with `--extras` or manual `look.replace`. Check the replacement list and per-item bounds in `dusk.json`. Preserve unmatched ordinary buildings. Use custom geometry when the selected family cannot represent the structure.

**Loft.** Start with [two towers](../examples/structures.json). The footprint centroid places the axis. Specify height, occupiedHeight, levels, baseDiameter, maxDiameter, maxLevel and upperDiameter. Use metres and an even number of columns between 12 and 112. Optional faceWidth is in metres, rotation in radians, occupancy in [0,1]. The model assumes a circular section, a single widest band, converging pairs of columns and a taper to a point. Floor spacing and lit rooms are inferred. A height fraction derived from image rows is approximate unless rectified.

**Shell.** Start with [arena geometry](../examples/arena.geojson) and its [recipe](../examples/arena.json). List adjacent roof polygons in parts, including the main id. An inner ring must surround the pitch. A separate annular track has two rings. The long pitch edge establishes local axes. Supply eave, rise, memberWidth, memberDepth, cellEdge and an integer count of branches. Keep coincident seams identically segmented. Optional frames supply structural width, length and depth. A photo opening and the diameters of visible caps are pairs of horizontal pixel positions measured on the same view. Oblique ratios are approximate. The checks object compares span, opening and atriumDiameter to external dimensions without stretching the map. Inspect any large discrepancy and identify the measurement definitions. This is a visual shell without structural analysis.

## From a photograph to a control and a candidate

1. Retain a source record, select independent fitting and checking views and mask obstructions. Build a control with the measured dimensions only. Keep its GLB in a separate directory.
2. Trace rough left and right edges from apex to ground. The optional FFmpeg example decodes the raw, unrotated image. Match guide coordinates to that exact raster. Store width, height, guides as ascending [row,left,right] triples, and fractions in increasing order from ground (0) to tip (1) in controls.json. Set symmetric only for a near-axial subject. Supply source and URL where available.

```sh
ffmpeg -v error -noautorotate -i side.jpg -frames:v 1 -pix_fmt rgb24 -f rawvideo side.rgb
node city.mjs profile controls.json --pixels side.rgb > trace.json
```

3. Inspect extracted sections and contrast, especially near neighbouring structures. Use reliable rows of `profile` and `widthBaseline` from trace.json as the tower item's `photo`. Include its source. Build into another output. The solver limits curvature edits and preserves the peak diameter. Review actual weights and discarded rows in metrics.
4. On the separate reference view, select visible rows in original pixels. Keep both versions on the same camera. Provide `width`, `height`, `owner` (structure ID), `matrix` (column-major WebGL projection times view) and `observations` containing objects with y and widthPx. A helper [profileCamera](../lib/profile-check.mjs) accepts a world-space eye, tip, tipRow, focalPx and dimensions for a zero-roll centred pinhole estimate. Keep all triangles within camera depth.

```sh
node city.mjs check-profile holdout.json --before control/landmarks.glb --after candidate/landmarks.glb > check.json
```

The reader accepts the toolkit's world-space landmark GLBs. It compares the outer projected triangle envelope on each row, rejects missing or clipped sections, and records both model hashes, residuals and counts. Report sample count, mean absolute width errors, regressions and camera assumptions. Test plausible focal length and position changes. Width alone cannot test lateral offset, occlusion by other objects, interior holes, materials or unseen sides. Use independent measurements for those. If a check view guides the next edit, treat it as training data and reserve a fresh view for a new claim.

## Link a scene to an edit

Use one object per new operation. Keep a shot list with frame ranges, place, feature, evidence path, camera, model digest and review status. Pair map layers with the visibility decision, a reference crop with the checked tower and a bare grid with a roof. End on a view where the subjects can be located together. Show only metrics tied to the current geometry. Rebuild the shot and its caption when a model or photo changes.

For deterministic capture, open `dusk.html?clean&print` offline, wait for `window.duskView`, then call `set(eye,target,fov,time,phase)` for every frame or `reveal(phase)` at a fixed pose. Phase runs from 0 for structural members to 1 for the finished scene. Preserve the credit footer when recording canvas output.
