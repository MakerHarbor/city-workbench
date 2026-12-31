# Packaging

Use Node.js 20+, npm and Python 3.9+ from the repository root. On Windows use `python` in place of `python3`.

## Check a checkout

```sh
python3 -B tools/release.py --check-sources --tracked
python3 -B tools/test-release.py
python3 -B tools/release.py --check --tracked
```

The first command compares the Git index with [the package manifest](../tools/release-files.json). Omit `--tracked` when working from an extracted archive.

The full check builds the archive twice, compares the bytes and runs the offline tests in an extracted copy. It exercises the block, waterfront and LOD outputs, including a fixture with a known building overlap.

## Create an archive

```sh
python3 -B tools/release.py --out ../release-candidate --tracked
```

Use a new directory. The command writes a versioned ZIP and its SHA-256 checksum. Extract the ZIP to get the `city-workbench` skill directory.

## Maintain the manifest

List new source files explicitly. Pin examples, previews, renderer bundles and other assets by SHA-256. Keep local captures and generated scenes outside the package. See [renderer builds](dusk.md), [browser checks](render-review.md) and [third-party notices](third-party.md).

[CI](../.github/workflows/check.yml) runs the archive checks on Linux and macOS.
