# Check a façade, treeline or reflection

Use [surface-check.py](../tools/surface-check.py) to compare display pixels at the same scale. It needs Python 3.8+ for arrays and local FFmpeg for PNG or JPEG decoding. NumPy accelerates larger comparisons when available. The standard-library fallback uses the same formulas. Run the examples from the folder containing `SKILL.md`.

## Prepare a fair comparison

1. Match camera position, orientation, projection, field of view, crop and pixel scale. Check the alignment of stationary corners at several depths. Equal image dimensions alone cannot establish registration. For rendered frames, hold the animation time, sampling settings, lighting and overlays fixed.
2. Match exposure, white balance, tone mapping, time of day and haze. Prepare opaque, display-encoded 8-bit sRGB. Convert other profiles upstream. Composite transparent pixels over the same background first. RGBA input requires every alpha value to equal 255. The tool performs no ICC conversion, exposure compensation or automatic alignment.
3. Choose the regions before inspecting the scores. Include a few unchanged controls, a region containing the intended edit and a second camera for validation. Keep original photographs, capture settings and usage rights with the local project.

## Compare local files

The original command accepts local PNG or JPEG files up to 64 MiB each. FFmpeg reads the first frame and scales each image to the requested display size. Preserve aspect ratios and check that a shared feature has the same pixel height on both displays. Prefer downsampling the larger image.

```sh
python3 -B tools/surface-check.py photo.jpg render.png \
  --reference-size 1472x828 --render-size 1280x720 \
  --patch tower:1107,261:512,256:32,76 \
  --patch trees:526,471:176,465:80,8 \
  --patch water:912,668:1114,629:128,56 > review.json
```

Each `--patch` uses `NAME:REFX,REFY:RENDERX,RENDERY:W,H` in the resized displays. Positions start at zero in the top left, with x right and y down. Both crops have the same width and height. Use up to 64 unique patch names, at least 3 pixels per side and at most 262,144 pixels per patch.

The optional `--camera-verified` and `--exposure-verified` flags record independent checks made by the caller for the whole pair. Leave either flag off when uncertain. On Windows, a verified pair of already matched frames could use this one-line command.

```powershell
python -B tools/surface-check.py before.png after.png --reference-size 640x360 --render-size 640x360 --patch street:0,0:0,0:640,360 --camera-verified --exposure-verified
```

The JSON report retains file hashes, dimensions, rectangles and the existing `reference`, `render` and `renderMinusReference` measurements. `patches.street.comparison` adds the metrics described below. Reports contain no file paths or image data.

## Compare images in memory

`compare_images(reference, render, *, camera_verified=False, exposure_verified=False, ffmpeg="ffmpeg")` accepts any combination of these formats.

- A uint8 array shaped `(height, width, 3)` or `(height, width, 4)`, or nested rows of RGB or RGBA integer pixels. Convert OpenCV BGR inputs to RGB and flip bottom-up GPU readbacks to top-down order.
- A tuple `(width, height, packed_bytes)` with three or four bytes per pixel in row-major order and no row padding.
- PNG bytes in memory. Pass `ffmpeg=` with the local executable path if it is absent from PATH. Decoding uses pipes.

The function requires equal dimensions and compares the supplied pixels directly, without resizing. Each input must have at most 16,777,216 pixels. An invalid shape, transparency or size mismatch raises `ValueError`.

This example uses a synthetic pair with identical framing and exposure. It runs without FFmpeg or NumPy and writes no media.

```python
from runpy import run_path

compare = run_path("tools/surface-check.py")["compare_images"]
reference = [[(128, 128, 128)] * 96 for _ in range(72)]
render = [row[:] for row in reference]
for y in range(22, 33):
    for x in range(47, 58):
        render[y][x] = (255 * ((x + y) % 2),) * 3

result = compare(reference, render, camera_verified=True, exposure_verified=True)
assert compare(reference, reference)["identical"]
assert result["deltaE00"]["p95"] == 0
assert result["worst"]["ssim"]["xywh"] == [47, 22, 11, 11]
assert result["worst"]["deltaE00"]["xywh"] == [47, 22, 11, 11]
print(round(result["ssim"], 4), round(result["worst"]["deltaE00"]["mean"], 2))
```

Expected output is `0.9396 36.56`. Only 121 of 6,912 pixels changed, so the 95th percentile stays at zero. Both local measurements identify the checkerboard.

## Compare RGBA frames from Node

Use Node.js 20+ and a trusted Python 3.8+ executable. The synchronous `compareRGBA` function in `lib/surface-bridge.mjs` pipes two frames to the bundled Python `compare_images` implementation and returns its JSON report as an object. No frames are saved. This path needs no image decoder.

The following command compares two identical synthetic frames and prints `true 1 0`. Use `python:'python3'` in the options if that is the local executable name.

```sh
node --input-type=module -e "import {compareRGBA} from './lib/surface-bridge.mjs'; const a=Buffer.alloc(640*360*4,255); const r=compareRGBA(a,Buffer.from(a),{width:640,height:360}); console.log(r.identical,r.ssim,r.deltaE00.mean)"
```

For a renderer that already supplies top-down pixel buffers, call the same entry point directly.

```js
import {compareRGBA} from './lib/surface-bridge.mjs'

const report = compareRGBA(before, after, {
  width, height, cameraVerified: false, exposureVerified: false, python: 'python'
})
console.log(report.diagnostics, report.ssim, report.deltaE00, report.worst)
```

