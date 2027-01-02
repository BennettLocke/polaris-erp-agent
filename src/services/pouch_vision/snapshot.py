"""A single replaceable archive. The 114 V2 pair is read-only for rollback."""
import json
import os
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .text_match import TextIndex

DATA_DIR = Path(os.getenv("POUCH_DATA_DIR", "/opt/pouch-vision/data"))
INDEX_PATH = DATA_DIR / "pouch_snapshot.npz"


@dataclass(frozen=True)
class Snapshot:
    dino: np.ndarray
    siglip: np.ndarray
    color: np.ndarray
    items: list[dict]
    built_at: str
    local: np.ndarray | None = None
    text: TextIndex = field(init=False, repr=False)

    def __post_init__(self):
        object.__setattr__(self, "text", TextIndex(self.items))
        if self.local is not None:
            if self.local.shape != (len(self.items), 3, 1536) or not np.isfinite(self.local).all():
                raise ValueError("Invalid local pouch features")
            self.local.flags.writeable = False
        for matrix, width in ((self.dino, 1536), (self.siglip, 768), (self.color, 376)):
            if matrix.shape != (len(self.items), width) or not np.isfinite(matrix).all():
                raise ValueError("Invalid pouch feature matrix")
            matrix.flags.writeable = False

    def stats(self):
        return {
            "indexed_count": len({it["sku_id"] for it in self.items}),
            "listed_count": len({it["sku_id"] for it in self.items if int(it["is_listed"]) == 1}),
            "indexed_images": len(self.items),
            "built_at": self.built_at,
        }

    @classmethod
    def load(cls):
        path = INDEX_PATH
        legacy = DATA_DIR / "catalog.json"
        if not path.exists():
            path = DATA_DIR / "index_v2_dual.npz"
            if not (path.exists() and legacy.exists()):
                return cls(np.empty((0, 1536)), np.empty((0, 768)), np.empty((0, 376)), [], "")
        with np.load(path, allow_pickle=False) as data:
            raw = data["catalog"].item() if path == INDEX_PATH else legacy.read_text(encoding="utf-8")
            catalog = json.loads(raw)
            return cls(data["dino"], data["siglip"], data["color"], catalog["items"], catalog["built_at"],
                       data["local"].astype(np.float32) if "local" in data else None)

    def publish(self):
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        catalog = json.dumps({"items": self.items, "built_at": self.built_at}, ensure_ascii=False)
        with tempfile.NamedTemporaryFile(dir=DATA_DIR, delete=False) as tmp:
            try:
                extra = {"local": self.local.astype(np.float16)} if self.local is not None else {}
                np.savez(tmp, **extra, dino=self.dino, siglip=self.siglip, color=self.color, catalog=catalog)
                tmp.flush()
                os.fsync(tmp.fileno())
                os.replace(tmp.name, INDEX_PATH)
            finally:
                Path(tmp.name).unlink(missing_ok=True)
