# Compare landmark geometry

Generate [three detail levels](lod.md) from the same footprint and recipe. Use a fresh directory.

```sh
node city.mjs lod examples/waterfront.geojson --land examples/waterfront-land.geojson --structures examples/waterfront-structures.json --out tower-lods
node city.mjs verify-lod --out tower-lods
```

Open `tower-lods/lod.html` in a modern WebGL2 browser from a local file, localhost or HTTPS. All geometry, scripts and lighting are embedded. The page decompresses each of the three GLBs and checks its SHA-256 against the embedded record before displaying it. Keep required credit text visible when sharing a capture.

- **Compare** draws all three meshes with one camera, target, field of view and studio lighting rig. Drag to orbit. Scroll or pinch to zoom. The backgrounds and reflections are synthetic. Use the district viewer for the streets, water and more complex lighting.
- **LOD 0 / 1 / 2** isolates one export at a time. **Wire** shows the actual triangles. **Reset** returns to a solid three-panel view.
- **Auto** draws one level according to the ratio of camera distance to a fitted full-viewport reference distance. Below 1.6 the viewer selects LOD 0, from 1.6 to below 3.4 it selects LOD 1, then LOD 2. The scale depends on the bounds and viewport, so zoom out to test transitions. The entire exported set switches together. All three levels remain resident. This is a review viewer, with no spatial streaming or per-building culling policy for the district scene.

## Repeatable measurements

Click **Measure** and keep the tab visible and the viewport unchanged. For a local capture with Chrome and playwright-core, run the following. If necessary, set `DEPS` to the directory that contains playwright-core. Use a new output directory.

```sh
node tools/measure-lod.mjs tower-lods tower-measurements 1280 720
```

The command runs headless Chrome offline at device pixel ratio 1. It saves a labelled and a clean comparison, an individual image per level, and `telemetry.json` with the input HTML digest, GLB digests, browser version, viewport, camera poses and timing samples. It also exercises the three automatic distance ranges.

- **triangles** counts exported geometry. **drawnTriangles** and **calls** come from the renderer at the initial angle of an isolated orbit. They can depend on visibility and material passes. **bytes** measures each GLB before HTML compression. Displayed MB use 1,000,000 bytes.
- Each level receives two full-viewport orbits in the order 0, 1, 2, 2, 1, 0. Each orbit uses 16 warmup frames and 48 measured intervals. The camera turns through 360° at the same size for every level. Towers use 12° elevation and low, wide structures use 31°.
- **frameMs** measures wall time between successive requestAnimationFrame callbacks. **submitMs** measures synchronous main-thread work around view selection and WebGL submission, including any driver waits. Timer resolution may round very small submissions to zero. Median and nearest-rank p95 use 96 samples per level. Raw values are retained.
- Neither quantity measures GPU execution time. No cold loading, disk reads or shader startup is included in the steady-state benchmark. Display refresh, concurrent activity and browser scheduling can dominate. Fewer triangles may yield the same frame interval. Do not extrapolate these results to a whole city, a phone or a different GPU.

## Capture API

Append `?clean&print` for a device pixel ratio of 1 and no controls. The credit remains visible. Wait for `window.lodView` or `window.lodError`. Use `lodView.set('compare', 28, 12, 1)` to set a pose. Arguments are mode, azimuth and elevation in degrees, then zoom relative to the fitted camera. Other modes are the numbers 0, 1 and 2 or the string `'auto'`. Use `setWire(true)` for a wireframe. `inspect()` reports actual camera coordinates, selected levels and WebGL status. `await lodView.measure()` runs the isolated test and restores the previous pose.
