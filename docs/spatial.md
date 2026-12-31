# Check building envelopes before spending detail

Run this check on a local [district source](format.md). It reads a GeoJSON FeatureCollection, writes a JSON report to stdout and leaves the source unchanged. The synthetic [assembly yard](../examples/spatial.geojson) has one deliberate problem, an open courtyard, a shared elevation, an outline with a part and a road.

```sh
node city.mjs spatial examples/spatial.geojson --strict
```

Expect status 2. The hall and annex have a 2 m by 6 m overlap, extending vertically through 6 m. Their source envelopes share 12 m² in plan and 72 m³ of volume. The report gives both IDs, their height intervals and an interior point in projected metres. Check the source of the problem before changing anything.

For this fictional fixture, the intended position of the annex is two metres east. Run the following once from a writable copy of the package root. The exclusive write protects a previous correction.

```sh
node --input-type=module <<'JS'
import {readFileSync,writeFileSync} from 'node:fs'
const data=JSON.parse(readFileSync('examples/spatial.geojson'))
const annex=data.features.find(f=>f.id==='annex')
for(const p of annex.geometry.coordinates[0])p[0]+=2
writeFileSync('yard-fixed.geojson',JSON.stringify(data),{flag:'wx'})
JS
node city.mjs spatial yard-fixed.geojson --strict
node city.mjs spatial yard-fixed.geojson --clearance 2
```

The corrected pair shares a wall and passes the default check. With a requested lateral gap of 2 m, the separate podium and gallery have a 1 m gap. The final command reports the gap and returns 0 because strict mode is off. Never move a real building solely to silence a report.

## Reading the report

| Field or finding | Interpretation |
| --- | --- |
| `summary.possiblePairs` | Unique building pairs and building–road pairs in the accepted input. |
| `summary.candidatePairs` | Pairs remaining after bounding-box pruning. Long roads may produce many candidates. |
| `building-overlap` | The triangulated footprints overlap and their modelled vertical intervals intersect. Check duplicate surveys, parent outlines and missing base offsets first. |
| `height-unresolved` | The footprints overlap but a roof height is unavailable. Volume remains null. An isolated height gap appears under `unknownHeights` and does not fail a spatial check. |
| `road-footprint` | At-grade road ribbon intersects a ground-level footprint. `segment` is the zero-based segment with greatest overlap. `segmentOverlapM2` is its individual overlap, avoiding double counting at bends. Confirm width, access, covered passages and grade. |
| `narrow-gap` | A positive wall-to-wall gap below the requested clearance. The default is 0 m. Edge and point contact are allowed even when clearance is enabled. |
| `invalid-input` | An empty or repeated feature identifier, unsupported geometry, invalid ring or inconsistent interval requires review. Missing IDs default to `row-N`. |
| `parts` and `excluded` | Check declared and inferred part associations and any skipped features. These lists do not fail strict mode. |
| `strictPass` | True only when `issues` is empty. With `--strict`, issues return 2. Invocation errors return 1. |

All `at` points use east and north metres. For WGS84 inputs, the report gives the longitude and latitude of the projection centre. Local coordinates use the source origin. Interior witnesses come from one clipped fragment and need not be the centre of the whole overlap. A narrow-gap marker falls halfway between the nearest edges. Distances and areas are rounded to six decimals for deterministic reports, independent of survey accuracy.

## Scope and limits

- A balanced bounds tree prunes pairs in plan. Concave polygons and inner holes are triangulated with the bundled [Three.js](third-party.md) utilities. The checker clips triangles and sums shared area. The area threshold is 0.000001 m², with a vertical contact tolerance of 0.0000001 m. Tiny numerical slivers can still represent survey noise. Review IDs on the original map.
- Height is measured from a common local datum to the top. Units include metres, feet and integer floor counts at 3.2 m per level. `min_height` raises the base. Otherwise `building:min_level` uses the building height divided by `building:levels` where available, or 3.2 m per level. A local terrain grid uses the ordinary build's sampled high edge as the datum. A missing roof height stays unknown, even if a rendering pass assumes a height.
- A `building:part` fully contained in a non-part outline is listed separately. A supplied `building:parent` or `parent` must match that outline's ID. Without an explicit parent the containment is a hypothesis. Part-to-part intersections remain subject to checks. A partial overlap with an outline is reviewed.
- Street ribbons use the input width, then `estimatedWidth`, then 6 m. They use flat ends without join geometry. Covered streets, bridges, tunnels, nonzero road layers and below-ground features are excluded. A positive building base offset excludes ground-level road checks. Vehicle headroom, pavement grade and foundations need separate inspection.
- This is an envelope test on one source. It does not inspect finished triangles, balconies, GLB replacements, the independently supplied land layer or backdrop. The ordinary build may draw building parts differently. Inspect actual geometry and check a reverse camera before deciding a correction.
- Keep each input within 10 km per axis, 12,000 features, 100,000 vertices and 4,000 vertices per feature. Split MultiPolygons into separate IDs. Crop denser districts if candidates or report sizes exceed the guardrails.

For scripting, import `checkSpatial` from [the spatial module](../lib/spatial.mjs) and call `checkSpatial(collection, {clearance: 2})`. Run `node --test test/spatial.test.mjs` for the synthetic cases.
