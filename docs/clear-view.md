# Find a clearer camera

If a foreground building hides the subject in a [dusk scene](dusk.md), give the camera planner the local-metre district, its camera file and the subject IDs. The following checks the first camera of the fictional waterfront. Use a new output folder.

```sh
node tools/clear-view.mjs examples/waterfront.geojson examples/waterfront.json \
  --shot 0 --ids beacon --out checked-view
```

Use a zero-based `--shot` and comma-separated `--ids` for up to 24 buildings that belong together. If the scene intentionally fills unknown heights for a preview, pass the same `--assume-height` in metres. Otherwise those buildings may be absent from the check. Review the height counts and exclusions in `report.json`.

Open `report.json` to see the original camera, the proposed camera and the IDs that first block the sampled rays. Use the new `cameras.json` as the value of `--look` for another dusk build. The planner never modifies the district, the original camera file, the target point, the field of view or the other cameras.

The planner tests 24 positions evenly spaced around each outer perimeter at 10 heights within the supplied vertical interval. It checks intervening building envelopes, including footprint holes and elevated structures. A ray counts as clear only when its sample lies inside the shot and no other building blocks it. Buildings within the target group can overlap each other. These fractions measure external obstruction of sampled points. They do not describe visible screen area or photographic accuracy. The test excludes trees, terrain, props, generated surface detail and separate background layers.

The first whole-metre upward step with at least 90% clear across all targets and at least 80% on each target is proposed. Each individual clear count must hold or improve, with no increase in total off-screen samples. The default limit is 150 metres. Set `--max-lift 30` to constrain the search to a lower elevation. An already clear view or a declined search retains every camera. Confirm the proposed angle in the rendered scene, especially if landmarks use custom geometry or the horizon changes. Keep benchmark cameras fixed for comparisons, then inspect proposed camera changes separately.
