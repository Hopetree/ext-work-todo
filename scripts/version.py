#!/usr/bin/env python3
"""Semantic version helper for manifest.json.

Only the version string is rewritten so the manifest's existing formatting is
preserved. Used by scripts/package.py before local builds and usable directly:

    python3 scripts/version.py bump patch
    python3 scripts/version.py bump minor
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MANIFEST = ROOT / "manifest.json"
SEMVER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
VERSION_FIELD_RE = re.compile(r'("version"\s*:\s*")([^"]+)(")')
VALID_PARTS = ("patch", "minor", "major")


def parse_semver(version: str) -> tuple[int, int, int]:
    match = SEMVER_RE.fullmatch(version)
    if not match:
        raise ValueError(f"version must be plain semver (major.minor.patch), got {version!r}")
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def bump_semver(version: str, part: str = "patch") -> str:
    if part not in VALID_PARTS:
        raise ValueError(f"bump part must be one of {VALID_PARTS}, got {part!r}")
    major, minor, patch = parse_semver(version)
    if part == "major":
        return f"{major + 1}.0.0"
    if part == "minor":
        return f"{major}.{minor + 1}.0"
    return f"{major}.{minor}.{patch + 1}"


def _depth_at(text: str, index: int) -> int:
    """JSON container depth at a character offset, ignoring brackets inside strings."""
    depth = 0
    in_string = False
    escaped = False
    for char in text[:index]:
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
        elif char == '"':
            in_string = True
        elif char in "{[":
            depth += 1
        elif char in "}]":
            depth -= 1
    return depth


def bump_manifest(manifest_path: Path, part: str = "patch") -> tuple[str, str]:
    """Increment the top-level manifest version on disk and return (old_version, new_version)."""
    path = Path(manifest_path)
    text = path.read_text(encoding="utf-8")
    matches = [match for match in VERSION_FIELD_RE.finditer(text) if _depth_at(text, match.start()) == 1]
    if len(matches) != 1:
        raise ValueError('manifest must contain exactly one top-level "version" string field')
    match = matches[0]
    old_version = match.group(2)
    new_version = bump_semver(old_version, part)
    updated = text[: match.start(2)] + new_version + text[match.end(2) :]
    parsed = json.loads(updated)
    if parsed.get("version") != new_version:
        raise ValueError("manifest version field could not be updated safely")
    path.write_text(updated, encoding="utf-8")
    return old_version, new_version


def main() -> None:
    parser = argparse.ArgumentParser(description="Increment the extension manifest version.")
    parser.add_argument("part", nargs="?", default="patch", choices=VALID_PARTS, help="semver part to increment")
    parser.add_argument("--file", default=str(DEFAULT_MANIFEST), help="path to manifest.json")
    args = parser.parse_args()
    try:
        old_version, new_version = bump_manifest(Path(args.file), args.part)
    except (OSError, ValueError) as error:
        raise SystemExit(f"version: {error}") from error
    print(f"Bumped manifest version {old_version} -> {new_version}")


if __name__ == "__main__":
    main()
