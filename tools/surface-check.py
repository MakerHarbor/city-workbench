"""Compare matched display-scale patches in two local photographs or renders.

Input is opaque, display-encoded sRGB8 in RGB order. Prepare other profiles,
tone mapping and compositing upstream. A correspondence, camera match or
exposure match cannot be inferred from identical dimensions or a high score.
"""
import argparse
from collections import deque
import hashlib
import json
import math
from pathlib import Path
import re
import statistics
import struct
import subprocess

try:
    import numpy as np
except (ImportError, OSError):
    np = None

_PNG = b"\x89PNG\r\n\x1a\n"
_LIMIT = 16777216


def size(text):
    if not re.fullmatch(r"[0-9]{1,4}x[0-9]{1,4}", text):
        raise argparse.ArgumentTypeError("Expected widthxheight")
    w, h = map(int, text.split("x"))
    if min(w, h) < 3 or w * h > 16777216:
        raise argparse.ArgumentTypeError("Display needs 3+ pixels per side, at most 16 Mi pixels")
    return w, h


def patch(text):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}(?::[0-9]{1,4},[0-9]{1,4}){3}", text):
        raise argparse.ArgumentTypeError("Expected name:refX,refY:renderX,renderY:width,height")
    name, *parts = text.split(":")
    ref, target, dims = [tuple(map(int, part.split(","))) for part in parts]
    w, h = dims
    if min(w, h) < 3 or w * h > 262144:
        raise argparse.ArgumentTypeError("Patch needs 3+ pixels per side, at most 262144 pixels")
    return name, ref, target, dims


def _dimensions(w, h):
    if type(w) is not int or type(h) is not int or min(w, h) < 1 or w*h > _LIMIT:
        raise ValueError("Expected positive dimensions of at most 16 Mi pixels")


def _opaque(w, h, raw):
    _dimensions(w, h)
    if len(raw) == w*h*3:
        return w, h, raw
    if len(raw) != w*h*4:
        raise ValueError("Expected packed RGB8 or RGBA8")
    if raw[3::4].count(255) != w*h:
        raise ValueError("Composite transparency over the same background before comparison")
    rgb = bytearray(w*h*3)
    for c in range(3):
        rgb[c::3] = raw[c::4]
    return w, h, bytes(rgb)


def _decode_bytes(data, display=None, ffmpeg="ffmpeg"):
    if len(data) > 64*1024**2:
        raise ValueError("Image exceeds 64 MiB")
    if data.startswith(_PNG) and len(data) >= 33 and data[8:16] == b"\0\0\0\rIHDR":
        native = struct.unpack(">II", data[16:24])
        fmt = "png_pipe"
    elif display is not None and data.startswith(b"\xff\xd8"):
        native, fmt = None, "mjpeg"
    else:
        raise ValueError("Expected PNG bytes or a local PNG/JPEG file")
    w, h = display or native
    _dimensions(w, h)
    # Check source alpha before a user-requested downsample can conceal it.
    if native and native != (w, h) and (data[25] in (4, 6) or b"tRNS" in data):
        _decode_bytes(data, ffmpeg=ffmpeg)
    resize = ["-vf", f"scale={w}:{h}:flags=area"] if display else []
    # No user file paths, URLs, temporary media or shell commands.
    try:
        raw = subprocess.check_output([
            str(ffmpeg), "-v", "error", "-protocol_whitelist", "pipe", "-threads", "1",
            "-max_pixels", "100000000", "-f", fmt, "-i", "pipe:0", "-frames:v", "1",
            *resize, "-pix_fmt", "rgba" if native else "rgb24", "-f", "rawvideo", "pipe:1",
        ], input=data, timeout=45, stderr=subprocess.PIPE)
    except (OSError, subprocess.SubprocessError):
        raise ValueError("Cannot decode image. Check the local FFmpeg executable and input") from None
    if len(raw) != w*h*(4 if native else 3):
        raise ValueError("Unexpected decoded dimensions")
    return _opaque(w, h, raw)


def decode(path, display):
    if not path.is_file() or path.stat().st_size > 64 * 1024**2:
        raise ValueError("Expected a local image no larger than 64 MiB")
    data = path.read_bytes()
    _, _, raw = _decode_bytes(data, display)
    return raw, {"sha256": hashlib.sha256(data).hexdigest(), "display": display}


