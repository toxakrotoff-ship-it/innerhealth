"""Keep heavyweight build steps out of the worker and migration targets."""
import json
import re
import unittest
from pathlib import Path


PROJECT = Path(__file__).resolve().parents[2]
RUNTIME = PROJECT / "deploy" / "runtime"


def dependencies(target):
    """Follow stage parents and COPY sources used by the project Dockerfile."""
    stages = {}
    for line in (PROJECT / "Dockerfile").read_text().splitlines():
        if parent := re.match(r"FROM (\S+) AS (\S+)", line, re.I):
            name = parent[2]
            stages[name] = {parent[1]} if parent[1] in stages else set()
        elif source := re.match(r"COPY --from=(\S+)", line, re.I):
            stages[name].add(source[1])
    found = set()
    pending = [target]
    while pending:
        name = pending.pop()
        found.add(name)
        pending.extend(stages[name] - found)
    return found


class RuntimeImages(unittest.TestCase):
    def test_independent_worker_and_website_builds(self):
        workers = dependencies("bot-runner")
        self.assertTrue({"bot-builder", "bot-deps"} <= workers)
        self.assertFalse({"builder", "build-base", "prod-deps"} & workers)
        self.assertNotIn("bot-builder", dependencies("runner"))
        self.assertIn("builder", dependencies("script-runner"))

    def test_worker_build_uses_the_project_build_command_and_locked_bundler(self):
        app = json.loads((PROJECT / "package.json").read_text())
        worker = json.loads((RUNTIME / "bot-build.package.json").read_text())
        self.assertEqual(worker["scripts"]["build:bot"], app["scripts"]["build:bot"])
        npm = json.loads((PROJECT / "package-lock.json").read_text())["packages"]
        locked = json.loads((RUNTIME / "bot-build.package-lock.json").read_text())["packages"]
        self.assertEqual(worker["dependencies"], {"esbuild": npm["node_modules/esbuild"]["version"]})
        for key in ("node_modules/esbuild", "node_modules/@esbuild/linux-x64",
                    "node_modules/@esbuild/linux-arm64"):
            self.assertEqual(locked[key]["integrity"], npm[key]["integrity"])

    def test_migrator_uses_the_cli_without_app_dependencies_or_compilers(self):
        stages = dependencies("migrator")
        self.assertIn("runtime-base", stages)
        self.assertFalse({"build-base", "builder", "bot-deps", "prod-deps"} & stages)
        app = json.loads((PROJECT / "package-lock.json").read_text())["packages"]
        locked = json.loads((RUNTIME / "migrator.package-lock.json").read_text())["packages"]
        self.assertEqual(locked["node_modules/prisma"]["version"], app["node_modules/prisma"]["version"])
        self.assertIn("node_modules/@prisma/engines", locked)
        self.assertNotIn("node_modules/@prisma/client", locked)


if __name__ == "__main__":
    unittest.main()
