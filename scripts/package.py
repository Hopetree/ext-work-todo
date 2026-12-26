#!/usr/bin/env python3
"""Build the release ZIP and a versionless unpacked directory.

By default the top-level manifest.json patch version is incremented before the
build (override with --bump minor|major, or use --no-bump for CI/tag builds).
Outputs under dist/:
  - <name>-v<version>.zip : deterministic archive with manifest.json at its root
  - <name>/               : freshly rebuilt unpacked directory ready for
                            "Load unpacked" (no version in the directory name)

Only the current version's ZIP and the unpacked directory are kept in dist/.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path

from version import bump_manifest

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
PROJECT_SLUG = "ext-work-todo"
EXTENSION_NAME = "Work Todo"
FIXED_ZIP_TIME = (2026, 1, 1, 0, 0, 0)
FILE_MODE = 0o100644

REQUIRED_RUNTIME_FILES = [
    "manifest.json",
    "background.js",
    "popup.html",
    "popup.css",
    "popup.js",
    "select.css",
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


def build_unpacked(files: list[Path], output_dir: Path) -> list[str]:
    """Recreate the unpacked extension directory from scratch so stale files never linger."""
    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True)
    entries: list[str] = []
    for path in files:
        relative = path.relative_to(ROOT)
        destination = output_dir / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(path.read_bytes())
        entries.append(relative.as_posix())
    return sorted(entries)


def verify_unpacked(output_dir: Path, expected_version: str, expected_entries: list[str]) -> None:
    manifest_path = output_dir / "manifest.json"
    if not manifest_path.is_file():
        fail("unpacked directory is missing manifest.json at its root")
    actual = sorted(
        path.relative_to(output_dir).as_posix() for path in output_dir.rglob("*") if path.is_file()
    )
    if actual != sorted(expected_entries):
        fail("unpacked directory contents do not match the ZIP contents")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("version") != expected_version:
        fail("manifest version inside the unpacked directory does not match")


def remove_stale_archives(name: str, keep: Path) -> list[str]:
    """Keep only the archive for the version just built; dist/ reflects the latest build."""
    removed: list[str] = []
    if not DIST.is_dir():
        return removed
    for candidate in sorted(DIST.glob(f"{name}-v*.zip")):
        if candidate.resolve() == keep.resolve():
            continue
        candidate.unlink()
        removed.append(candidate.name)
    return removed


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Bump the manifest version (unless --no-bump), then build the release ZIP and unpacked directory."
    )
    parser.add_argument(
        "--no-bump",
        action="store_true",
        help="build the current manifest version as-is (used by CI and release-tag builds)",
    )
    parser.add_argument(
        "--bump",
        choices=("patch", "minor", "major"),
        default="patch",
        help="semver part incremented before building when --no-bump is not set (default: patch)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    manifest_path = ROOT / "manifest.json"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception as error:  # noqa: BLE001 - surface the exact parse error
        fail(f"cannot read manifest.json: {error}")

    name = PROJECT_SLUG
    display_name = manifest.get("name", "")
    version = manifest.get("version", "")
    if display_name != EXTENSION_NAME:
        fail(f"manifest display name ({display_name!r}) must equal {EXTENSION_NAME!r}")
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        fail(f"manifest version must be semver, got {version!r}")

    # Validate inputs before consuming a version number.
    files = collect_files()

    if not args.no_bump:
        old_version, new_version = bump_manifest(manifest_path, args.bump)
        print(f"Bumped manifest version {old_version} -> {new_version} ({args.bump})")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        version = manifest["version"]

    output = DIST / f"{name}-v{version}.zip"
    unpacked = DIST / name
    digest = build_zip(files, output)
    entries = verify_zip(output, version)
    unpacked_entries = build_unpacked(files, unpacked)
    verify_unpacked(unpacked, version, entries)
    removed_archives = remove_stale_archives(name, output)

    size_kb = output.stat().st_size / 1024
    print(f"Built {output.relative_to(ROOT)} ({size_kb:.1f} KiB, {len(entries)} files)")
    print(
        f"Built {unpacked.relative_to(ROOT)}/ "
        f"(unpacked v{version}, {len(unpacked_entries)} files, refreshed from scratch)"
    )
    if removed_archives:
        print(f"Removed previous archive(s) from dist/: {', '.join(removed_archives)}")
    print(f"SHA-256 {digest}")
    print("Unpacked directory entries:")
    for entry in unpacked_entries:
        print(f"  {entry}")


if __name__ == "__main__":
    main()
