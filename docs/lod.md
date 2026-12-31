# Landmark levels of detail

Generate three independent, indexed GLB 2.0 files from one [structure recipe](structures.md). Coordinates are in metres, X east, Y up, Z south. Import all levels at the same transform. They already contain their district-space positions.

## Build and check

Run from the package root. Each build needs a fresh output directory. The examples are fictional.

```sh
node city.mjs lod examples/waterfront.geojson --structures examples/waterfront-structures.json --land examples/waterfront-land.geojson --out dist-lod
node city.mjs verify-lod --out dist-lod

node city.mjs lod examples/arena.geojson --structures examples/arena.json --out arena-lod
node city.mjs verify-lod --out arena-lod
```

Use `--lod-id east-tower` on the [two-tower example](../examples/structures.json) to export only that landmark. A shell ID selects its entire connected venue. Supply `--credit "attribution text"` for inputs requiring visible credit.

Open `lod.html` in a WebGL2 browser. **Compare** uses a common camera for all three models. **Wire** shows their triangles. Choose **Auto** and zoom to test distance switching. Switch back to a single level to inspect the crown, ground contact or roof opening. The comparison page includes all three files in memory. The ordinary district and dusk viewers continue to use their own detail budgets.

| Output | Tower | Arena |
| --- | --- | --- |
| lod0.glb | Original model with the requested detail setting | Original roof, stands, track and enclosure |
| lod1.glb | Fitted cross sections, storey bands, glazing and simplified paired fins | Same clipped roof grid, flat panel openings, eight stand bands and simplified walls |
| lod2.glb | Sparse rings through the same profile anchors with a closed tip | Solid panels over the same grid, mapped roof openings, two stand bands and perimeter walls |

The tower's footprint centroid, lobby, width anchors, original photo corrections and peak height are computed before reducing detail. The shell keeps the mapped main opening and any other mapped inner rings. Small perforations and seating details are lost at distance. An open-air roof needs a separate check from above. These are surface models for visual review. No watertightness, structural integrity or collision clearance is implied.

## Verify a delivery

Read `lod.json` for owner IDs, bounds, material mesh counts, triangle totals, file sizes and SHA-256 digests. Input digests use the JSON serialization of parsed objects. The standalone verifier checks the three files and viewer against the report, reads the exported GLB owner groups and indexed triangle counts, and checks the ordering of tiers. Preserve the report externally if you need to compare runs.

For the bundled waterfront without a credit string, the 226 m tower has 179,426 / 16,884 / 620 triangles. Only the tower is included. Tests sample seven oblique widths from the generated triangles and cast vertical probes through the arena opening. These sample checks do not bound error for a different recipe, camera or silhouette.

For runtime measurements with Chrome and playwright-core available, run `node tools/measure-lod.mjs dist-lod measurements 1280 720`. Set DEPS to the node_modules directory containing playwright-core if it lives outside this project. Compare camera pose, display dimensions, browser and hardware. Frame intervals and CPU submission times include browser overhead. Neither measures GPU execution time directly. File size and triangle reduction alone cannot establish a frame-rate gain.

## Scope

This path requires local metric footprints and parametric loft or shell recipes. It does not simplify arbitrary imported meshes, bake textures or add a streaming system. The standalone files carry geometry, vertex colours and base materials. The WebGL comparison uses its own lighting. Dusk reflections and post-processing stay in the dusk scene.