Each input must be a Node `Buffer` containing exactly `width * height * 4` bytes of packed, opaque RGBA8. Use the top-left origin and the same sRGB preparation as for Python. Both APIs accept up to 16,777,216 pixels per frame. The bridge also limits each dimension to 16,384 pixels. Both verification flags default to false and map to Python's `camera_verified` and `exposure_verified`.

The bridge launches `python -I -B`. Select a virtual environment's executable with `python` to use its NumPy installation. Isolated Python ignores `PYTHONPATH`. An unavailable interpreter raises `ERR_SURFACE_PYTHON`. Timeouts, failed comparisons and invalid reports also throw. Record these as missing measurements. Check the skill version in [package.json](../package.json) and record `node --version` and `python -I -B --version` with the same executable used for measurement.

### A single pane can pass the frame checks

Run the synthetic case from `test/surface-bridge.test.mjs` with the following command. Confirm the named test ran. Integration tests report a skip when no supported interpreter is available.

```sh
node --test --test-name-pattern="a single warmer pane" test/surface-bridge.test.mjs
```

The test adds `[8, 4, 1]` to RGB in one 14×16 pane at `[370, 182]` on a textured 640×360 façade. Grain, framing and exposure stay fixed. The edit affects 224 pixels, about 0.097% of the frame.

| Measurement | Synthetic result | What it catches |
| --- | --- | --- |
| Full-frame SSIM | 0.99999434 | Overall luminance structure still clears the example minimum of 0.9999. |
| Full-frame ΔE00 median and P95 | Both 0 | Unchanged pixels dominate both percentiles. P95 stays below the example maximum of 0.15. |
| Full-frame ΔE00 mean | 0.001954 | Averaging the edit across 230,400 pixels dilutes its effect. |
| Worst 11×11 mean ΔE00 | 2.00977 at `[372, 182, 11, 11]` | A window entirely within the pane exceeds the example limit of 0.9. |

The local check flags an edit the two full-frame checks would accept. Both Node and Python return measurements without imposing pass thresholds. The limits above belong to this regression example. Establish review criteria before measuring real captures. Synthetic results test detection and localization only. They provide no evidence of real-world camera, colour or geometric accuracy.

## Read the metrics

| Field in `comparison` or the returned dictionary | Interpretation |
| --- | --- |
| `identical` | Exact equality of the decoded opaque RGB pixels. Equivalent pixels can come from different encoded files. |
| `ssim` | Mean structural similarity over valid windows. Values range from −1 to 1. Higher means closer luminance structure. A colour shift can preserve luminance. |
| `deltaE00.mean`, `.median`, `.p95` | Per-pixel CIEDE2000 colour differences over all pixels, including unchanged ones. Lower means closer colours. Percentiles use linear interpolation. |
| `worst.ssim` | The lowest local SSIM `value` and its rectangle `xywh`. |
| `worst.deltaE00` | The highest unweighted local mean colour difference `mean` and its rectangle `xywh`. |
| `diagnostics` and `callerVerified` | `camera_unverified` and `exposure_unverified` indicate missing caller confirmation. Setting a flag leaves scores unchanged. |

Both metrics slide a square window one pixel at a time, using only complete windows. The side is `min(11, width, height)`. Smaller windows emit `reduced_window`, including the 8-pixel-high tree patch above. A 1×1 window measures luminance agreement only for SSIM. Compare results at the same scale and window size.

SSIM uses encoded sRGB luma `(0.2126 R + 0.7152 G + 0.0722 B) / 255`, Gaussian weights with σ = 1.5 pixels, population covariance, K1 = 0.01 and K2 = 0.03. Colour differences use linearized sRGB converted to CIELAB with D65 white, the 2° observer and unit CIEDE2000 weights.

Rectangles use `[left, top, width, height]` relative to the compared patch. The CLI adds `referenceXYWH` and `renderXYWH` for the full resized displays. The two worst regions can differ. When images are identical the origin rectangle represents a tie.

## Interpret the original patch measurements

| Quantity | Reading |
| --- | --- |
| meanY and contrastP90P10 | Weighted display RGB brightness and the 90th minus 10th percentile. Units are on a 0–255 scale. |
| blueMinusRed and greenExcess | Blue minus red, and green minus the mean of red and blue. Check the glass tint and vegetation under comparable illumination. |
| columnVariation and rowVariation | Population standard deviations of column and row means. Large column differences can suggest bright metal ribs. Dark floor bands can raise row variation. |
| texturePercent | Mean absolute centred second difference at a one-pixel offset, halved and averaged across axes, relative to interior mean brightness. Undefined on a black interior. |
| directionality | Vertical minus horizontal residual divided by their sum. Positive values suggest horizontal features such as wavelets. Undefined when the mean residual is below one display level. |

## Validate the result

Compare an image with itself first. Expect SSIM 1 and zero colour differences. Then inspect both worst regions and unchanged controls. Check sensitivity to a one-pixel shift in each direction and record the original alignment alongside these trials. Repeat from a reserved camera. A photograph used for tuning remains a regression control. Treat unverified pairs as exploratory comparisons. Scores alone cannot establish geometry, physical accuracy or photorealism. See [glass and skyline](facade-upgrade.md) for related diagnostics.

Run `python -B tools/test-surface.py -v` for the [synthetic tests](../tools/test-surface.py). Use `python -B -S tools/test-surface.py -v` in an environment without NumPy on the import path to exercise the fallback. The suite skips PNG decoding tests when FFmpeg is unavailable and skips the NumPy parity test when NumPy is unavailable.
