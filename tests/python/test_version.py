import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from version import bump_manifest, bump_semver, parse_semver  # noqa: E402
import package as package_script  # noqa: E402


SAMPLE_MANIFEST = """{
  "manifest_version": 3,
  "name": "ext-work-todo",
  "version": "1.2.3",
  "description": "中文描述保持原样",
  "permissions": ["storage", "alarms"],
  "nested": { "version": "do-not-touch" }
}
"""


class VersionTests(unittest.TestCase):
    def test_bump_semver_patch_minor_major(self):
        self.assertEqual(bump_semver("1.2.3"), "1.2.4")
        self.assertEqual(bump_semver("1.2.3", "patch"), "1.2.4")
        self.assertEqual(bump_semver("1.2.3", "minor"), "1.3.0")
        self.assertEqual(bump_semver("1.2.3", "major"), "2.0.0")
        self.assertEqual(parse_semver("10.20.30"), (10, 20, 30))

    def test_invalid_versions_and_parts_are_rejected(self):
        for value in ("1.2", "v1.2.3", "1.2.3-beta", "01.2.3", "1.2.3.4", "", "abc"):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    parse_semver(value)
        with self.assertRaises(ValueError):
            bump_semver("1.2.3", "build")

    def test_bump_manifest_only_changes_top_level_version_and_keeps_formatting(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest = Path(directory) / "manifest.json"
            manifest.write_text(SAMPLE_MANIFEST, encoding="utf-8")
            old, new = bump_manifest(manifest, "patch")
            self.assertEqual((old, new), ("1.2.3", "1.2.4"))
            text = manifest.read_text(encoding="utf-8")
            self.assertEqual(text, SAMPLE_MANIFEST.replace('"version": "1.2.3"', '"version": "1.2.4"', 1))
            self.assertIn('"version": "do-not-touch"', text)
            self.assertEqual(json.loads(text)["version"], "1.2.4")

            old, new = bump_manifest(manifest, "minor")
            self.assertEqual((old, new), ("1.2.4", "1.3.0"))
            old, new = bump_manifest(manifest, "major")
            self.assertEqual((old, new), ("1.3.0", "2.0.0"))

    def test_invalid_manifest_shapes_are_rejected_without_writing(self):
        with tempfile.TemporaryDirectory() as directory:
            missing = Path(directory) / "missing.json"
            missing.write_text('{"name": "x"}', encoding="utf-8")
            with self.assertRaises(ValueError):
                bump_manifest(missing)
            self.assertEqual(missing.read_text(encoding="utf-8"), '{"name": "x"}')

            nested = Path(directory) / "nested.json"
            nested.write_text('{"version": "1.0.0", "x": {"version": "9.9.9"}}', encoding="utf-8")
            self.assertEqual(bump_manifest(nested), ("1.0.0", "1.0.1"))
            self.assertEqual(nested.read_text(encoding="utf-8"), '{"version": "1.0.1", "x": {"version": "9.9.9"}}')

            malformed = Path(directory) / "malformed.json"
            malformed.write_text('{"version": "1.0"}', encoding="utf-8")
            with self.assertRaises(ValueError):
                bump_manifest(malformed)
            self.assertEqual(malformed.read_text(encoding="utf-8"), '{"version": "1.0"}')


class PackageArgumentTests(unittest.TestCase):
    def test_default_bumps_patch_and_no_bump_keeps_manifest_version(self):
        default = package_script.parse_args([])
        self.assertFalse(default.no_bump)
        self.assertEqual(default.bump, "patch")

        no_bump = package_script.parse_args(["--no-bump"])
        self.assertTrue(no_bump.no_bump)

        minor = package_script.parse_args(["--bump", "minor"])
        self.assertEqual(minor.bump, "minor")
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            package_script.parse_args(["--bump", "build"])


if __name__ == "__main__":
    unittest.main()
