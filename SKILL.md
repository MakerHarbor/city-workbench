---
name: city-workbench
description: Build offline 3D districts from GeoJSON and GLB. Use for towers, stadiums, waterfronts, streets, transit routes, camera planning, photo matching, geometry checks, mesh simplification and multi-layer scene assembly.
---

# City Workbench

Run the Node.js 20+ CLI from the directory containing `SKILL.md`. Resolve bundled files from that directory. Use absolute paths for project inputs and a fresh output directory in the user’s workspace. The core build runs offline with no package install.

## Choose a workflow

| Request | Command | Guide |
| --- | --- | --- |
| Explore a block, place a GLB or check heights | `build` → `verify` | [Input format](docs/format.md) |
| Check roads and buildings before rendering | `spatial` | [Spatial review](docs/spatial.md) |
| Render a skyline or waterfront | `dusk` → `verify-dusk` | [Dusk scene](docs/dusk.md) |
| Export a landmark at three levels of detail | `lod` → `verify-lod` | [LOD export](docs/lod.md) |
| Check a site, render the district and export the meshes together | `pipeline` → `verify-pipeline` | [Pipeline](docs/pipeline.md) |

## Run a demo

For a quick block, run `node city.mjs demo --out <dir>`. Add `--landmark examples/arch.glb --place 36,-56,17` to place the pavilion. Verify the build with `node city.mjs verify --out <dir> --strict`.

For Harbor Point, use the bundled inputs below. Replace `<dir>` with the requested output path.

```sh
node city.mjs pipeline examples/waterfront.geojson --look examples/waterfront.json --land examples/waterfront-land.geojson --structures examples/waterfront-structures.json --out <dir> --strict
node city.mjs verify-pipeline --out <dir> --strict
```

Open `district/dusk.html` to inspect the [tower layers](docs/inspection.md) and `lod/lod.html` to [compare meshes](docs/lod-view.md).

## Build a site

1. Check coordinates, units and stable feature IDs. Use [building polygons and road lines](docs/format.md). For planar metres set `coordinates` to `local-m`. Save edits in a copy.
2. Run `node city.mjs build <site.geojson> --out <dir> --strict`. To place a static model, add `--landmark <file.glb> --place east,north,width` in metres. Compare alternatives with `node tools/compare.mjs a.glb b.glb`.
3. Check `report.json` for skipped features, warnings and IDs with missing heights. Keep unknown heights unset unless an estimate is requested. For a preview, `--assume-height <metres>` adds a fallback.
4. Run the matching verification command. For an interactive review, open the HTML locally and check the overview, a close view and the controls.
5. Return the viewer, GLB and report paths. Mention assumptions or unresolved features that affect the result.

A strict check can exit with code 2 and still produce a report. Review the flagged IDs. Exit 1 indicates a failed command.

## Refine the model

- **Landmarks.** Use [tower and stadium recipes](docs/structures.md) for tapered towers and connected shells. Fix measured dimensions before fitting the outline. Use `profile` to trace visible edges and `check-profile` to compare two models from a separate camera. Keep camera parameters and sample rows identical between versions.
- **Photographs and video.** Follow [camera recovery](docs/multiview.md) for a photo pair or a moving camera. Reserve independent control points. For [height fitting](docs/photo-fit.md), keep scale, model units and measured site dimensions distinct.
- **Camera placement.** Use [clear views](docs/clear-view.md) for blocked landmarks and [clearance checks](references/view-clearance.md) for sightlines, walking or flying routes. Keep the original poses for comparison.
- **Detail.** Use [camera priorities](docs/focus.md) to set a geometry budget. For close views inspect [facades](docs/facade-upgrade.md), [street detail](docs/close-street.md), [vehicles](docs/vehicles.md) and [foliage](docs/foliage.md). For a continuous region or a transit journey use [visitor routes](docs/visitor-transit.md).
- **Lighting.** Match the viewpoint before changing [atmosphere](docs/atmosphere.md), [water reflections](docs/environment-upgrade.md) or [colour](docs/match-look.md). Use [surface comparisons](docs/surface-check.md) at the same exposure and resolution.

## Assemble and review

For parallel scene work, use the [crew plan](references/crew.md). Assign object IDs and write scopes, then run `node lib/crew-cli.mjs validate plan.json`. Assemble layers in dependency order and check [boundaries, intersections and lighting](references/layer-review.md).

For sequences, plan the [render budget](docs/render-budget.md) and check [continuity and frame order](docs/render-review.md). Before browser automation, run `node tools/check-game-browser.mjs` and `node --test test/game-browser.test.mjs`. Use the verified headless launcher. If isolation fails, stop browser checks and use the offline tests.

Keep project inputs local and retain the [notices](docs/third-party.md) required for exported assets.
