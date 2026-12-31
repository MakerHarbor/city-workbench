# Inspect a waterfront at dusk

Build the fictional Harbor Point example from the project root.

```sh
node city.mjs dusk examples/waterfront.geojson --land examples/waterfront-land.geojson --structures examples/waterfront-structures.json --look examples/waterfront.json --out dist-waterfront --strict
node city.mjs verify-dusk --out dist-waterfront --strict
```

Open `dist-waterfront/dusk.html`. In **Across the bay**, look for broken reflections below the towers and a softer return near the sun. In **Promenade**, compare the leaves in the shade of the towers with the sunlit treetops. Inspect the stone courses at the waterline. Use **Reverse angle** to check the placement of the park and the shoreline from above.

## Apply the same effects elsewhere

Set `optics.atmosphere` to `true` in a copy of your [look file](../examples/waterfront.json). Use a [land layer](../examples/waterfront-land.geojson) in the same local metres as the buildings. Omit the atmosphere flag to use the simpler shading path. See the [layer format](dusk.md) for accepted inputs.

| Input | Runtime behaviour | Limits |
| --- | --- | --- |
| `sea` or `water` polygon | One planar mirror pass. Five long wave directions combine with patches of rougher water. The renderer filters the waves by their projected width and softens glints near the sun. | Wind, water colour and wave periods are estimates. All polygons share one mirror. If a scene mixes sea and inland water, sea level takes priority. |
| `coastline` line | A 2.4 m wide stone bank follows the line, with a dark wet band and spaced lights. Each segment uses six triangles. | Use for a built embankment only. Omit the line on a natural shore. A line alone creates no water. |
| Park polygons and eligible roads | Trees share a single instanced mesh. Canopy shape, gaps and warm light through thin leaves vary with position and sun direction. | Placement and tree species are inferred. Near views still show coarse leaf masses. |
| Building heights | One solar ray per tree samples the 2 m roof grid at scene construction. Leaves below the resulting shadow height receive less direct light. | The ray stops at 230 m or the grid edge. Narrow buildings and distant occluders can be missed. No tree-to-tree shadow tracing is performed. |

The effects belong to the WebGL viewer. The GLB retains its own materials. For repeatable checks, keep the same camera, viewport, exposure and time. Use `window.duskView.set(eye,target,fov,seconds)` to advance the waves. Check one additional angle for stretched reflections and visible gaps. A successful file check verifies package integrity only.
