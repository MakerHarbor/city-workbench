# Reading the glass and skyline

Enable `optics.atmosphere` in the [look file](../examples/optics.json) to use the dusk façade treatment. The [architectural detail example](realism.md) builds two towers with different floor spacing. For a district of ordinary buildings run the following from the package root.

```sh
node city.mjs dusk demo --look examples/optics.json --out glazed --strict
node city.mjs verify-dusk --out glazed --strict
```

Open `glazed/dusk.html`. Orbit past a corner and zoom in until individual window bays are visible. Look for continuous lighting across floors, groups of adjacent rooms with a shared backing, and warm highlights at shallow viewing angles. Compare a broad, sunlit façade with a second face in shadow.

## What changes

- Ordinary buildings use nine façade families, eight glass coatings and eleven opaque panel presets. Building use and material guide the choice. A recognized `building:colour` overrides the panel RGB. Stable per-building seeds fill gaps. Nearby panes share backing and shading while slight curvature varies the reflection across each pane.
- Detailed lofts pass their own lobby height, storey pitch and occupied roof height to the viewer. A floor can span multiple aligned vision panels. The floor's backing varies gradually across the wall. The wider lower zone uses rougher glass. As metal edges and recessed lights become smaller than a pixel, highlight compression limits flicker. Look at the crown, occupied storeys and podium separately.
- Glass and metal properties are visual estimates. Each building's wall colour, use and floor count may also be uncertain. These settings change the WebGL appearance. The exported landmark GLB retains its geometry and base materials. A custom GLB without the generator's floor metadata does not acquire invented storeys.

## Verification

Run `node --test test/facade-upgrade.test.mjs` to check surface packing, inferred finish counts and alignment between the generated window vertices and their floor intervals. Use the [capture tool](atmosphere.md) to check more than one angle. For the example above, with Chrome and playwright-core available, run the following.

```sh
node tools/capture-dusk.mjs glazed glazed-check 0,1,2 1280 720
```

In `glazed-check/qa.json`, the entries under `stats.buildings.cladding` count the regular and distant buildings that entered the batches. They exclude replaced landmarks and include buildings that may be occluded. Panel counts refer to the inferred substrate even when the source overrides the colour. The coating and panel choices share the existing four-byte cladding attribute. The material treatment reuses both reflection probes and the existing height sample budget. Fragment arithmetic has changed, so compare frame times on the intended device.

For a photographic review, freeze the camera, silhouette scale and exposure. Choose unobstructed upper and middle patches. Compare the 90th minus the 10th percentile of display luminance, then inspect the variation of the column and row means separately. A high column variation can indicate bright, narrow ribs. A high row variation can indicate over-dark bands between floors. Recheck from another camera and preserve the original sample rectangles. These measurements diagnose differences in appearance. A reference used for tuning is a regression control.
