"""Versioned product binding colors; names always come from live SKUs."""
from __future__ import annotations

import math
import re


FIELDS = {"version", "asset_id", "material_index", "sku_colors", "default_sku_key",
          "camera_direction", "default_pose"}
MULTI_FIELDS = (FIELDS - {"material_index"}) | {"material_indices"}


def project_config(config: dict | None, sku_ids: list[str]) -> dict | None:
    if config is None:
        return None
    colors = config.get("sku_colors") or {}
    colors = {key: colors[key].upper() for key in sku_ids
              if isinstance(colors.get(key), str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", colors[key])}
    default = config.get("default_sku_key")
    fields = MULTI_FIELDS if config.get("version") == 2 else FIELDS
    return {key: config.get(key) for key in fields} | {
        "sku_colors": colors,
        "default_sku_key": default if default in colors else next(iter(colors), None),
    }


def validate_config(config: dict, asset: dict, sku_keys: dict[str, str]) -> dict:
    if not isinstance(config, dict):
        raise ValueError("model_config must be an object")
    version = config.get("version")
    if type(version) is not int or version not in (1, 2):
        raise ValueError("model_config.version must be 1 or 2")
    if set(config) != (FIELDS if version == 1 else MULTI_FIELDS):
        raise ValueError("model_config must contain exactly its version's fields")
    if type(config["asset_id"]) is not int or config["asset_id"] != asset["id"]:
        raise ValueError("model_config.asset_id must match the bound asset")
    indices = {item["index"] for item in asset["materials"]
               if isinstance(item, dict) and type(item.get("index")) is int}
    if version == 1:
        index = config["material_index"]
        if index is not None and (type(index) is not int or index < 0 or index not in indices):
            raise ValueError("model_config.material_index must be an original asset material index")
    else:
        selected = config["material_indices"]
        if (not isinstance(selected, list)
                or any(type(index) is not int or index < 0 or index not in indices for index in selected)
                or len(set(selected)) != len(selected)):
            raise ValueError("model_config.material_indices must contain unique original asset material indices")
    colors = config["sku_colors"]
    if not isinstance(colors, dict):
        raise ValueError("model_config.sku_colors must be an object")
    mapped = {}
    for key, color in colors.items():
        if not isinstance(key, str) or key not in sku_keys:
            raise ValueError("model_config SKU keys must reference saved base keys")
        if not isinstance(color, str) or not re.fullmatch(r"#[0-9A-Fa-f]{6}", color):
            raise ValueError("model_config colors must be #RRGGBB")
        mapped[sku_keys[key]] = color.upper()
    default = config["default_sku_key"]
    if default is not None and (not isinstance(default, str) or default not in sku_keys):
        raise ValueError("model_config.default_sku_key must reference a saved base key")
    vector = config["camera_direction"]
    if vector is not None:
        try:
            valid = (isinstance(vector, list) and len(vector) == 3
                     and all(type(v) in (int, float) and math.isfinite(v) for v in vector))
        except OverflowError:
            valid = False
        if not valid or not any(vector):
            raise ValueError("model_config.camera_direction must be a finite nonzero 3-vector")
        scale = max(abs(v) for v in vector)
        vector = [v / scale for v in vector]
        length = math.hypot(*vector)
        vector = [v / length for v in vector]
    if config["default_pose"] != "open":
        raise ValueError("model_config.default_pose must be open")
    return {**config, "sku_colors": mapped, "default_sku_key": sku_keys.get(default),
            "camera_direction": vector}