def _frame(image, ffmpeg):
    if isinstance(image, tuple) and len(image) == 3 and isinstance(image[2], (bytes, bytearray, memoryview)):
        w, h, raw = image
        return _opaque(w, h, bytes(raw))
    if isinstance(image, (bytes, bytearray)) or isinstance(image, memoryview) and image.ndim == 1:
        return _decode_bytes(bytes(image), ffmpeg=ffmpeg)
    if isinstance(image, (tuple, list)):
        if not image or not isinstance(image[0], (tuple, list)) or not image[0]:
            raise ValueError("Expected nonempty pixel rows")
        w, h = len(image[0]), len(image)
        _dimensions(w, h)
        raw = bytearray()
        if not isinstance(image[0][0], (tuple, list, bytes, bytearray)):
            raise ValueError("Expected RGB or RGBA integer pixels")
        channels = len(image[0][0])
        for row in image:
            if not isinstance(row, (tuple, list)) or len(row) != w:
                raise ValueError("Ragged image")
            for p in row:
                if (not isinstance(p, (tuple, list, bytes, bytearray)) or channels not in (3, 4)
                        or len(p) != channels or any(type(c) is not int for c in p)):
                    raise ValueError("Expected RGB or RGBA integer pixels")
                raw.extend(p)
        return _opaque(w, h, bytes(raw))
    try:
        view = memoryview(image)
    except TypeError:
        raise ValueError("Expected RGB(A) pixels or PNG bytes") from None
    if view.format != "B" or view.ndim != 3 or view.shape[2] not in (3, 4):
        raise ValueError("Expected a uint8 H x W x RGB(A) array")
    h, w = view.shape[:2]
    _dimensions(w, h)
    return _opaque(w, h, view.tobytes())


_LINEAR = tuple(v/12.92 if v <= .04045 else ((v+.055)/1.055)**2.4
                for v in (i/255 for i in range(256)))


def _lab(r, g, b, xp=math):
    """Linear sRGB to CIELAB, 2 degree observer, D65 white."""
    def f(t):
        if xp is math:
            return t**(1/3) if t > (6/29)**3 else (841/108)*t + 4/29
        return xp.where(t > (6/29)**3, xp.cbrt(t), (841/108)*t + 4/29)

    x = f((.4124564*r + .3575761*g + .1804375*b)/.95047)
    # Normalize the rounded Y coefficients to keep neutral greys on the D65 axis.
    y = f((.2126729*r + .7151522*g + .0721750*b)/1.0000001)
    z = f((.0193339*r + .1191920*g + .9503041*b)/1.08883)
    return 116*y-16, 500*(x-y), 200*(y-z)


def delta_e00(lab1, lab2, xp=math):
    """CIEDE2000 for two CIELAB triples, kL = kC = kH = 1."""
    choose = (lambda mask, a, b: a if mask else b) if xp is math else xp.where
    atan2 = math.atan2 if xp is math else xp.arctan2
    l1, a1, b1 = lab1
    l2, a2, b2 = lab2

    def chroma_factor(c):
        p = c**7
        return xp.sqrt(p/(p + 25.**7))

    c = (xp.hypot(a1, b1)+xp.hypot(a2, b2))*.5
    adjust = 1.5 - .5*chroma_factor(c)
    a1, a2 = a1*adjust, a2*adjust
    c1, c2 = xp.hypot(a1, b1), xp.hypot(a2, b2)
    h1 = choose(c1 == 0, 0., xp.degrees(atan2(b1, a1)) % 360.)
    h2 = choose(c2 == 0, 0., xp.degrees(atan2(b2, a2)) % 360.)
    neutral = c1*c2 == 0
    difference = h2-h1
    # Account for rounding at the exact 180 degree branch cut.
    crosses_zero = abs(difference) > 180. + 1e-12
    dh = choose(neutral, 0., difference + choose(crosses_zero, choose(difference > 0, -360., 360.), 0.))
    hs = h1+h2
    h = choose(neutral, hs, .5*(hs + choose(crosses_zero, choose(hs < 360, 360., -360.), 0.)))
    c, l = .5*(c1+c2), .5*(l1+l2)
    rad = math.pi/180.
    t = (1 - .17*xp.cos((h-30)*rad) + .24*xp.cos(2*h*rad) +
         .32*xp.cos((3*h+6)*rad) - .20*xp.cos((4*h-63)*rad))
    rt = -2*chroma_factor(c)*xp.sin(60*rad*xp.exp(-((h-275)/25)**2))
    dl = (l2-l1)/(1+.015*(l-50)**2/xp.sqrt(20+(l-50)**2))
    dc = (c2-c1)/(1+.045*c)
    hue = 2*xp.sqrt(c1*c2)*xp.sin(.5*dh*rad)/(1+.015*c*t)
    return xp.sqrt(dl*dl + dc*dc + hue*hue + rt*dc*hue)


