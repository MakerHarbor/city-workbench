"""Build and exercise a local source ZIP without npm install or network access."""

import argparse
import base64
import gzip
import hashlib
import io
import json
from pathlib import Path
import posixpath
import re
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
LIST = "tools/release-files.json"
NAME = "city-workbench"
ASSEMBLY_MODULES = ("crew-cli", "crew-plan", "handoff", "layer-review", "lighting-variants", "metric-frame")
ASSEMBLY_REQUIRED = (
    {f"lib/{name}.mjs" for name in ASSEMBLY_MODULES}
    | {f"test/{name}.test.mjs" for name in ASSEMBLY_MODULES}
    | {"references/crew.md", "references/layer-review.md",
       "lib/render-budget.mjs", "lib/render-review.mjs", "lib/visit.mjs"}
)
REQUIRED = {LIST, "package.json", "city.mjs", "SKILL.md", "README.md", "LICENSE",
            "docs/third-party.md", "vendor/THREE-LICENSE.txt", "assets/dusk.hdr",
            "lib/game-browser.cjs", "tools/check-game-browser.mjs",
            "test/game-browser.test.mjs", "test/game-browser.integration.mjs",
            "lib/view-clearance.mjs", "test/view-clearance.test.mjs", "references/view-clearance.md"} | ASSEMBLY_REQUIRED

# Scan unescaped paths as well as backslashes doubled in source strings or JSON.
LOCAL_PATH = re.compile(
    rb"/(?:Users|home|private/tmp)/[^/\r\n]+/"
    rb"|(?<![\w])[A-Za-z]:[/\\]"
    rb"|\\{2,4}[\w.-]+\\"
    rb"|file:/{2}",
    re.IGNORECASE)


def digest(content):
    return hashlib.sha256(content).hexdigest()


def read(root, name):
    path = root / name
    if (not re.fullmatch(r"[a-zA-Z0-9_./-]+", name)
            or set(name.split("/")) & {"", ".", ".."}
            or path.resolve() != path or not path.is_file()):
        raise ValueError(f"Missing, unsafe or linked file: {name}")
    data = path.read_bytes()
    if not data:
        raise ValueError(f"Empty file: {name}")
    return data


def collect(root, tracked=False):
    manifest = json.loads(read(root, LIST))
    pins = manifest["sha256"]
    names = manifest["source"] + list(pins)
    missing = REQUIRED - set(names)
    if missing or len(set(names)) != len(names):
        raise ValueError(f"Duplicate entries or missing requirements: {sorted(missing)}")
    if tracked:
        git = subprocess.check_output(["git", "ls-files", "-z"], cwd=root)
        mismatch = set(git.decode().split("\0")[:-1]) ^ set(names)
        if mismatch:
            raise ValueError(f"Tracked files differ from the allowlist: {sorted(mismatch)}")
    files = {}
    for name in sorted(names):
        data = read(root, name)
        if name.startswith(("vendor/", "assets/", "preview/", "examples/")) or name in pins:
            if pins.get(name) != digest(data):
                raise ValueError(f"Unapproved asset or changed SHA-256: {name}")
        if name.endswith((".md", ".json", ".yaml", ".yml", ".geojson", ".js", ".mjs",
                          ".cjs", ".py", ".txt")) and LOCAL_PATH.search(data):
            raise ValueError(f"Machine-specific path in {name}")
        files[name] = data
    for name, data in files.items():
        if not name.endswith(".md"):
            continue
        for link in re.findall(r"\]\(([^\s)]+)\)", data.decode()):
            if link.startswith(("https://", "http://", "#", "mailto:")):
                continue
            ref = posixpath.normpath(posixpath.join(posixpath.dirname(name), link.split("#")[0]))
            if ref not in files:
                raise ValueError(f"Unpacked link target in {name}: {link}")
    return files


