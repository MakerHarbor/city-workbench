# Review a district and export three meshes

Start with a prompt that names the inputs, subject and desired checks. An agent translates the request into CLI arguments. The CLI consumes local files. It does not geocode the prompt or call a model.

> Build the bundled Harbor Point waterfront. Flag overlapping buildings and roads. Export the landmark at three levels of detail. Verify the run and show me the comparison.

In the extracted package, run `npm run pipeline` once with Node 20 or later. Open `dist-pipeline/district/dusk.html` for the scene and `dist-pipeline/lod/lod.html` for the same landmark at three resolutions. The sample is fictional. To repeat the run or use another location, give the pipeline a fresh directory.

```sh
node city.mjs pipeline examples/waterfront.geojson \
  --look examples/waterfront.json --land examples/waterfront-land.geojson \
  --structures examples/waterfront-structures.json --out harbor-review
node city.mjs verify-pipeline --out harbor-review --strict
```

## Using project data

Provide a [district](format.md) and a [structure recipe](structures.md) tied to stable feature IDs. A supported recipe generates the geometry. You can supply [dusk layers](dusk.md) for land, background, relief and the camera plan. Put visible source attribution in the camera plan's `credit` field and retain any required notices with exports.

- Use `--lod-id east-tower` with `examples/structures.geojson` and `examples/structures.json` to isolate the east tower. The full scene keeps both towers. Without the option the pipeline exports all recipe structures together and checks the full-detail GLB against the scene's landmark file.
- The [spatial review](spatial.md) examines only the primary district source. It tests projected footprints and elevation intervals. It cannot resolve arbitrary mesh intersections or confirm a surveying error. Request a positive `--clearance` in metres to flag narrow gaps. A preview-only `--assume-height` leaves missing source heights unknown in the review.
- `--strict` returns status 2 for a completed run with unresolved findings. Inspect the saved reports before changing source data. Use a separate output folder to evaluate a correction. An invalid command or failed build exits with an error. A partial folder without a completed run report should not be delivered.

## Read the evidence

| Output | What to check |
| --- | --- |
| `spatial.json` | Inspect IDs, coordinates, overlap area, vertical interval and review reason. A podium and its tower may share space intentionally. |
| `district/dusk.html` and `district/dusk.json` | Inspect landmark construction, geometry, lighting and assumed heights. The district draws the detailed landmarks. |
| `lod/lod0.glb`, `lod/lod1.glb`, `lod/lod2.glb` | Compare [three meshes](lod.md) in common coordinates. Keep material, geometry and file-size changes separate. |
| `lod/lod.html` | Orbit, inspect wireframes and switch levels. All three meshes stay in memory. Automatic selection switches the exported set as a unit. |
| `run.json` | Check source hash, selected IDs, counts, stage timings and strict status. Elapsed time covers local processing through export and validation. Agent inference, interactive playback, video production and independent verification are outside the timer. |

`verify-pipeline` checks manifests, hashes, linked summaries and model selection. A consistent set of files can still have `strictPass: false`. For a known failing case and a correction, follow the [assembly yard exercise](spatial.md).

For optional [runtime measurements](lod-view.md), run `node tools/measure-lod.mjs harbor-review/lod harbor-measurements 1280 720` with local Chrome and playwright-core. Match the measured model hashes to the delivered run. Report the device, viewport, frame intervals and CPU submission time separately. A smaller mesh can reduce draw calls without changing display cadence.
