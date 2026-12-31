# Inspect the tower without changing the camera

Run `npm run waterfront` from the package root or use these direct commands.

```sh
node city.mjs dusk examples/waterfront.geojson --look examples/waterfront.json --land examples/waterfront-land.geojson --structures examples/waterfront-structures.json --strict --out dist-waterfront
node city.mjs verify-dusk --strict --out dist-waterfront
```

Open `dist-waterfront/dusk.html` locally. The fictional **Harbor Point** district contains 90 buildings, 24 road lines, 16 green spaces and one water polygon. Its 226 m tower replaces one envelope. The export `landmarks.glb` contains only the tower. All dimensions are synthetic.

1. Choose **Crown** in the corner menu. Choose **Show structural frame**, then return to the finished surfaces. Structural members are tagged by the generator.
2. Choose **Inspect landmark layers**. Move the slider to compare the selected pass on the left with the final material on the right. Orbit or change views. Try **Curtain wall** to inspect the floor spacing. **Final look** or Escape exits the comparison.
3. Use **Reverse angle** to find mistakes the original camera conceals. Check the base, backside, reflection and any wall intersections. This example has a bounded ground plane and no distant terrain. Verify dimensions against independent references for a real building.

| Pass | How to read it |
| --- | --- |
| Topology | Indexed or unindexed triangles from the actual generated surface, with solid depth occlusion. Internal surfaces may be hidden. |
| View normals | Interpolated mesh normals expressed in camera space. The colours rotate with the view. There is no baked normal texture. |
| Material IDs | Distinct colours assigned to generated surface names, independent of the final glass and lighting. |
| Base roughness | Darker is smoother. The value is the scalar before the shader adds procedural variation. Display colour passes through the scene optics. |
| Final look | Restores the original materials including transparency and reflections. |

The inspector targets landmarks generated via `--structures`. It leaves the surrounding district and reflections in the final look. Diagnostic surfaces are opaque. The overlay needs an extra render and a canvas while active. No diagnostic geometry is exported. There are no UV charts, packed ORM maps or distance-switched LOD meshes in this pipeline.

## Reproducible capture

After the viewer loads, call `window.duskView.go(1)` and then `window.duskView.inspectLayer('slots', 0.5)`. The second argument is the fraction of the viewport covered by the diagnostic. Valid modes are `wire`, `normals`, `slots`, `roughness` and `final`. Use `inspect()` to record the camera and layer. The returned draw count describes the final content pass only. To record the split, capture the entire page including its overlay. The `?clean&print` query hides the interactive panels and retains any credit.

For a local browser check, with Chrome and playwright-core installed, run `node tools/check-inspection.mjs dist-waterfront inspection`. Set DEPS to the directory that contains playwright-core if needed. This test is for the Harbor Point fixture. It checks five distinct output images, a narrow viewport, keyboard control, an alternate view, offline requests, WebGL errors and byte-identical return to the original camera output. Do not distribute the generated inspection folder as source.
