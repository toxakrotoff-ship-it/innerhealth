"""Run the cache guard against fake Docker and disk metrics, using real advisory locks."""

import fcntl
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


OPS = Path(__file__).resolve().parent
SCRIPT = OPS / "prune-docker-build-cache.sh"


class CacheGuardTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.lock = self.root / "ops.lock"
        self.lock.touch()
        self.calls = self.root / "calls"
        self.env = {
            "PATH": str(self.root) + os.pathsep + os.environ["PATH"],
            "DOCKER_OPS_LOCK_FILE": str(self.lock),
            "GUARD": str(OPS / "disk-guard.sh"),
            "CALLS": str(self.calls),
            "USED": "78",
            "CACHE": "Build Cache 45 0",
        }
        self.stub("logger", 'echo "$*" >&2')
        self.stub("ps", 'echo "${PROCESSES:-}"')
        self.stub("df", 'echo header; echo "/dev/test 100 78 22 $USED% /"')
        if not shutil.which("flock"):  # macOS
            self.stub("flock", """import sys, fcntl
try:
    fcntl.flock(int(sys.argv[-1]), fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit(1)
""", sys.executable)
        self.stub("docker", """
echo "$*" >> "$CALLS"
case "$*" in
  "system df --format "*) echo "$CACHE" ;;
  "builder prune --all --force")
    # A concurrent deploy must be refused even after the disk and cache checks.
    if bash -c 'log(){ echo "$*" >&2; }; source "$GUARD"; acquire_docker_ops_lock'; then
      echo "deploy entered during prune" >&2
      exit 91
    fi
    echo 'Total: 100MB'
    exit "${PRUNE_STATUS:-0}" ;;
  *) exit 99 ;;
esac
""")

    def stub(self, name, body, interpreter="/bin/sh"):
        path = self.root / name
        path.write_text(f"#!{interpreter}\n{body}\n")
        path.chmod(0o755)

    def check_guard(self, args=("--if-needed",), status=0, **variables):
        self.calls.write_text("")
        result = subprocess.run(["bash", str(SCRIPT), *args], env={**self.env, **variables},
                                text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, status, result.stderr)
        return self.calls.read_text().splitlines()

    def test_no_docker_below_threshold_or_during_raw_build(self):
        self.assertEqual(self.check_guard(USED="77"), [])
        self.assertEqual(self.check_guard(PROCESSES="docker docker compose build app"), [])
        self.assertEqual(self.check_guard(PROCESSES="docker-buildx docker-buildx build ."), [])
        self.assertEqual(self.check_guard(PROCESSES="docker docker compose up --build"), [])
        self.assertEqual(self.check_guard(PROCESSES="docker docker buildx bake"), [])

    def test_first_run_creates_shared_lock_and_reuses_it(self):
        self.lock.unlink()
        self.assertEqual(self.check_guard(USED="77"), [])
        inode = self.lock.stat().st_ino
        self.assertEqual(self.check_guard(USED="77"), [])
        self.assertEqual(self.lock.stat().st_ino, inode)

    def test_threshold_and_mutual_exclusion(self):
        for usage in ("78", "84", "100"):
            calls = self.check_guard(USED=usage)
            self.assertTrue(calls[0].startswith("system df "))
            self.assertEqual(calls[1:], ["builder prune --all --force"])

    def test_existing_lock_blocks_manual_and_scheduled_pruning(self):
        with self.lock.open() as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            for args in [(), ("--if-needed",), ("--dry-run",)]:
                self.assertEqual(self.check_guard(args, USED="95"), [])

    def test_empty_or_active_cache_and_dry_run(self):
        for stats in ("Build Cache 0 0", "Build Cache 50 1"):
            self.assertEqual(len(self.check_guard(CACHE=stats)), 1)
        self.assertEqual(len(self.check_guard(("--dry-run",))), 1)

    def test_fail_closed_and_report_failed_prune(self):
        self.assertEqual(self.check_guard(USED="?", status=1), [])
        self.assertEqual(self.check_guard(("--unknown",), status=2), [])
        self.assertEqual(len(self.check_guard(CACHE="unknown", status=1)), 1)
        self.assertEqual(self.check_guard(PRUNE_STATUS="42", status=42)[-1], "builder prune --all --force")

    def test_deploys_keep_rollback_without_cleanup(self):
        for script in ("deploy.sh", "deploy-quick.sh"):
            text = (OPS.parent / script).read_text()
            self.assertLess(text.index("acquire_docker_ops_lock"), text.index("git fetch"))
            self.assertLess(text.index("save_docker_rollback_images"), text.index("docker_compose build"))
            self.assertIn("require_free_disk_mb", text)
            self.assertNotRegex(text, r"cleanup_docker|docker (builder|image|system|buildx) (rm|prune)")

    def test_schedule_avoids_nightly_job(self):
        installer = (OPS / "install-vps-safeguards.sh").read_text()
        job = [line for line in installer.splitlines() if "/prune-docker-build-cache.sh --if-needed" in line]
        self.assertEqual(len(job), 1)
        self.assertEqual(job[0].split()[:5], ["2,17,32,47", "*", "*", "*", "*"])
        self.assertIn("30 3 * * *", installer)


if __name__ == "__main__":
    unittest.main()
