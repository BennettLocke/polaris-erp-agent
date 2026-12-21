"""Versioned product binding colors; names always come from live SKUs."""
from __future__ import annotations

import math
import re


FIELDS = {"version", "asset_id", "material_index", "sku_colors", "default_sku_key",
          "camera_direction", "default_pose"}
MULTI_FIELDS = (FIELDS - {"material_index"}) | {"material_indices"}


def _material_colors(config, colors, keys=None):
    """Sparse overrides; unlisted materials follow the primary SKU color."""
    selected = {str(index) for index in config.get("material_indices", [])}
    overrides = config.get("material_colors", {})
    if not isinstance(overrides, dict):
        if keys is not None:
            raise ValueError("model_config.material_colors must be an object")
        return {}
    result = {}
    for key, values in overrides.items():
        mapped = keys.get(key) if keys is not None else key
        if mapped not in colors or not isinstance(values, dict):
            if keys is not None:
                raise ValueError("model_config.material_colors requires a configured SKU")
            continue
        for index, color in values.items():
            if index not in selected or not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
                if keys is not None:
                    raise ValueError("model_config.material_colors requires selected indices and #RRGGBB")
                continue
            result.setdefault(mapped, {})[index] = color.upper()
    return {"material_colors": result} if result else {}


def _samples(config, colors, overrides, keys=None):
    """Admin-only observations, keyed by SKU and actual photographed pose."""
    samples = config.get("samples", {})
    if not isinstance(samples, dict):
        if keys is not None:
            raise ValueError("model_config.samples must be an object")
        return {}
    result = {}
    fields = {"image", "center", "radius", "target", "seen", "value", "material", "lighting"}
    for key, pair in samples.items():
        mapped = keys.get(key) if keys is not None else key
        if mapped not in colors or not isinstance(pair, dict) or set(pair) - {"open", "closed"}:
            if keys is not None:
                raise ValueError("invalid sample SKU or pose")
            continue
        for pose, item in pair.items():
            if not (isinstance(item, dict) and set(item) - {"state"} == fields
                    and item.get("state", "matched") in ("matched", "review", "limit", "confirmed", "manual")
                    and all(isinstance(item[k], str) and re.fullmatch(r"[0-9a-f]{8}", item[k])
                            for k in ("image", "lighting"))
                    and all(isinstance(item[k], str) and re.fullmatch(r"#[0-9A-F]{6}", item[k])
                            for k in ("value", "target", "seen"))
                    and isinstance(item["center"], list) and len(item["center"]) == 2
                    and all(type(x) is int and 0 <= x <= 1000 for x in item["center"])
                    and type(item["radius"]) is int and 1 <= item["radius"] <= 500
                    and type(item["material"]) is int):
                if keys is not None:
                    raise ValueError("invalid model_config sample")
                continue
            index = item["material"]
            tone = overrides.get("material_colors", {}).get(mapped, {}).get(str(index), colors[mapped])
            if index in config.get("material_indices", []) and item["value"] == tone:
                result.setdefault(mapped, {})[pose] = item
    return {"samples": result} if result else {}


def project_config(config: dict | None, sku_ids: list[str], *, include_samples=False) -> dict | None:
    if config is None:
        return None
    colors = config.get("sku_colors") or {}
    colors = {key: colors[key].upper() for key in sku_ids
              if isinstance(colors.get(key), str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", colors[key])}
    default = config.get("default_sku_key")
    fields = MULTI_FIELDS if config.get("version") == 2 else FIELDS
    overrides = _material_colors(config, colors) if config.get("version") == 2 else {}
    if include_samples and config.get("version") == 2:
        overrides.update(_samples(config, colors, overrides))
    return {key: config.get(key) for key in fields} | overrides | {
        "sku_colors": colors,
        "default_sku_key": default if default in colors else next(iter(colors), None),
    }


def validate_config(config: dict, asset: dict, sku_keys: dict[str, str]) -> dict:
    if not isinstance(config, dict):
        raise ValueError("model_config must be an object")
    version = config.get("version")
    if type(version) is not int or version not in (1, 2):
        raise ValueError("model_config.version must be 1 or 2")
    required = FIELDS if version == 1 else MULTI_FIELDS
    optional = {"material_colors", "samples"} if version == 2 else set()
    if set(config) - optional != required:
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
    values = {key: config[key] for key in required}
    if version == 2:
        values.update(_material_colors(config, mapped, sku_keys))
        values.update(_samples(config, mapped, values, sku_keys))
    return {**values, "sku_colors": mapped, "default_sku_key": sku_keys.get(default),
            "camera_direction": vector}