def pack(files):
    # ZIP_STORED avoids any dependency on compressor versions across platforms.
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for name in sorted(files):
            info = zipfile.ZipInfo(f"{NAME}/{name}", (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, files[name])
    return output.getvalue()


def check_viewer(src, viewer):
    html = viewer.read_bytes()
    for notice in ("LICENSE", "vendor/THREE-LICENSE.txt"):
        if (src / notice).read_bytes().strip() not in html:
            raise ValueError(f"Missing {notice} in {viewer.name}")
    return html


def check_pipeline(src, out, result):
    spatial = json.loads((out / "spatial.json").read_bytes())
    if (not result["verified"] or not result["strictPass"] or not spatial["strictPass"]
            or spatial["inputSha256"] != digest((src / "examples/waterfront.geojson").read_bytes())
            or spatial["summary"] != result["spatial"] or spatial["issues"]
            or result["spatial"]["buildings"] != 90 or result["spatial"]["roads"] != 23):
        raise ValueError("Unexpected waterfront spatial check")
    check_viewer(src, out / "district/dusk.html")
    html = check_viewer(src, out / "lod/lod.html")
    payload = re.search(rb'<script type="application/json" id="files">([^<]+)</script>', html)
    if not payload:
        raise ValueError("Missing embedded LOD files")
    embedded = json.loads(payload[1])
    levels = result["levels"]
    if len(embedded) != 3 or len(levels) != 3 or result["selectedIDs"] != ["beacon"]:
        raise ValueError("Expected three waterfront tower levels")
    for i, (record, level) in enumerate(zip(embedded, levels)):
        glb = (out / "lod" / f"lod{i}.glb").read_bytes()
        if (level["level"] != i or record["level"] != i or level["triangles"] < 1
                or record["sha256"] != digest(glb) or level["sha256"] != record["sha256"]
                or record["bytes"] != len(glb) or level["bytes"] != len(glb)
                or gzip.decompress(base64.b64decode(record["data"], validate=True)) != glb):
            raise ValueError(f"Embedded LOD{i} differs from the exported model")
        if i and any(level[k] >= levels[i - 1][k] for k in ("bytes", "triangles")):
            raise ValueError(f"LOD{i} did not reduce file size and triangle count")
    if digest((out / "district/landmarks.glb").read_bytes()) != levels[0]["sha256"]:
        raise ValueError("District landmark differs from LOD0")


def check_spatial_fixture(src, tmp):
    # The pinned hall and annex intentionally overlap. A strict pass is a failure.
    cli = ["node", src / "city.mjs", "spatial", src / "examples/spatial.geojson", "--strict"]
    process = subprocess.run(cli, cwd=tmp, stdout=subprocess.PIPE)
    if process.returncode != 2:
        raise ValueError("Expected the spatial fixture to fail strict review with status 2")
    result = json.loads(process.stdout)
    if result["strictPass"] or len(result["issues"]) != 1:
        raise ValueError("Expected one spatial conflict")
    issue = result["issues"][0]
    if (issue["code"] != "building-overlap" or set(issue["ids"]) != {"hall", "annex"}
            or issue["overlapM2"] != 12 or issue["volumeM3"] != 72):
        raise ValueError("Incorrect hall/annex overlap")


def exercise(blob, version):
    with tempfile.TemporaryDirectory(prefix="city-release-") as tmp:
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            archive.extractall(tmp)
        src = Path(tmp) / NAME
        subprocess.run([shutil.which("npm") or "npm", "test"], cwd=src, check=True)
        examples = src / "examples"
        check_spatial_fixture(src, tmp)
        waterfront = [examples / "waterfront.geojson", "--look", examples / "waterfront.json",
                      "--land", examples / "waterfront-land.geojson",
                      "--structures", examples / "waterfront-structures.json"]
        cases = [
            ("city", ["demo", "--landmark", examples / "arch.glb", "--place", "36,-56,17"], "verify"),
            ("dusk", ["dusk", *waterfront], "verify-dusk"),
            ("pipeline", ["pipeline", *waterfront], "verify-pipeline"),
        ]
        for name, args, verify in cases:
            out = Path(tmp) / name
            for command in (args, [verify]):
                cli = ["node", src / "city.mjs", *command, "--out", out, "--strict"]
                result = json.loads(subprocess.check_output(cli, cwd=tmp))
                if result["engine"].split()[:3] != ["City", "Workbench", version]:
                    raise ValueError(f"{name} version differs from package.json")
                if name == "dusk" and (result["water"] < 1 or result["structureTriangles"] < 1):
                    raise ValueError("Waterfront example lacks water or landmark geometry")
            if name == "pipeline":
                check_pipeline(src, out, result)
            else:
                check_viewer(src, out / f"{name}.html")


def write_pair(directory, filename, blob):
    directory.mkdir(parents=True, exist_ok=True)
    archive = directory / filename
    checksum = directory / (filename + ".sha256")
    if archive.exists() or checksum.exists():
        raise FileExistsError(f"Use an empty destination for {filename}")
    with archive.open("xb") as out:
        out.write(blob)
    with checksum.open("xb") as out:
        out.write(f"{digest(blob)}  {filename}\n".encode())


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    dest = parser.add_mutually_exclusive_group(required=True)
    dest.add_argument("--check-sources", action="store_true", help="validate the source list without building a ZIP")
    dest.add_argument("--check", action="store_true", help="test without retaining files")
    dest.add_argument("--out", type=Path, help="save the tested ZIP and checksum here")
    parser.add_argument("--tracked", action="store_true", help="require Git file list parity")
    options = parser.parse_args(argv)
    files = collect(ROOT, options.tracked)
    package = json.loads(files["package.json"])
    version = package["version"]
    if package["name"] != NAME or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("Unexpected package name or version")
    if options.check_sources:
        print(json.dumps({"name": NAME, "version": version, "check": "sources",
                          "files": len(files), "saved": False}))
        return
    filename = f"{NAME}-{version}.zip"
    blob = pack(files)
    exercise(blob, version)
    if blob != pack(collect(ROOT, options.tracked)):
        raise ValueError("ZIP did not rebuild identically")
    if options.out is not None:
        write_pair(options.out, filename, blob)
    print(json.dumps({"name": filename, "sha256": digest(blob), "files": len(files),
                      "bytes": len(blob), "saved": options.out is not None}))


if __name__ == "__main__":
    main()
