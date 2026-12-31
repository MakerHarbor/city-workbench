# A dusk district from local data

Run from the directory containing city.mjs with Node 20+ and a WebGL2 browser. No installation or network request is needed to compile or open the scene.

```sh
node city.mjs dusk demo --out dist-dusk --strict
node city.mjs verify-dusk --out dist-dusk --strict
node city.mjs dusk examples/courtyard.geojson --assume-height 9 --out sample-dusk --strict
```

Open `dusk.html` directly. Drag to orbit, right-drag to pan, scroll to zoom, use the arrow keys for views and Home for the first view. The menu collapses after a jump. Add `?clean&print` for a still with the menu hidden, a higher resolution mirror and reflection probes, and required on-screen credit retained. Exports use deterministic time by default. For generated towers and stadiums use [structure recipes](structures.md) in place of static extras. These builds also emit a verified `landmarks.glb`. The four input pools are the core envelopes, optional background, optional land and optional supplied static meshes.

## Choose the right output

- Use `dusk` for an offline lit WebGL scene and camera-specific work allocation. It generates `dusk.html`, `dusk.json` and `dusk-manifest.json` in its own output directory. `verify-dusk` checks file digests. Exit 2 with `--strict` indicates reviewable issues. Exit 1 means the command failed. Hashes cannot assess visual fidelity.
- Use [build with focus](focus.md) for the lightweight GLB and HTML, terrain-aware blocks, checked roof updates and sky baking. Dusk uses its own screen-space shading and façades. It reads the GeoJSON afresh, so keep any separately corrected geometry as an explicit, registered layer. It does not automatically use a GLB or a previous photo report.

## Add data incrementally

```sh
node city.mjs dusk blocks.geojson --look look.json --land land.json --background far.geojson --out evening --strict
node city.mjs verify-dusk --out evening --strict
```

1. Start with [building polygons and roads](format.md). A standalone block may be WGS84. For layered scenes use `coordinates: "local-m"` on every FeatureCollection, with the same east/north metre origin near the subject. Do not mix coordinates. Core spread is limited to 10 km. The fine shadow grid covers ±2,048 m around the origin and procedural vegetation covers ±2 km. The core platform is flat. A site elevation grid needs the ordinary build.
2. Give positive measured heights in metres or feet where possible. A level count converts at 3.2 m per floor. Missing heights are skipped with an issue unless an explicit `--assume-height` is supplied. A field records an input property, which still needs checking against real evidence. Negative or unsupported sizes and conflicting floor tags should be resolved before relying on the scene. The report names filtered roof records and issues separately.
3. A `--background` collection supplies cheaper envelopes. They occlude candidates and receive no focus allocation. Give every building a unique ID. `--land` uses local-m GeoJSON polygons with `properties.kind` of `park`, `forest`, `grass`, `wetland`, `sports`, `water` or `sea`. Use lines for `coastline`, `bridge`, `road` or `path`. Supply closed water polygons with island holes. A coastline alone cannot identify which side is wet. Widths and bridge offsets can be inferred from classes, so verify them before using the result for scale-sensitive analysis.
4. Optional `--relief grid.json` draws a distant elevation grid with integer `rows`, `cols`, row-major `heights` in metres from northwest to southeast, metre spacing `scale`, and local origin in pixel corner coordinates `ox`, `oy`. The first sample is at 0.5, 0.5. `inner`, `blend` and `offset` control where and how distant terrain appears. This is scenery, unsuitable for determining building foundations.
5. Add only separately verified special shapes. `packStatic(root)` in [static-mesh.mjs](../lib/static-mesh.mjs) takes a local, positioned Three.js group of static, untextured MeshStandardMaterial triangles. Save its JSON result and pass `--extras meshes.json`. Set `replace` in the look file to the exact IDs covered. The original envelopes still occlude the planner and height grid. Replacements are outside the detail budget. The mesh layer carries positions, indices, vertex colours and PBR scalars. Recompute normals on load. Complex material graphs, rigging and external textures are outside the format.

## Direct the camera

```json
{
  "sunAzimuth": 278,
  "probe": [0, 0, 130],
  "width": 320,
  "height": 180,
  "top": 20,
  "modelBudget": 120000,
  "renderBudget": 192,
  "cameras": [
    {"name":"Skyline","eye":[405,64,170],"target":[0,68,0],"fov":39,"weight":3},
    {"name":"Roof","eye":[110,132,-81],"target":[0,91,0],"fov":42}
  ]
}
```

Camera vectors use **east, up, south** metres. The probe is **east, south, subject height**. The solar azimuth is clockwise from north in degrees, with a fixed low elevation. The included sunset is illustrative. Camera FOV is vertical in degrees. Weights can represent screen time. Use an aspect ratio matching the delivery. Narrow windows widen the vertical FOV, so judge the planned crop at its target aspect. If no cameras are supplied, three are generated from the highest envelope and district extent. A long shot or moving panorama may need more samples. Check framing with `window.duskView.go(index)`, inspect actual coordinates with `inspect()`, and call `set(eye,target,fov,seconds)` for timed capture. Use the actual camera path when reporting coverage across a film.

The [planner](priority-api.md) ranks visible candidate envelope pixels over those cameras. The detail pool covers **additional** focus triangles. Baseline walls, other layers and optional meshes are separate. The render pool sums the maximum extra height samples per façade pixel for each selected building, capped at 32 apiece. It does not express GPU time. Compare `dusk.json` with `window.duskView.inspect().stats.buildings` for actual use. Check shadow gaps, unsupported shapes, repeated bays, wet edges and an unplanned viewpoint. Renderer colour, inferred rooms, trees and traffic are approximations.

Set `credit` to a visible label and `creditUrl` to an HTTPS source link where needed. Keep a local [source record](third-party.md). Never put private credentials in the look file.

## Optional local still capture

With local Chrome and playwright-core available, set DEPS to the node_modules directory if it is outside the skill.

```sh
node tools/capture-dusk.mjs dist-dusk stills all 1920 1080
```

The capture tool runs offline, checks camera positions, browser and WebGL errors and writes JPEGs and qa.json. Inspect them visually. After modifying renderer sources, maintainers should regenerate the browser module with `node tools/vendor-dusk.cjs` using the pinned development packages and run the tests again.
