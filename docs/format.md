# District input and output contract

## What to supply

Use a UTF-8 GeoJSON FeatureCollection (longitude, latitude, WGS84) covering a small block or neighbourhood. The default projection approximates metres around the bounding-box centre, between 85° south and north, without antimeridian handling. Output coordinates are Y-up, X east, Z south. Elevation comes from the optional terrain grid. Altitude in a coordinate tuple is ignored.

| Input | Accepted interpretation |
| --- | --- |
| Feature.id or properties.id | Stable ID. If absent, row index. Repeated IDs after the first are rejected. Split multipolygons first and give the parts distinct IDs. |
| Polygon | Closed building footprint with optional inner rings. Supply building, building:part, kind=building, height or building:levels. Holes must be interior and disjoint. A courtyard example is in [the fixture](../examples/courtyard.geojson). |
| Height | Positive height in metres or a string like 12 m or 30 ft. Otherwise a positive integral building:levels × 3.2 m, then an explicit --assume-height value in metres. No fallback by default. The field category only means supplied by input. |
| LineString | highway or kind=road, optional width in metres. Defaults to 6 m. Split complex lines and treat grade separation separately. |
| Optional local convention | Set top-level coordinates to "local-m" for planar metre coordinates. Set terrain to an object with bounds [west,south,east,north] and a regular heights matrix in metres, rows south to north and columns west to east. Grid edges include the last samples. Terrain covers all vertices. See [example.mjs](../lib/example.mjs). |
| Optional static model | --landmark file.glb --place east,north,width. Numbers are local metres. Use --place=-10,20,8 for negative east. The anchor is the centre of the horizontal bounds at ground level. Scale uniformly to the longer horizontal dimension. |

A flat base is used without a grid. Roads use sampled ribbons and approximate joins. Buildings sit on horizontal supports based on the highest sampled edge. Review steep sites and interior terrain peaks separately. An unknown building appears as a copper-coloured footprint. The mesh generator keeps recorded heights separate from decorative equipment. Facade patterns, roof details and supporting surfaces are visual approximations. Gardens, boats and street trees are authored for the demo alone.

## Inspect the results

- `city.html` is an offline WebGL2 viewer. The scene, viewer and Three.js subset are bundled. Add `?clean=1` to hide controls for screenshots.
- `city.glb` contains static, double-sided vertex-coloured triangle layers in metres. It does not reproduce the viewer's screen-space shadows, water shader or selection interface. Geometry is for visual study and may be open or overlapping.
- `report.json` lists feature IDs, projection origin, height sources, road grades, supports, issues and conversion warnings. Counts refer to accepted features. A building can have multiple parts.
- `manifest.json` stores SHA-256 checksums for the three files. Verification checks these hashes, the GLB header, triangle counts and height totals.
- `--strict` yields 2 for reported issues. Inspect by ID. Missing heights, rejected features, sampled road grades above 20% and supports above 4 m flag review. The last two are triage heuristics. Explicit assumptions and GLB material warnings are recorded separately. Exit 1 indicates a command failure.

## Limits

Work in districts up to 5 km per axis, including margins. Each input supports 20 MiB of JSON, 12,000 features, 100,000 vertices and 4,000 vertices per ring. The output limit is 450,000 triangles. Review shared walls, grade separation and terrain intersections before joining blocks.

Use a static GLB 2.0 scene with a single embedded buffer, triangle primitives and ordinary transforms. The importer averages vertex colours per face. Bake textures and skinning before import and export uncompressed meshes. Inspect the anchor in the viewer.

## Check a collection of GLBs

Run `node tools/check-catalog.mjs models catalog.json` to compare each asset with a local baseline. The catalog contains a `records` array. Each entry supplies a GLB filename (`file`), `sha256`, `triangles` and the expected size of the exported demo scene (`outputBytes`). The check places each model at `36,-56,5` in the demo.
