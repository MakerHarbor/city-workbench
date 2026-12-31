# Match a scene to a reference photo

Start from a trusted local [dusk build](dusk.md), a comparable photo and an empty **new** output path. Match the view direction, horizon, crop, light and weather first. Use a local Chrome with playwright-core. Set `DEPS` to the folder containing playwright-core if it is outside node_modules.

```sh
node tools/match-look.mjs scene graded shore.jpg 0
```

Open `graded/dusk.html`. When a correction passes, the camera menu has **Original colors** to toggle it while exploring. The calibrated copy keeps the original geometry, attribution and runtime. Only the rendered canvas receives a display transform. The reference is decoded locally for statistics. No photo pixels are placed in the viewer or captures.

Compare `before.png` and `after.png` at the same camera. The 1600 × 900 captures retain the footer. `match.json` contains input hashes, camera poses, proposed and measured results, settings, clipping and the decision. If the proposal fails, the tool delivers the original viewer and marks the reason. Keep the unmodified build for manifest verification. Generate each grade directly from that build.

## Check a second view

Append one or more independent photo and zero-based camera pairs. The first camera defaults to 0 when no extra views are supplied.

```sh
node tools/match-look.mjs scene checked shore.jpg 0 bridge.jpg 1
```

The tool fits a single view, freezes the settings and renders each additional camera with that same grade. It checks for duplicate normalized images. Test references cannot influence acceptance. Read the test rows even if the fitting view improved. A negative improvement indicates greater error. Review `test-1-before.png` and `test-1-after.png` before adopting a grade across views. Keep independent evaluation data separate from any later tuning.

For already rendered images, this command only measures files and prints JSON.

```sh
node tools/match-look.mjs --score bridge.jpg first.png second.png
```

## Understand the measurement

Each opaque photo is cropped centrally to 16:9, trimmed 5% at each edge, then reduced to 240 × 135 display RGB samples. The same operation applies to each render. Use local JPEG or PNG inputs up to 40 MiB each. For each of three equal horizontal bands the tool measures mean brightness, brightness percentiles 10/50/90, red minus blue, green minus average red and blue, and mean channel range. **Error** is the average absolute difference of these 21 values in display levels. Lower values indicate closer tone distributions. Different subjects and lighting can dominate this measurement. It does not measure geometry, registration, detail or photorealism.

The local search tries up to 41 bounded changes in gain, contrast, saturation, warmth and tint, penalizing extreme changes. The final decision uses pixels rendered by Chrome. It requires at least 2% and 0.2 display levels of improvement. Guards reject increased clipping above 0.8 percentage points, substantial band regression, low-information references and excessive contrast loss. The grade persists as an sRGB color matrix in the interactive copy. Embedded geometry and exported GLBs stay unchanged. See [patch measurements](surface-check.md) for localized checks.
