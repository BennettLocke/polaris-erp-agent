"""Migrate referenced archive PNGs during a paused-write maintenance window."""
import argparse
import json
import re
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from design_orders import storage
from design_orders.archive import Archive, sha


def inventory(c, directory):
    images, sources, protected = {}, set(), set()

    def add(spec, source=False):
        digest = spec["sha256"]
        if not re.fullmatch("[0-9a-f]{64}", digest):
            raise ValueError("Invalid archive digest")
        if source:
            sources.add(digest)
        elif spec["mime"] == storage.PNG:
            if images.setdefault(digest, spec)["bytes"] != spec["bytes"]:
                raise ValueError("Inconsistent PNG size")
        else:
            protected.add(digest)

    for row in c.execute("SELECT manifest FROM design_version"):
        manifest = json.loads(row[0])
        for spec in manifest["resources"].values():
            add(spec)
        if manifest.get("source"):
            add(manifest["source"], True)
    if c.execute("SELECT 1 FROM sqlite_master WHERE name='studio_upload'").fetchone():
        for row in c.execute("SELECT spec FROM studio_upload"):
            spec = json.loads(row[0])
            if not spec.get("discarded"):
                add(spec, spec["mime"] == "application/octet-stream")
    if images.keys() & (protected | sources):
        raise ValueError("Conflicting object types")
    files = {}
    obsolete = set()
    if directory.is_symlink():
        raise ValueError("Unsafe objects directory")
    for path in directory.iterdir() if directory.exists() else ():
        if path.is_symlink() or not path.is_file():
            continue
        if path.name in sources - protected or path.suffix.lower() in (".sj", ".vectorcraft"):
            obsolete.add(path)
        elif path.stem in images and path.suffix.lower() in ("", ".png"):
            files.setdefault(path.stem, []).append(path)
    return images, files, obsolete


def migrate(root, dry_run=False, cleanup_local=False):
    root = Path(root).resolve()
    db = root/"archive.sqlite3"
    if not db.is_file():
        raise FileNotFoundError(db)
    with closing(sqlite3.connect(db.as_uri()+"?mode=ro", uri=True)) as c:
        images, files, obsolete = inventory(c, root/"objects")
    print(f"required PNGs={len(images)}, local PNGs={sum(map(len, files.values()))}, sources={len(obsolete)}")
    if dry_run:
        return
    archive = Archive(root)
    verified = {}
    for digest, spec in images.items():
        url = archive.object_url(spec)
        if url:
            storage.verified_bytes(url, spec)
        else:
            if not files.get(digest):
                raise FileNotFoundError(digest)
            data = files[digest][0].read_bytes()
            if (len(data) != spec["bytes"] or sha(data) != digest or
                    not data.startswith(b"\x89PNG\r\n\x1a\n")):
                raise ValueError("Invalid local PNG "+digest)
            url = storage.upload(data)
            storage.verified_bytes(url, spec)
            with archive.connection(True) as c:
                storage.register(c, spec, url)
        verified[digest] = url
    if cleanup_local:
        with archive.connection(True) as c:
            if inventory(c, archive.files) != (images, files, obsolete) or any(
                    storage.location(c, spec) != verified[key] for key, spec in images.items()):
                raise ValueError("Archive changed during migration")
            for digest, paths in files.items():
                for path in paths:
                    if sha(path.read_bytes()) != digest:
                        raise ValueError("Local object changed "+digest)
            for path in obsolete.union(*files.values()):
                path.unlink()
    print(f"verified={len(verified)}, cleanup={cleanup_local}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive-dir", required=True, type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--cleanup-local", action="store_true")
    args = parser.parse_args(argv)
    migrate(args.archive_dir, args.dry_run, args.cleanup_local)


if __name__ == "__main__":
    main()
