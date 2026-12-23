"""Build and verify a standalone admin release on a developer machine or CI."""
import argparse
import hashlib
import json
import shutil
import subprocess
import tarfile
from pathlib import Path

from check_admin_dist import verify_admin_dist

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "artifacts/admin_dist"


def sha256(stream):
    return hashlib.sha256(stream.read()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--skip-build", action="store_true", help="Package the build just produced by CI")
    args = parser.parse_args()
    if not args.skip_build:
        npm = shutil.which("npm.cmd") or shutil.which("npm")
        if not npm:
            parser.error("npm is required for the build")
        for command in (["ci"], ["run", "build"]):
            subprocess.run([npm, *command], cwd=ROOT / "apps/admin", check=True)

    result = verify_admin_dist(ROOT)
    if result["code"]:
        raise SystemExit(json.dumps(result, indent=2))
    dist = Path(result["admin_dist"])
    OUT.mkdir(parents=True, exist_ok=True)
    archive = OUT / "admin_dist.tar.gz"
    files = {}
    with tarfile.open(archive, "w:gz") as tar:
        for path in sorted(dist.rglob("*")):
            if path.is_symlink():
                raise SystemExit(f"Unexpected symlink: {path}")
            if path.is_file():
                name = path.relative_to(dist.parent).as_posix()
                with path.open("rb") as stream:
                    files[name] = sha256(stream)
                tar.add(path, arcname=name, recursive=False)

    with tarfile.open(archive, "r:gz") as tar:
        if {item.name: sha256(tar.extractfile(item)) for item in tar} != files:
            raise SystemExit("Archive verification failed")
    with archive.open("rb") as stream:
        digest = sha256(stream)
    manifest = {"archive": archive.name, "sha256": digest, "files": files}
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (OUT / "SHA256SUMS").write_text(f"{digest}  {archive.name}\n", encoding="ascii", newline="\n")
    print(f"{archive}: {digest} ({len(files)} files)")


if __name__ == "__main__":
    main()
