"""Offline comparisons using synthetic RGB rows. All image bytes stay in memory."""
import contextlib
import io
import json
import math
from pathlib import Path
import runpy
import shutil
import struct
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zlib

api = runpy.run_path(str(Path(__file__).with_name("surface-check.py")))
compare = api["compare_images"]


def png(rows, channels=3):
    def chunk(tag, data):
        return struct.pack(">I", len(data))+tag+data+struct.pack(">I", zlib.crc32(tag+data))
    header = struct.pack(">2I5B", len(rows[0])//channels, len(rows), 8, 6 if channels == 4 else 2, 0, 0, 0)
    pixels = b"".join(b"\0"+bytes(row) for row in rows)
    return b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR", header)+chunk(b"IDAT", zlib.compress(pixels))+chunk(b"IEND", b"")


class Check(unittest.TestCase):
    def setUp(self):
        a, b = "input image.png", "candidate.png"
        self.files = {Path(a): png([[0]*18]*6),
                      Path(b): png([[0, 128*(i % 2), 0]*6 for i in range(6)])}
        self.command = [a, b, "--reference-size", "6x6", "--render-size", "6x6"]

    def launch(self, *patches):
        args = self.command+[s for p in patches for s in ("--patch", p)]
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
             patch.object(Path, "is_file", lambda p: p in self.files), \
             patch.object(Path, "stat", lambda p: SimpleNamespace(st_size=len(self.files[p]))), \
             patch.object(Path, "read_bytes", lambda p: self.files[p]):
            try:
                api["main"](args)
                code = 0
            except SystemExit as exc:
                code = exc.code
        return SimpleNamespace(returncode=code, stdout=out.getvalue(), stderr=err.getvalue())

    @unittest.skipUnless(shutil.which("ffmpeg"), "PNG decoding requires local FFmpeg")
    def test_horizontal_green_stripes(self):
        result = self.launch("lake:0,0:1,1:4,4", "full:0,0:0,0:6,6")
        self.assertEqual(result.returncode, 0, result.stderr)
        p = json.loads(result.stdout)["patches"]["lake"]
        self.assertIsNone(p["reference"]["texturePercent"])
        self.assertIsNone(p["renderMinusReference"]["directionality"])
        self.assertEqual(p["render"]["directionality"], 1)
        self.assertEqual(p["render"]["columnVariation"], 0)
        self.assertEqual(p["render"]["rowVariation"], 45.7728)
        self.assertEqual(p["renderMinusReference"]["greenExcess"], 64)
        self.assertEqual(p["renderMinusReference"]["contrastP90P10"], 91.5456)
        for box in p["comparison"]["worst"].values():
            self.assertEqual(box["referenceXYWH"], [0, 0, 4, 4])
            self.assertEqual(box["renderXYWH"], [1, 1, 4, 4])
        self.assertIn("exposure_unverified", p["comparison"]["diagnostics"])
        self.assertNotIn("candidate.png", result.stdout)

    def test_reject_ambiguous_or_invalid_input(self):
        good = "office:0,0:0,0:3,3"
        for args in [(good, good), ("p:0,0:1,1:6,6",), ("p:1,1:1,1:2,3",), ("invalid",)]:
            self.assertEqual(self.launch(*args).returncode, 2)
        self.command[0] = "https://example.invalid/image.png"
        self.assertEqual(self.launch(good).returncode, 2)

    @unittest.skipUnless(shutil.which("ffmpeg"), "PNG decoding requires local FFmpeg")
    def test_native_png_bytes_and_alpha(self):
        rgb = png([[10, 20, 30]*3]*2)
        rgba = png([[10, 20, 30, 255]*3]*2, 4)
        result = compare(rgb, rgba)
        self.assertTrue(result["identical"])
        self.assertEqual(result["size"], [3, 2])
        with self.assertRaisesRegex(ValueError, "transparency"):
            compare(rgb, png([[10, 20, 30, 254]*3]*2, 4))
        with self.assertRaisesRegex(ValueError, "Equal pixel dimensions"):
            compare(rgb, png([[10, 20, 30]*3]*3))


class Metrics(unittest.TestCase):
    def test_ciede2000_reference_pairs(self):
        # Sharma, Wu and Dalal (2005), DOI 10.1002/col.20070. Include the
        # neutral and exactly opposite hue boundary, in both argument orders.
        for a, b, target in [
            ((50, 2.6772, -79.7751), (50, 0, -82.7485), 2.0425),
            ((50, 3.1571, -77.2803), (50, 0, -82.7485), 2.8615),
            ((50, 0, 0), (50, -1, 2), 2.3669),
            ((50, 2.49, -.001), (50, -2.49, .001), 7.1792),
            ((50, 2.49, -.001), (50, -2.49, .0011), 7.2195),
            ((50, 2.5, 0), (73, 25, -18), 27.1492),
        ]:
            for left, right in ((a, b), (b, a)):
                self.assertAlmostEqual(api["delta_e00"](left, right), target, places=4)

    def test_opaque_identical_and_camera_diagnostics(self):
        a = [[(212, 118, 64)]*14 for _ in range(13)]
        b = (14, 13, bytes([212, 118, 64, 255])*182)
        result = compare(a, b)
        self.assertEqual(result["ssim"], 1.)
        self.assertEqual(result["deltaE00"], dict(median=0, p95=0, mean=0))
        self.assertEqual(result["diagnostics"], ["camera_unverified", "exposure_unverified"])
        self.assertEqual(compare(a, b, camera_verified=True, exposure_verified=True)["diagnostics"], [])
        self.assertEqual(compare(a, b, exposure_verified=True)["diagnostics"], ["camera_unverified"])

    def test_unmatched_or_invalid_pixels(self):
        a = [[(0, 0, 0)]]
        for b in ([], [[5]], None, [[(0, 0, 0)]*2], [[(256, 0, 0)]], [[(1., 0., 0.)]],
                  [[(0, 0, 0, 127)]], (1, 2, b""), b"invalid", (0, 1, b"")):
            with self.assertRaises(ValueError):
                compare(a, b)
        with self.assertRaises(ValueError):
            compare(a, a, exposure_verified="true")

    def test_tiny_images_keep_luminance_and_linear_percentiles(self):
        for w, h in ((1, 1), (2, 2), (3, 8), (11, 11)):
            result = compare((w, h, bytes(3*w*h)), (w, h, bytes([255])*(3*w*h)))
            self.assertEqual(result["method"]["window"], [min(w,h)]*2)
            self.assertAlmostEqual(result["ssim"], .0001/1.0001, places=12)
            self.assertAlmostEqual(result["deltaE00"]["median"], 100, places=4)
            self.assertEqual("reduced_window" in result["diagnostics"], min(w,h) < 11)
        black, white = (0,0,0), (255,255,255)
        two = compare([[black, black]], [[black, white]])["deltaE00"]
        self.assertAlmostEqual(two["median"], 50, places=4)
        self.assertAlmostEqual(two["p95"], 95, places=4)

    def test_small_texture_change_is_located_despite_zero_p95(self):
        a = [[(128,128,128)]*96 for _ in range(72)]
        b = [row[:] for row in a]
        for y in range(22,33):
            for x in range(47,58):
                b[y][x] = (255*((x+y)%2),)*3
        result = compare(a, b)
        self.assertLess(result["ssim"], .98)
        self.assertEqual(result["deltaE00"]["p95"], 0)
        self.assertGreater(result["deltaE00"]["mean"], 0)
        self.assertLess(result["worst"]["ssim"]["value"], .01)
        self.assertGreater(result["worst"]["deltaE00"]["mean"], 30)
        for region in result["worst"].values():
            self.assertEqual(region["xywh"], [47, 22, 11, 11])

    def test_inverse_texture_ssim_matches_population_formula(self):
        # At a two-pixel square the Gaussian is uniform. Both binary
        # checkerboards have mean 0.5, variance 0.25, covariance -0.25.
        dark, bright = (0,0,0), (255,255,255)
        a = [[dark, bright], [bright, dark]]
        self.assertAlmostEqual(compare(a, a[::-1])["ssim"], (-.5+.0009)/(.5+.0009))

    def test_ssim_gaussian_and_colour_primaries(self):
        # One white impulse in the centre of the only valid 11 x 11 window.
        a = [[(0,0,0)]*11 for _ in range(11)]
        b = [row[:] for row in a]
        b[5][5] = (255,255,255)
        p = 1/sum(math.exp(-(x*x+y*y)/(2*1.5**2)) for x in range(-5,6) for y in range(-5,6))
        expected = (.0001/(p*p+.0001))*(.0009/(p-p*p+.0009))
        self.assertAlmostEqual(compare(a, b)["ssim"], expected, places=12)
        value = compare([[(255,0,0)]], [[(0,255,0)]])["deltaE00"]["mean"]
        self.assertAlmostEqual(value, 86.6082, places=3)

    def test_texture_crossing_processing_stripes(self):
        w, h = 640, 128
        a = bytearray([128])*(w*h*3)
        b = a.copy()
        for y in range(46,57):
            for x in range(205,216):
                i = (y*w+x)*3
                b[i:i+3] = bytes([255*((x+y)%2)])*3
        result = compare((w,h,a), (w,h,b))
        for region in result["worst"].values():
            self.assertEqual(region["xywh"], [205, 46, 11, 11])
        self.assertAlmostEqual(result["deltaE00"]["mean"]*w*h/121,
                               result["worst"]["deltaE00"]["mean"], places=10)

    @unittest.skipIf(api["np"] is None, "Optional NumPy unavailable")
    def test_vector_and_scalar_agree(self):
        np = api["np"]
        rng = np.random.default_rng(44)
        a, b = rng.integers(0, 256, (2, 31, 47, 4), dtype=np.uint8)
        a[:,:,3] = b[:,:,3] = 255
        vector = compare(a, b[:,::-1])
        with patch.dict(compare.__globals__, np=None):
            scalar = compare(a, b[:,::-1])
        self.assertAlmostEqual(scalar["ssim"], vector["ssim"], places=12)
        for key, value in scalar["deltaE00"].items():
            self.assertAlmostEqual(value, vector["deltaE00"][key], places=10)
        for k in ("ssim", "deltaE00"):
            self.assertEqual(scalar["worst"][k]["xywh"], vector["worst"][k]["xywh"])
        with self.assertRaises(ValueError):
            compare(a, a.astype(np.float32))


if __name__ == "__main__":
    unittest.main()
