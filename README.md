# City Workbench

Build a 3D district from GeoJSON, inspect it in your browser, and export models as GLB. Use the [agent skill](SKILL.md) or run the Node.js CLI directly.

![The Harbor Point demo at sunset, viewed from across the water](preview/waterfront.jpg)

## Try Harbor Point

With Node.js 20 or later, run this from the repository root. The renderer and example data are included, so the demo works offline without an install.

```sh
npm run pipeline
```

Open either file in a WebGL 2 browser.

- **`dist-pipeline/district/dusk.html`** — Choose **Crown**, then **Inspect landmark layers**. Drag the slider to look under the glass at the tower’s structure and materials.
- **`dist-pipeline/lod/lod.html`** — Rotate three versions of the tower together. Select **Wire** to see the mesh or **Measure** to compare draw calls and frame intervals.

The [pipeline](docs/pipeline.md) also writes a spatial report and three GLBs. Use a fresh output directory for each build.

## Use the skill

Install the repository as a skill from a local checkout.

```sh
npx skills@1.12.2 add . --skill city-workbench --agent codex --copy
```

Start a new session in the project and try this prompt.

> Use $city-workbench to build the Harbor Point waterfront. Check for overlapping buildings and show me the tower at three levels of detail.

## Build your own block

Supply a [GeoJSON file](docs/format.md) with building polygons, stable IDs and height or floor count where available. Coordinates can be local metres or longitude and latitude as described in the input guide.

```sh
node city.mjs build block.geojson --out my-block --strict
node city.mjs verify --out my-block --strict
```

Open `my-block/city.html` to explore the block. Use `city.glb` in a 3D editor and `report.json` to look up individual buildings. If the build exits with status 2, check the report for features to review.

Try `examples/courtyard.geojson` to see how missing heights work. Building `B02` has four floors. `B03` has neither a height nor a floor count, so the viewer shows its footprint.

![A red pavilion imported as a GLB and placed in a neighborhood park](preview/landmark.jpg)

## Explore the tools

| Task | Guide |
| --- | --- |
| Place a GLB, check overlaps or inspect missing geometry | [Inputs and outputs](docs/format.md) · [Spatial checks](docs/spatial.md) |
| Model a tower or stadium and export simpler meshes | [Structures](docs/structures.md) · [Levels of detail](docs/lod.md) |
| Set up a waterfront, glass facades and moving traffic | [Dusk](docs/dusk.md) · [Street detail](docs/street-detail.md) · [Vehicles](docs/vehicles.md) |
| Match photographs or recover cameras from video | [Photo fitting](docs/photo-fit.md) · [Multiview geometry](docs/multiview.md) |
| Check sightlines and choose which buildings to refine | [Camera clearance](references/view-clearance.md) · [Focus](docs/focus.md) |
| Connect visitor routes across districts | [Visitor and transit scenes](docs/visitor-transit.md) |
| Work on separate layers of one scene | [Crew workflow](references/crew.md) · [Assembly](references/layer-review.md) |

## Development

Run `npm test` for the offline suite. See [render checks](docs/render-review.md) for optional browser tests and [packaging](docs/release.md) for the archive build.

[MIT license](LICENSE) · [Third-party notices](docs/third-party.md)
