#!/usr/bin/env python3
"""Build the release ZIP for the unpacked browser extension.

The manifest is the single source of truth for project name and version.
The archive is deterministic and keeps manifest.json at its root so users can
unzip it and load the extracted directory directly in "Load unpacked".
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
FIXED_ZIP_TIME = (2026, 1, 1, 0, 0, 0)
FILE_MODE = 0o100644

REQUIRED_RUNTIME_FILES = [
    "manifest.json",
    "background.js",
    "popup.html",
    "popup.css",
    "popup.js",
    "options.html",
    "options.css",
    "options.js",
    "vendor/dataroost-sync.esm.js",
    "vendor/dataroost-sync.LICENSE",
    "icons/icon16.png",
    "icons/icon32.png",
    "icons/icon48.png",
    "icons/icon128.png",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "docs/dataroost.md",
]


def fail(message: str) -> None:
    print(f"package: {message}", file=sys.stderr)
    raise SystemExit(1)


def collect_files() -> list[Path]:
    files: list[Path] = []
    for relative in REQUIRED_RUNTIME_FILES:
        candidate = ROOT / relative
        if not candidate.is_file():
            fail(f"required file missing: {relative}")
        files.append(candidate)

    src_dir = ROOT / "src"
    if not src_dir.is_dir():
        fail("required directory missing: src")
    src_files = sorted(path for path in src_dir.glob("*.js") if path.is_file())
    if not src_files:
        fail("src/ contains no JavaScript modules")
    files.extend(src_files)
    return sorted(set(files), key=lambda path: path.relative_to(ROOT).as_posix())


def build_zip(files: list[Path], output: Path) -> str:
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in files:
            arcname = path.relative_to(ROOT).as_posix()
            if arcname.startswith("/") or ".." in Path(arcname).parts:
                fail(f"unsafe archive path: {arcname}")
            info = zipfile.ZipInfo(arcname, date_time=FIXED_ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = FILE_MODE << 16
            archive.writestr(info, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    return hashlib.sha256(output.read_bytes()).hexdigest()


def verify_zip(output: Path, expected_version: str) -> list[str]:
    with zipfile.ZipFile(output) as archive:
        bad = archive.testzip()
        if bad is not None:
            fail(f"corrupt archive entry: {bad}")
        names = archive.namelist()
        if "manifest.json" not in names:
            fail("manifest.json is not at the archive root")
        if any(name.startswith("/") or ".." in Path(name).parts for name in names):
            fail("archive contains an unsafe path")
        forbidden_prefixes = ("tests/", "scripts/", "node_modules/", ".github/", "docs/screenshots/")
        if any(name.startswith(forbidden_prefixes) for name in names):
            fail("archive contains development-only files")
        manifest = json.loads(archive.read("manifest.json").decode("utf-8"))
        if manifest.get("version") != expected_version:
            fail("manifest version inside the archive does not match")
        if "background.js" not in names or "popup.html" not in names or "options.html" not in names:
            fail("archive is missing required extension entry points")
        return names


def main() -> None:
    manifest_path = ROOT / "manifest.json"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception as error:  # noqa: BLE001 - surface the exact parse error
        fail(f"cannot read manifest.json: {error}")

    name = manifest.get("name", "")
    version = manifest.get("version", "")
    if name != ROOT.name:
        fail(f"manifest name ({name!r}) must equal project directory name ({ROOT.name!r})")
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        fail(f"manifest version must be semver, got {version!r}")

    files = collect_files()
    output = DIST / f"{name}-v{version}.zip"
    digest = build_zip(files, output)
    entries = verify_zip(output, version)

    size_kb = output.stat().st_size / 1024
    print(f"Built {output.relative_to(ROOT)} ({size_kb:.1f} KiB, {len(entries)} files)")
    print(f"SHA-256 {digest}")
    print("Archive entries:")
    for entry in entries:
        print(f"  {entry}")


if __name__ == "__main__":
    main()
