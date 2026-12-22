"""Use only temporary publication trees. No network, Docker or live uploads."""

from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("pvz", Path(__file__).with_name("pvz-retention.py"))
pvz = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pvz)


def snapshot(root, key, text, days=60):
    folder = root / hashlib.sha256(text.encode()).hexdigest()
    folder.mkdir(parents=True, exist_ok=True)
    file = folder / f"{key}.json"
    file.write_text(text)
    old = time.time() - days * pvz.DAY
    os.utime(file, (old, old))
    return file


class RetentionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.uploads = Path(tmp.name).resolve()
        self.active, self.old, self.manifests = [], [], []
        for brand in (None, "inner", "sprint-power"):
            if brand is None:
                base = self.uploads / "cdek-pvz"
                kind, key, prefix = "regions", "77", "/api/cdek-pvz/regions/"
            else:
                base = self.uploads / "ozon-pvz" / brand
                kind, key, prefix = "cities", "a" * 64, f"/api/ozon-pvz/cities/{brand}/"
            active = snapshot(base / kind, key, "[1]")
            self.active.append(active)
            self.old.append(snapshot(base / kind, key, "[2]"))
            doc = {"schemaVersion": 1, "publishedAt": datetime.now(timezone.utc).isoformat(),
                   kind: {key: {"path": prefix + active.parent.name + "/" + active.name}}}
            if brand:
                doc["brand"] = brand
            manifest = base / "manifest.json"
            manifest.write_text(json.dumps(doc))
            self.manifests.append(manifest)

    def test_preview_then_apply_then_repeat(self):
        regions = self.uploads / "cdek-pvz/regions"
        recent = snapshot(regions, "77", "[3]", 29)
        unrelated = self.old[0].parent / "other.txt"
        unrelated.write_text("keep")
        shared = snapshot(regions, "42", "[1]")
        self.assertEqual(pvz.rotate(self.uploads), 4)
        self.assertTrue(all(p.exists() for p in self.old))
        self.assertEqual(pvz.rotate(self.uploads, True), 4)
        self.assertTrue(all(p.is_file() for p in self.active + self.manifests + [unrelated, recent]))
        self.assertFalse(any(p.exists() for p in self.old + [shared, self.old[1].parent]))
        self.assertEqual(pvz.rotate(self.uploads, True), 0)

    def test_invalid_last_publication_prevents_any_deletion(self):
        path = self.manifests[-1]
        doc = json.loads(path.read_text())
        for broken in [None, {}, dict(doc, brand="inner"), dict(doc, cities={}),
                       dict(doc, publishedAt="2020-01-01T00:00:00Z"),
                       dict(doc, cities={"a"*64: {"path": "../wrong"}})]:
            path.write_text(json.dumps(broken))
            with self.assertRaises(ValueError):
                pvz.rotate(self.uploads, True)
            self.assertTrue(all(p.exists() for p in self.old))

    def test_missing_current_snapshot_aborts_before_cleanup(self):
        self.active[-1].unlink()
        with self.assertRaises(ValueError):
            pvz.rotate(self.uploads, True)
        self.assertTrue(all(p.exists() for p in self.old))

    def test_unexpected_contents_abort_before_cleanup(self):
        file = self.old[-1]
        os.rename(file.parent, file.parent.with_name("b" * 64))
        with self.assertRaisesRegex(ValueError, "content mismatch"):
            pvz.rotate(self.uploads, True)
        self.assertTrue(self.old[0].exists())

    def test_links_and_unrecognized_names_are_never_removed(self):
        regions = self.uploads / "cdek-pvz/regions"
        target = snapshot(self.uploads / "other", "44", "[4]")
        (regions / target.parent.name).symlink_to(target.parent, target_is_directory=True)
        symlink = self.old[0].parent / "45.json"
        symlink.symlink_to(target)
        hardlink = self.old[0].parent / "46.json"
        os.link(target, hardlink)
        invalid = snapshot(regions, "not-a-region", "[5]")
        self.assertEqual(pvz.rotate(self.uploads, True), 3)
        self.assertTrue(all(p.exists() for p in [symlink, hardlink, invalid, target]))

    def test_publication_replaced_during_scan_aborts(self):
        original = pvz.publication

        def change(*args):
            result = original(*args)
            if args[1] == "sprint-power":
                path = self.manifests[0]
                other = path.with_suffix(".new")
                other.write_bytes(path.read_bytes())
                os.replace(other, path)
            return result

        with patch.object(pvz, "publication", side_effect=change), self.assertRaises(RuntimeError):
            pvz.rotate(self.uploads, True)
        self.assertTrue(all(p.exists() for p in self.old))


if __name__ == "__main__":
    unittest.main()
