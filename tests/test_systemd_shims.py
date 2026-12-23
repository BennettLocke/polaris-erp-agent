import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class SystemdCompatibilityTests(unittest.TestCase):
    def test_entry_points_forward_help_and_errors(self):
        for script in ("bag_import_worker.py", "cleanup_product_models.py", "cleanup_design_cases.py"):
            for args, code in [(["--help"], 0), (["--invalid"], 2)]:
                with self.subTest(script=script, args=args):
                    results = [
                        subprocess.run([sys.executable, str(folder / script), *args],
                                       capture_output=True, timeout=30)
                        for folder in (ROOT / "scripts", ROOT / "scripts/ops")
                    ]
                    self.assertEqual(results[0].returncode, code, results[0].stderr)
                    self.assertEqual(results[1].returncode, code)
                    self.assertEqual(results[0].stdout, results[1].stdout)
                    self.assertEqual(results[0].stderr, results[1].stderr)

    def test_arguments_and_arbitrary_exit_code_without_running_jobs(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "ops").mkdir()
            for name in ("bag_import_worker.py", "cleanup_product_models.py", "cleanup_design_cases.py"):
                shim = root / name
                shim.write_bytes((ROOT / "scripts" / name).read_bytes())
                (root / "ops" / name).write_text(
                    "import sys\nraise SystemExit(37 if sys.argv[1:] == ['--limit', '100'] else 1)\n"
                )
                result = subprocess.run([sys.executable, str(shim), "--limit", "100"], timeout=10)
                self.assertEqual(result.returncode, 37)
