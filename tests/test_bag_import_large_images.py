"""Opt-in real decoder budget checks, isolated from databases and OSS."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from PIL import Image


def probe(source, output):
    from src.services.business.bag_import_rules import create_editor_preview, validate_source
    validate_source(source)
    create_editor_preview(source, output)
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        class Counters(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
                (name, ctypes.c_size_t) for name in ("peak", "working", "paged_peak", "paged", "nonpaged_peak", "nonpaged", "pagefile", "pagefile_peak")]
        counts = Counters()
        counts.cb = ctypes.sizeof(counts)
        ctypes.windll.kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        memory_info = ctypes.windll.psapi.GetProcessMemoryInfo
        memory_info.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        process = ctypes.windll.kernel32.GetCurrentProcess()
        assert memory_info(process, ctypes.byref(counts), counts.cb)
        peak = counts.peak
    else:
        import resource
        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024
    with Image.open(output) as image:
        return {"peak_mib": round(peak / 1024**2, 1), "size": list(image.size), "original_bytes": source.stat().st_size}


@unittest.skipUnless(os.getenv("SJAGENT_RUN_BAG_LARGE_IMAGE_TESTS") == "1", "opt-in 100MP decoder check")
class BagLargeImageTest(unittest.TestCase):
    def test_real_100mp_and_png_over_previous_byte_limit(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for size, mode, compression in (((10000, 10000), "RGBA", 6), ((3200, 3200), "RGB", 0)):
                with self.subTest(size=size):
                    source = root / "original.png"
                    with Image.new(mode, size, "seagreen") as image:
                        image.save(source, compress_level=compression)
                    if compression == 0:
                        self.assertGreater(source.stat().st_size, 25 * 1024**2)
                    result = subprocess.run([sys.executable, "-m", "tests.test_bag_import_large_images", "--probe", str(source), str(root / "editor.png")],
                        capture_output=True, text=True)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    report = json.loads(result.stdout.strip().splitlines()[-1])
                    self.assertLessEqual(max(report["size"]), 6000)
                    self.assertLessEqual(report["size"][0] * report["size"][1], 16_000_000)
                    self.assertLess(report["peak_mib"], 1800, report)
                    print("bag-decoder-budget", json.dumps(report))


if __name__ == "__main__":
    if "--probe" in sys.argv:
        print(json.dumps(probe(Path(sys.argv[-2]), Path(sys.argv[-1]))))
    else:
        unittest.main()
