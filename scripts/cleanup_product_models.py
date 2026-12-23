"""Compatibility entry point for existing systemd units."""
from pathlib import Path
import runpy

if __name__ == "__main__":
    runpy.run_path(str(Path(__file__).with_name("ops") / Path(__file__).name), run_name="__main__")
