#!/usr/bin/env python3
"""Rotate only obsolete content-addressed delivery snapshots. Dry-run by default."""

import argparse
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
from datetime import datetime

UPLOADS = Path("/opt/innerhealth/nextjs-project/public/uploads")
DAY = 86400
KEEP_DAYS = 30
HASH = r"[a-f0-9]{64}"
REGION = r"[1-9][0-9]{0,8}"


def identity(path, info=None):
    if info is None:
        info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not info.st_size:
        raise ValueError(f"Not a standalone nonempty file: {path}")
    return info.st_dev, info.st_ino, info.st_mtime_ns, info.st_size


def check_directory(path):
    if path.resolve(strict=True) != path or not path.is_dir():
        raise ValueError(f"Not a real directory: {path}")


def publication(uploads, brand, now):
    if brand is None:
        root, kind, key_pattern = uploads / "cdek-pvz", "regions", REGION
        prefix = "/api/cdek-pvz/regions/"
    else:
        root, kind, key_pattern = uploads / "ozon-pvz" / brand, "cities", HASH
        prefix = f"/api/ozon-pvz/cities/{brand}/"
    directory = root / kind
    check_directory(directory)
    manifest = root / "manifest.json"
    original = identity(manifest)
    doc = json.loads(manifest.read_bytes())
    if not isinstance(doc, dict) or doc.get("schemaVersion") != 1 or doc.get("brand") != brand:
        raise ValueError(f"Unexpected publication: {manifest}")
    published = datetime.fromisoformat(str(doc.get("publishedAt")).replace("Z", "+00:00"))
    if published.tzinfo is None or not 0 <= now - published.timestamp() <= 2 * DAY:
        raise ValueError(f"Stale or future publication: {manifest}")
    entries = doc.get(kind)
    if not isinstance(entries, dict) or not entries:
        raise ValueError(f"Empty publication: {manifest}")

    snapshot_path = re.compile(re.escape(prefix) + f"({HASH})/({key_pattern})" + r"\.json")
    active = set()
    for key, entry in entries.items():
        if not re.fullmatch(key_pattern, key) or not isinstance(entry, dict):
            raise ValueError(f"Invalid key or entry: {manifest}")
        path = entry.get("path")
        match = snapshot_path.fullmatch(str(path))
        if not match or match[2] != key:
            raise ValueError(f"Invalid snapshot path: {manifest}")
        active.add((match[1], f"{key}.json"))

    # Count every reference, including unchanged snapshots older than the retention period.
    candidates = []
    cutoff = (now - KEEP_DAYS * DAY) * 1_000_000_000
    for folder in directory.iterdir():
        if not re.fullmatch(HASH, folder.name) or not stat.S_ISDIR(folder.lstat().st_mode):
            continue
        for file in folder.iterdir():
            if not re.fullmatch(key_pattern + r"\.json", file.name):
                continue
            key = (folder.name, file.name)
            if key in active:
                identity(file)
                active.remove(key)
                continue
            info = file.lstat()
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or
                    not info.st_size or info.st_mtime_ns >= cutoff):
                continue
            # Do not remove anything unless all old candidates match the publisher's naming rule.
            if hashlib.sha256(file.read_bytes()).hexdigest() != folder.name:
                raise ValueError(f"Snapshot content mismatch: {file}")
            candidates.append((file, identity(file, info)))
    if active:
        raise ValueError(f"Missing {len(active)} current snapshots: {manifest}")
    return manifest, original, len(entries), candidates


def rotate(uploads, apply=False):
    now = time.time()
    # Validate all three publications before touching any of them.
    plans = [publication(uploads, brand, now) for brand in (None, "inner", "sprint-power")]
    for manifest, original, count, candidates in plans:
        if identity(manifest) != original:
            raise RuntimeError(f"Publication changed during scan: {manifest}")
        print(f"{manifest.parent}: current={count} older_than_{KEEP_DAYS}d={len(candidates)}", flush=True)

    total = 0
    for manifest, original, _, candidates in plans:
        for file, expected in candidates:
            check_directory(file.parent)
            if identity(manifest) != original or identity(file) != expected:
                raise RuntimeError(f"Publication or snapshot changed: {manifest}")
            if apply:
                file.unlink()
                try:
                    file.parent.rmdir()
                except OSError as exc:
                    if exc.errno != errno.ENOTEMPTY:
                        raise
            total += 1
    print(f"PVZ {'removed' if apply else 'would remove'}: {total} snapshots")
    return total


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        if args.apply and os.geteuid() == 0:
            raise RuntimeError("Run as the application user, not root")
        rotate(UPLOADS, apply=args.apply)
    except (OSError, ValueError, RuntimeError) as error:
        sys.exit(f"PVZ rotation stopped: {error}")
