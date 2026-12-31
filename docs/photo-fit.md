# Check a model against a photograph

Use a known camera location, a level image and a few landmarks whose roof positions you can identify. Mark the same physical points in the photo and the model. Hide a point from the calibration set if you intend to check the result with it.

## Run the check

Save the following synthetic example as `photo.json` in a project directory. Use the path to the installed CLI.

```sh
node city.mjs fit photo.json --strict > result.json
```

```json
{
  "projection": "pinhole",
  "headingRad": 0,
  "camera": [0, 0, 20],
  "width": 1200,
  "height": 800,
  "tolerancePx": 2,
  "controls": [
    {"id":"one",   "point":[100, 60, 42], "pixel":[360,312]},
    {"id":"two",   "point":[100,-30, 54], "pixel":[720,264]},
    {"id":"three", "point":[100,-50, 19], "pixel":[800,404]}
  ],
  "checks": [
    {"id":"held", "point":[100,15,30], "pixel":[540,360]}
  ],
  "targets": [
    {"id":"block-8","point":[100,0,16],"pixel":[600,228],"source":"placeholder"}
  ],
  "roof": {
    "id":"block-2",
    "ring":[[100,25],[100,-25],[120,-25],[120,25]],
    "top":70,
    "samples":[[500,360],[600,290.9091],[683.3333,233.3333]],
    "checks":[[552.381,323.8095],[643.4783,260.8696]]
  }
}
```

The example should return a 63 m suggestion for block 8 and a rising roof ending at 70 m for block 2. Omit the optional roof object when measuring only individual points. Keep the original image, its usage terms and control-point notes with the input for later review.

## Coordinates and camera

- World coordinates are `[east,north,z]` in metres. Place every point, including the camera, on the same vertical datum. Convert absolute elevations to building height by subtracting the local ground level. An assumed camera elevation biases the reconstruction.
- Pixels are `[right,down]` from the original image's top-left. Use a consistent crop and resolution. Give each correspondence its own ID. Use at least three well spread controls and reserve at least one different checkpoint. Avoid duplicated observations, slanted roof edges with ambiguous depth, and points hidden by nearer objects.
- Use `pinhole` for a level rectilinear photograph with known heading in radians clockwise from east. The horizontal coordinate is camera right divided by depth. The vertical coordinate is camera elevation minus point elevation, divided by depth. All landmarks must be in front of the camera.
- Use `equirectangular` (default) for a level angular panorama or a crop of it. The independent variables are clockwise bearing relative to the first anchor and downward elevation angle. Keep the measured section within half a revolution of that anchor. Other projections, lens distortion, camera roll, pitch and stitching drift require preparation or a different camera model.
- The solver fits scale and offset on each axis by least squares from controls only. It assumes the camera location and projection family are known. It does not infer image content or match buildings automatically.

## Read the result

The calibration includes scale in pixels per projected unit and offset in pixels. `deltaPx` is prediction minus observation. Inspect both training and held-out errors. The maximum error must fit the supplied tolerance. The default is 0.5% of the image diagonal with a two-pixel floor. Choose this tolerance from the resolution and landmark uncertainty before assessing a model. Strict mode exits with status 2 on a review result. Malformed or degenerate inputs fail.

A target's current height is its reference elevation. Only an explicit `source` of `placeholder` is eligible for a suggestion. Known and estimated heights remain protected. Mark invisible targets `occluded: true` and leave them out of the calibration. A proposed change also requires a passing calibration, horizontal agreement, an observation inside the controls' and checks' horizontal coverage, a positive sensitivity range and a vertical discrepancy exceeding the guard. The guard is the maximum of the pixel tolerance and twice each set's RMS. The sensitivity range inverts image heights at plus and minus this guard. It excludes survey and lens-system errors. Review a suggestion against a second view before changing the source record. The command writes a report to stdout and leaves the geometry untouched.

## Optional roof profile

Supply the footprint as `[east,north]` pairs, a known roof maximum and ordered roofline picks from the visible left edge to the visible right edge. Hold out other pixel columns in `roof.checks`. The solver registers the observed horizontal endpoints to the projected extremes of the footprint and estimates a cross section along the chord joining those extremes. It preserves the specified top. The output `profile` contains pairs `[q,elevation]`. At a world point, evaluate `q = clamp((east * axis[0] + north * axis[1] - minProjection) / span, 0, 1)` and interpolate adjacent pairs. For Three.js scenes using `[east,up,-north]`, negate the second axis component before evaluating on XZ.

Inspect edge alignment, raw top adjustment and vertical residuals. Flat and fitted profiles use the same registered horizontal coordinates. The roof needs enough apparent width, agreement at both outer edges, and lower RMS on unused samples within tolerance. The scores measure that image's roofline only. The back face, exact depth, physical structure and accuracy in another view remain unknown. Hold a review result out of automatic application.

For integrations, import `fitPhoto(input)` or `fitRoof(input, roof)` from [the module](../lib/photo-fit.mjs). The latter returns the single roof result. Run `node --test test/photo-fit.test.mjs` for synthetic positive and rejection cases.