def _ssim(ma, mb, aa, bb, ab):
    # Gaussian-weighted population variances and covariance, data range 1.
    c1, c2 = .01**2, .03**2
    term = (2*ma*mb+c1)/(ma*ma+mb*mb+c1)
    return term*(2*(ab-ma*mb)+c2)/((aa-ma*ma)+(bb-mb*mb)+c2)


def _scalar_maps(a, b, w, h, kernel):
    """Separable rolling windows. Only the colour percentiles need every pixel."""
    n = len(kernel)
    strip = deque(maxlen=n)
    total, low, high = 0., math.inf, -math.inf
    errors = []
    for y in range(h):
        cols = []
        for i in range(y*w*3, (y+1)*w*3, 3):
            ra, ga, ba = a[i:i+3]
            rb, gb, bb = b[i:i+3]
            ya = (.2126*ra+.7152*ga+.0722*ba)/255
            yb = (.2126*rb+.7152*gb+.0722*bb)/255
            error = 0. if (ra, ga, ba) == (rb, gb, bb) else delta_e00(
                _lab(_LINEAR[ra], _LINEAR[ga], _LINEAR[ba]),
                _lab(_LINEAR[rb], _LINEAR[gb], _LINEAR[bb]))
            errors.append(error)
            cols.append((ya, yb, ya*ya, yb*yb, ya*yb, error))
        strip.append([_filter(cols[x:x+n], kernel) for x in range(w-n+1)])
        if len(strip) < n:
            continue
        for x, column in enumerate(zip(*strip)):
            *moments, region = _filter(column, kernel)
            score = min(1., max(-1., _ssim(*moments)))
            total += score
            if score < low:
                low, low_xy = score, [x, y-n+1]
            if region > high:
                high, high_xy = region, [x, y-n+1]
    errors.sort()

    def percentile(q):
        pos = (len(errors)-1)*q
        i = int(pos)
        return errors[i] + (pos-i)*(errors[math.ceil(pos)]-errors[i])

    return (total/((h-n+1)*(w-n+1)), statistics.fmean(errors), percentile(.5),
            percentile(.95), low, low_xy, high, high_xy)


def _filter(rows, kernel):
    a = b = aa = bb = ab = error = 0.
    for weight, (x, y, xx, yy, xy, e) in zip(kernel, rows):
        a += weight*x
        b += weight*y
        aa += weight*xx
        bb += weight*yy
        ab += weight*xy
        error += e
    return a, b, aa, bb, ab, error/len(kernel)


