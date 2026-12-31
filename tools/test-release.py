"""Packaging tests use synthetic fixtures only. Run with python3 -B."""

import io
import json
from contextlib import redirect_stdout
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import release
from release import LIST, NAME, REQUIRED, check_viewer, collect, digest, pack, read, write_pair


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        project = tempfile.TemporaryDirectory(prefix="release-fixture-")
        self.addCleanup(project.cleanup)
        self.root = Path(project.name).resolve()
        self.files = {name: b"sample" for name in sorted(REQUIRED)}
        self.files.update({"examples/demo.geojson": b"{}", "docs/test.md": b"[demo](../examples/demo.geojson)"})
        pinned = {key: digest(value) for key, value in self.files.items()
                  if key.startswith(("assets/", "examples/", "vendor/"))}
        self.files[LIST] = json.dumps({"source": sorted(self.files.keys() - pinned.keys()), "sha256": pinned}).encode()
        for key, value in self.files.items():
            path = self.root / key
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(value)

    def test_explicit_entries_and_stable_bytes(self):
        blob = pack(collect(self.root))
        for file in (".env", ".scene/events.jsonl", "examples/extra.geojson", "docs/draft.md", "preview/city.jpg"):
            path = self.root / file
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(b"private")
        (self.root / "city.mjs").chmod(0o755)
        self.assertEqual(blob, pack(collect(self.root)))
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            self.assertEqual(archive.namelist(), [f"{NAME}/{file}" for file in sorted(self.files)])
            self.assertIsNone(archive.testzip())

    def test_no_substituted_examples(self):
        (self.root / "examples/demo.geojson").write_bytes(b"private")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            collect(self.root)

    def test_no_missing_license(self):
        (self.root / "LICENSE").unlink()
        with self.assertRaisesRegex(ValueError, "LICENSE"):
            collect(self.root)

    def test_standalone_html_needs_both_notices(self):
        (self.root / "LICENSE").write_bytes(b"main notice")
        (self.root / "vendor/THREE-LICENSE.txt").write_bytes(b"renderer notice")
        viewer = self.root / "demo.html"
        for text in ("main notice", "renderer notice"):
            viewer.write_text(text)
            with self.assertRaisesRegex(ValueError, "LICENSE"):
                check_viewer(self.root, viewer)
        viewer.write_text("main notice\nrenderer notice")
        check_viewer(self.root, viewer)

    def test_no_escape_or_symlink(self):
        for file in ("../other", "/other", "./city.mjs", "docs/../city.mjs", "C:" + "\\other"):
            with self.assertRaises(ValueError):
                read(self.root, file)
        (self.root / "city.mjs").unlink()
        try:
            (self.root / "city.mjs").symlink_to("README.md")
        except OSError as exc:
            if getattr(exc, "winerror", None) != 1314:
                raise
            # Windows may deny file symlinks. A directory junction exercises
            # the same resolved-path guard on a real, linked regular file.
            import _winapi
            (self.root / "city.mjs").write_bytes(self.files["city.mjs"])
            target = self.root / "actual-docs"
            (self.root / "docs").rename(target)
            _winapi.CreateJunction(str(target), str(self.root / "docs"))
            self.assertTrue((self.root / "docs/test.md").is_file())
            self.assertNotEqual((self.root / "docs/test.md").resolve(), self.root / "docs/test.md")
        with self.assertRaisesRegex(ValueError, "linked"):
            collect(self.root)

    def test_broken_link_and_private_path(self):
        for text in ("[missing](docs/missing.md)", "/" + "home/fictional/file"):
            (self.root / "README.md").write_text(text)
            with self.assertRaisesRegex(ValueError, "README.md"):
                collect(self.root)

    def test_private_source_paths(self):
        module = self.root / "lib/view-clearance.mjs"
        for path in ("Z:" + "/work/item", "C:" + r"\Users\sample\item", "\\" * 2 + r"host\share\item",
                     "file:" + "//host/share/item", "file:" + "///volume/private/item",
                     "/" + "Users/sample/item"):
            for text in (path, json.dumps(path)):
                with self.subTest(path=path, escaped=text != path):
                    module.write_text(text)
                    with self.assertRaisesRegex(ValueError, "Machine-specific path in lib/view-clearance"):
                        collect(self.root)

    def test_clearance_module_guide_and_tests_travel_together(self):
        for file in ("lib/view-clearance.mjs", "references/view-clearance.md", "test/view-clearance.test.mjs"):
            manifest = json.loads(self.files[LIST])
            manifest["source"].remove(file)
            (self.root / LIST).write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, "missing requirements"):
                collect(self.root)

    def test_guard_static_check_and_regressions_travel_together(self):
        for name in ("lib/game-browser.cjs", "tools/check-game-browser.mjs",
                     "test/game-browser.test.mjs", "test/game-browser.integration.mjs"):
            manifest = json.loads(self.files[LIST])
            manifest["source"].remove(name)
            (self.root / LIST).write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, "missing requirements"):
                collect(self.root)

    def test_assembly_modules_guides_and_tests_travel_together(self):
        originals = json.loads(self.files[LIST])["source"]
        for path in sorted(release.ASSEMBLY_REQUIRED):
            with self.subTest(path=path):
                manifest = json.loads(self.files[LIST])
                manifest["source"] = [key for key in originals if key != path]
                (self.root / LIST).write_text(json.dumps(manifest))
                with self.assertRaisesRegex(ValueError, "missing requirements"):
                    collect(self.root)

    def test_sources_check_validates_and_stops_before_packaging(self):
        package = {"name": NAME, "version": "1.2.3"}
        (self.root / "package.json").write_text(json.dumps(package))
        sink = io.StringIO()
        with patch.object(release, "ROOT", self.root), patch.object(release, "pack") as build:
            with redirect_stdout(sink):
                release.main(["--check-sources"])
            self.assertEqual(json.loads(sink.getvalue()),
                             {**package, "check": "sources", "files": len(self.files), "saved": False})
            (self.root / "README.md").write_text("[broken](missing.md)")
            with self.assertRaisesRegex(ValueError, "Unpacked link target"):
                release.main(["--check-sources"])
            build.assert_not_called()

    def test_no_overwrite(self):
        write_pair(self.root, "test.zip", b"a")
        with self.assertRaises(FileExistsError):
            write_pair(self.root, "test.zip", b"b")
        self.assertEqual((self.root / "test.zip.sha256").read_text(), f"{digest(b'a')}  test.zip\n")
        self.assertEqual((self.root / "test.zip").read_bytes(), b"a")


if __name__ == "__main__":
    unittest.main()
