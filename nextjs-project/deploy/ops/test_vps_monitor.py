"""Exercise the actual monitor with fake metrics and HTTP; never contacts production."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("vps-monitor.sh")


class VpsMonitorTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.calls = self.root / "calls"
        self.state = self.root / "state" / "alerts.state"
        self.env = {
            **os.environ,
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "SITE_URL": "https://monitor.invalid",
            "INFRA_ALERT_TOKEN": "test-token",
            "STATE_FILE": str(self.state),
            "CALLS": str(self.calls),
            "DISK_WARN": "80", "DISK_CRIT": "90",
            "DISK_FREE_KIB": str(8 * 1024 * 1024),
            "MEM_WARN": "80", "MEM_CRIT": "90",
            "DEDUPE_SECONDS": "1800", "NOW": "2000000000",
            "DISK_USED": "80", "HTTP_STATUS": "0",
        }
        self.env.pop("DISK_FREE_WARN_MIB", None)
        self.stub("date", 'if [ "$1" = +%s ]; then echo "$NOW"; else echo test-time; fi')
        self.stub("df", '[ "$*" = "-Pk /" ] || exit 1\n'
                  'printf "Filesystem blocks Used Available Capacity Mounted\\n/dev/test 100 80 %s %s%% /\\n" "$DISK_FREE_KIB" "$DISK_USED"')
        self.stub("free", 'printf "total used free\\nMem: 100 20 80\\n"')
        self.stub("logger", ":")
        self.stub("curl", 'for arg do payload="$arg"; done; echo "$payload" >> "$CALLS"; exit "$HTTP_STATUS"')

    def stub(self, name, body):
        path = self.bin / name
        path.write_text(f"#!/bin/sh\n{body}\n")
        path.chmod(0o755)

    def run_monitor(self, *args):
        return subprocess.run(["bash", str(SCRIPT), *args], env=self.env, capture_output=True, text=True)

    def call_count(self):
        return len(self.calls.read_text().splitlines()) if self.calls.exists() else 0

    def test_six_gib_boundary_independent_of_percentage(self):
        self.env["DISK_USED"] = "68"
        self.env["DISK_FREE_KIB"] = str(6 * 1024 * 1024)
        self.assertEqual(self.run_monitor().returncode, 0)
        self.assertEqual(self.call_count(), 0)
        self.env["DISK_FREE_KIB"] = str(6 * 1024 * 1024 - 1)
        self.assertEqual(self.run_monitor().returncode, 0)
        alert = json.loads(self.calls.read_text())
        self.assertEqual((alert["kind"], alert["severity"]), ("disk", "warn"))
        self.assertIn("6143 MiB", alert["message"])
        self.assertIn("6144 MiB", alert["message"])

    def test_combined_warning_is_deduped_but_critical_is_immediate(self):
        self.env["DISK_FREE_KIB"] = "1048576"
        self.assertEqual(self.run_monitor().returncode, 0)
        self.assertEqual(self.call_count(), 1)
        self.env.update(DISK_USED="70", NOW="2000000300")
        self.assertEqual(self.run_monitor().returncode, 0)
        self.assertEqual(self.call_count(), 1)
        self.env["DISK_USED"] = "95"
        self.assertEqual(self.run_monitor().returncode, 0)
        alerts = [json.loads(line) for line in self.calls.read_text().splitlines()]
        self.assertEqual([a["severity"] for a in alerts], ["warn", "critical"])

    def test_dry_run_does_not_send_or_write_state(self):
        self.env.update(DISK_FREE_WARN_MIB="9000", DISK_USED="72")
        self.env.pop("INFRA_ALERT_TOKEN")
        self.env.pop("SITE_URL")
        self.stub("logger", 'echo logger >> "$CALLS"')
        result = self.run_monitor("--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("dry-run disk_warn", result.stdout)
        self.assertIn("9000 MiB", result.stdout)
        self.assertEqual(self.call_count(), 0)
        self.assertFalse(self.state.parent.exists())

    def test_missing_disk_sample_does_not_send_fake_alert_or_block_memory(self):
        self.stub("df", "exit 1")
        self.stub("free", 'printf "total used free\\nMem: 100 95 5\\n"')
        result = self.run_monitor()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("disk usage unavailable", result.stdout)
        self.assertEqual(json.loads(self.calls.read_text())["kind"], "memory")

    def test_creates_state_directory_and_suppresses_repeat_after_five_minutes(self):
        first = self.run_monitor()
        self.assertEqual(first.returncode, 0, first.stderr)
        self.env["NOW"] = "2000000300"
        second = self.run_monitor()
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(self.call_count(), 1)
        self.assertIn("dedupe active for disk_warn", second.stdout)
        self.assertEqual(self.state.stat().st_mode & 0o777, 0o600)

    def test_state_initialization_failure_prevents_sending(self):
        self.state.parent.write_text("not a directory")
        result = self.run_monitor()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.call_count(), 0)

    def test_resends_when_dedupe_interval_expires(self):
        self.assertEqual(self.run_monitor().returncode, 0)
        self.env["NOW"] = "2000001800"
        self.assertEqual(self.run_monitor().returncode, 0)
        self.assertEqual(self.call_count(), 2)

    def test_critical_alert_is_not_suppressed_by_warning(self):
        self.assertEqual(self.run_monitor().returncode, 0)
        self.env["DISK_USED"] = "90"
        self.assertEqual(self.run_monitor().returncode, 0)
        self.assertEqual(self.call_count(), 2)
        self.assertIn("disk_critical=", self.state.read_text())

    def test_http_failure_does_not_suppress_retry(self):
        self.env["HTTP_STATUS"] = "22"
        self.assertNotEqual(self.run_monitor().returncode, 0)
        self.assertEqual(self.state.read_text(), "")
        self.env["HTTP_STATUS"] = "0"
        self.assertEqual(self.run_monitor().returncode, 0)
        self.assertEqual(self.call_count(), 2)


if __name__ == "__main__":
    unittest.main()
