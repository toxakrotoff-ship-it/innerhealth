"""Real advisory locks with a closed PATH of harmless maintenance stubs."""

import fcntl
from pathlib import Path
import select
import shutil
import subprocess
import sys
import tempfile
import unittest


OPS = Path(__file__).resolve().parent
SCRIPT = OPS / "docker-maintenance.sh"


class MaintenanceLockTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.lock = root / "ops.lock"
        self.lock.touch()
        self.calls = root / "calls"
        self.calls.touch()
        self.script = SCRIPT
        if sys.platform == "darwin":
            # Sandboxed macOS blocks Bash process substitutions via /dev/fd.
            self.script = root / SCRIPT.name
            self.script.write_text(SCRIPT.read_text().replace(
                "exec > >(tee >(logger -t innerhealth-ops)) 2>&1", "exec 2>&1"))
        self.env = {
            "PATH": str(root),
            "DOCKER_OPS_LOCK_FILE": str(self.lock),
            "PVZ_PUBLICATION_LOCK_FILE": str(root / "pvz.lock"),
            "CALLS": str(self.calls),
        }
        for command in ("tee", "dirname", "touch"):
            (root / command).symlink_to(shutil.which(command))

        def stub(name, body, interpreter="/bin/sh"):
            script = root / name
            script.write_text(f"#!{interpreter}\n{body}\n")
            script.chmod(0o755)

        stub("date", "echo timestamp")
        stub("logger", "while read -r line; do :; done")
        stub("docker", 'echo "docker $*" >> "$CALLS"')
        stub("python3", 'echo "${1##*/} $2${3:+ $3}" >> "$CALLS"')
        stub("nice", 'args="$*"; echo "pvz ${args##*/}" >> "$CALLS"')
        if shutil.which("flock"):
            (root / "flock").symlink_to(shutil.which("flock"))
        else:
            stub("flock", """import sys, fcntl
try:
    flags = fcntl.LOCK_EX | (fcntl.LOCK_NB if "-n" in sys.argv else 0)
    fcntl.flock(int(sys.argv[-1]), flags)
except BlockingIOError:
    sys.exit(1)
""", sys.executable)

    def command(self, *args):
        return [shutil.which("bash"), str(self.script), *args]

    def invoke(self, *args, status=0):
        task = subprocess.run(self.command(*args), env=self.env, text=True,
                              capture_output=True, timeout=10)
        self.assertEqual(task.returncode, status, task.stdout + task.stderr)
        return task.stdout

    def test_scheduled_waits_once_while_deploy_holds_lock(self):
        with self.lock.open() as deploy:
            fcntl.flock(deploy, fcntl.LOCK_EX)
            with subprocess.Popen(self.command("--scheduled"), env=self.env, text=True,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as job:
                try:
                    self.assertTrue(select.select([job.stdout], [], [], 8)[0])
                    self.assertIn("waiting for deploy", job.stdout.readline())
                    self.assertIn("already waiting or running", self.invoke("--scheduled"))
                    self.assertIn("skipping", self.invoke())
                    self.assertIn("skipping", self.invoke("--dry-run"))
                    self.assertEqual(self.calls.read_text(), "")
                    self.assertIsNone(job.poll())
                finally:
                    fcntl.flock(deploy, fcntl.LOCK_UN)
                output, _ = job.communicate(timeout=10)
                self.assertEqual(job.returncode, 0, output)
                self.assertIn("docker-maintenance: done", output)
        self.assertEqual(self.calls.read_text().splitlines(), [
            "docker-retention.py images", "docker image prune -f --filter until=24h",
            "docker builder prune -af", "docker-retention.py backups", "pvz pvz-retention.py --apply",
        ])

    def test_dry_run_and_invalid_modes_never_apply(self):
        self.invoke("--scheduled", "--dry-run", status=2)
        self.invoke("--unknown", status=2)
        self.invoke("--dry-run")
        self.assertEqual(self.calls.read_text().splitlines(), [
            "docker-retention.py images --dry-run", "docker-retention.py backups --dry-run",
            "pvz pvz-retention.py",
        ])

    def test_cron_has_one_scheduled_entry(self):
        entries = [line.split() for line in (OPS / "install-vps-safeguards.sh").read_text().splitlines()
                   if "/docker-maintenance.sh " in line and line[0].isdigit()]
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0][:5], ["30", "3", "*", "*", "*"])
        self.assertEqual(entries[0][6], "--scheduled")