def _vector_maps(a, b, w, h, kernel):
    """Same windows and CIEDE2000 math. Stripe processing bounds temporary arrays."""
    n = len(kernel)
    kernel = np.asarray(kernel)
    box = np.full(n, 1./n)
    source = np.frombuffer(a, np.uint8).reshape(h, w, 3)
    target = np.frombuffer(b, np.uint8).reshape(h, w, 3)
    lut = np.asarray(_LINEAR)
    errors = np.empty((h, w), dtype=float)
    step = max(1, 32768//w)

    def lab(image):
        return _lab(*(lut[image[..., c]] for c in range(3)), xp=np)

    def luma(image):
        return (.2126*image[:, :, 0]+.7152*image[:, :, 1]+.0722*image[:, :, 2])/255

    def blur(values, weights=kernel):
        slide = np.lib.stride_tricks.sliding_window_view
        return slide(slide(values, n, axis=1) @ weights, n, axis=0) @ weights

    for y in range(0, h, step):
        sl = slice(y, y+step)
        left, right = source[sl], target[sl]
        # A local edit can leave almost every pixel unchanged. Their exact zero
        # errors still count towards the full-image mean and percentiles.
        changed = np.any(left != right, axis=2)
        count = np.count_nonzero(changed)
        if count < .5*changed.size:
            errors[sl].fill(0.)
            if count:
                errors[sl][changed] = delta_e00(lab(left[changed]), lab(right[changed]), xp=np)
        else:
            errors[sl] = delta_e00(lab(left), lab(right), xp=np)
    total, low, high = 0., math.inf, -math.inf
    for y in range(0, h-n+1, step):
        sl = slice(y, y+step+n-1)
        u, v = luma(source[sl]), luma(target[sl])
        scores = _ssim(blur(u), blur(v), blur(u*u), blur(v*v), blur(u*v))
        np.clip(scores, -1., 1., out=scores)
        total += float(scores.sum())
        regions = blur(errors[sl], box)
        if scores.min() < low:
            j, i = divmod(int(scores.argmin()), scores.shape[1])
            low, low_xy = float(scores[j, i]), [i, y+j]
        if regions.max() > high:
            j, i = divmod(int(regions.argmax()), regions.shape[1])
            high, high_xy = float(regions[j, i]), [i, y+j]
    mean = float(errors.mean())
    median, p95 = np.percentile(errors, [50, 95], overwrite_input=True)
    return (total/((h-n+1)*(w-n+1)), mean, float(median), float(p95), low, low_xy, high, high_xy)


def compare_images(reference, render, *, camera_verified=False, exposure_verified=False, ffmpeg="ffmpeg"):
    """Compare equally sized PNG bytes, uint8 RGB(A) arrays or (w,h,packed bytes).

    No registration, resizing, profile conversion, white balance or exposure
    compensation. Verification flags are caller assertions. Coordinates are
    [left, top, width, height] in the supplied images, relative to pixel (0,0).
    """
    if type(camera_verified) is not bool or type(exposure_verified) is not bool:
        raise ValueError("Verification flags must be boolean")
    w, h, a = _frame(reference, ffmpeg)
    u, v, b = _frame(render, ffmpeg)
    if (w, h) != (u, v):
        raise ValueError("Equal pixel dimensions required. Match the camera and display scale first")
    n = min(w, h, 11)
    identical = a == b
    if identical:
        s, mean, median, p95, low, lo, high, hi = 1., 0., 0., 0., 1., [0, 0], 0., [0, 0]
    else:
        kernel = [math.exp(-.5*((i-(n-1)*.5)/1.5)**2) for i in range(n)]
        norm = sum(kernel)
        fn = _vector_maps if np is not None and hasattr(np.lib.stride_tricks, "sliding_window_view") else _scalar_maps
        s, mean, median, p95, low, lo, high, hi = fn(a, b, w, h, [k/norm for k in kernel])
    diagnostics = []
    if not camera_verified:
        diagnostics.append("camera_unverified")
    if not exposure_verified:
        diagnostics.append("exposure_unverified")
    if n < 11:
        diagnostics.append("reduced_window")
    return {
        "size": [w, h], "identical": identical, "ssim": s,
        "deltaE00": {"mean": mean, "median": median, "p95": p95},
        "worst": {"ssim": {"xywh": [*lo, n, n], "value": low},
                  "deltaE00": {"xywh": [*hi, n, n], "mean": high}},
        "method": {"input": "opaque sRGB8 assumed, no ICC transform",
                   "ssim": "encoded Y' 0.2126/0.7152/0.0722 in [0,1], Gaussian sigma 1.5, population, K1=.01 K2=.03",
                   "deltaE00": "linearized sRGB to CIELAB D65 2 deg, unit weights, linear percentiles",
                   "regions": "valid sliding windows, stride 1, minimum SSIM and maximum mean deltaE00",
                   "window": [n, n], "exposureCompensation": False},
        "callerVerified": {"camera": camera_verified, "exposure": exposure_verified},
        "diagnostics": diagnostics,
    }


def measure(rgb, stride, origin, dims):
    x, y = origin
    w, h = dims
    rows = []
    colour = [0, 0, 0]
    for j in range(y, y+h):
        line = []
        start = 3*(j*stride+x)
        for i in range(start, start+3*w, 3):
            r, g, b = rgb[i:i+3]
            colour[0] += r
            colour[1] += g
            colour[2] += b
            line.append(.2126*r+.7152*g+.0722*b)
        rows.append(line)
    lum = sorted(value for row in rows for value in row)
    n = len(lum)

    def percentile(p):
        pos = (n-1)*p
        i = int(pos)
        return lum[i]+(pos-i)*(lum[i+1]-lum[i])

    # Mean absolute centred second differences on a common interior support.
    dx = dy = total = 0.
    for j in range(1, h-1):
        for i in range(1, w-1):
            mid = rows[j][i]
            dx += abs(2*mid-rows[j][i-1]-rows[j][i+1])*.5
            dy += abs(2*mid-rows[j-1][i]-rows[j+1][i])*.5
            total += mid
    residual = (dx+dy)*.5
    green = colour[1]-(colour[0]+colour[2])*.5
    return {
        "meanY": sum(lum)/n,
        "contrastP90P10": percentile(.9)-percentile(.1),
        "blueMinusRed": (colour[2]-colour[0])/n,
        "greenExcess": green/n,
        "columnVariation": statistics.pstdev(map(statistics.fmean, zip(*rows))),
        "rowVariation": statistics.pstdev(map(statistics.fmean, rows)),
        "texturePercent": 100*residual/total if total else None,
        "directionality": (dy-dx)/(dy+dx) if residual >= (w-2)*(h-2) else None,
    }


def _crop(rgb, stride, origin, dims):
    x, y = origin
    w, h = dims
    pixels = b"".join(rgb[3*(j*stride+x):3*(j*stride+x+w)] for j in range(y, y+h))
    return w, h, pixels


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("reference", type=Path)
    p.add_argument("render", type=Path)
    p.add_argument("--reference-size", required=True, type=size)
    p.add_argument("--render-size", required=True, type=size)
    p.add_argument("--patch", required=True, action="append", type=patch,
                   metavar="NAME:REFX,REFY:RENDERX,RENDERY:W,H")
    p.add_argument("--camera-verified", action="store_true", help="Caller verified the camera and correspondence")
    p.add_argument("--exposure-verified", action="store_true", help="Caller verified exposure and tone mapping")
    args = p.parse_args(argv)
    if len(args.patch) > 64 or len(set(a[0] for a in args.patch)) != len(args.patch):
        p.error("Provide up to 64 uniquely named patches")
    for name, ref, target, dims in args.patch:
        for point, frame in [(ref, args.reference_size), (target, args.render_size)]:
            if any(a+b > limit for a, b, limit in zip(point, dims, frame)):
                p.error("Patch outside display: "+name)
    try:
        a, reference = decode(args.reference, args.reference_size)
        b, render = decode(args.render, args.render_size)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        p.error(str(exc))
    patches = {}
    for name, ref, target, dims in args.patch:
        inputs = measure(a, args.reference_size[0], ref, dims)
        result = measure(b, args.render_size[0], target, dims)
        delta = {k: result[k]-v if v is not None and result[k] is not None else None
                 for k, v in inputs.items()}
        entry = {"referenceROI": [*ref, *dims], "renderROI": [*target, *dims]}
        for kind, values in [("reference", inputs), ("render", result), ("renderMinusReference", delta)]:
            entry[kind] = {k: round(v, 4) if v is not None else None for k, v in values.items()}
        comparison = compare_images(_crop(a, args.reference_size[0], ref, dims),
                                    _crop(b, args.render_size[0], target, dims),
                                    camera_verified=args.camera_verified,
                                    exposure_verified=args.exposure_verified)
        for region in comparison["worst"].values():
            x, y, w, h = region["xywh"]
            region["referenceXYWH"] = [ref[0]+x, ref[1]+y, w, h]
            region["renderXYWH"] = [target[0]+x, target[1]+y, w, h]
        entry["comparison"] = comparison
        patches[name] = entry
    print(json.dumps({"reference": reference, "render": render, "patches": patches}, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
