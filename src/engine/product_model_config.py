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
    fields = {"center", "radius", "target", "seen", "value", "material", "lighting"}
    for key, pair in samples.items():
        mapped = keys.get(key) if keys is not None else key
        if mapped not in colors or not isinstance(pair, dict):
            if keys is not None:
                raise ValueError("invalid sample SKU or pose")
            continue
        for pose, item in pair.items():
            if isinstance(item, dict) and "origin" in item:
                from src.services.business.series_calibration import valid_origin
                if pose != "closed" or item.get("source") != "photo" or not valid_origin(item["origin"]):
                    if keys is not None:
                        raise ValueError("invalid closed sample source")
                    continue
            flat = isinstance(item, dict) and item.get("source") == "flat"
            legacy = pose in ("open", "closed")
            if not (isinstance(item, dict) and set(item) - {"state", "source", "origin"} == (fields if flat else fields | {"image"})
                    and item.get("source", "photo") in ("flat", "photo")
                    and (legacy or pose in {f"{prefix}{p}:{item['material']}" for p in ("open", "closed")
                                            for prefix in ("", "lining:")})
                    and item.get("state", "matched") in ("matched", "review", "limit", "confirmed", "manual")
                    and all(isinstance(item[k], str) and re.fullmatch(r"[0-9a-f]{8}", item[k])
                            for k in (("lighting",) if flat else ("image", "lighting")))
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
            if pose.startswith("lining:"):
                lining = overrides.get("lining", {})
                selected, tone = lining.get("indices", []), lining.get("color")
            else:
                selected = config.get("material_indices", [])
                tone = overrides.get("material_colors", {}).get(mapped, {}).get(str(index))
                if legacy and not tone:
                    tone = colors[mapped]
            if index in selected and item["value"] == tone:
                result.setdefault(mapped, {})[pose] = item
    return {"samples": result} if result else {}


def _lining(config, allowed=None):
    if "lining" not in config:
        return {}
    value = config["lining"]
    indices = value.get("indices") if isinstance(value, dict) else None
    if (not isinstance(indices, list) or not indices or set(value) != {"indices", "color"}
            or not isinstance(value["color"], str) or not re.fullmatch(r"#[0-9A-Fa-f]{6}", value["color"])
            or any(type(i) is not int or i < 0 or (allowed is not None and i not in allowed) for i in indices)
            or len(set(indices)) != len(indices) or set(indices).intersection(config["material_indices"])):
        if allowed is not None:
            raise ValueError("model_config.lining requires #RRGGBB and unique non-SKU material indices")
        return {}
    return {"lining": {"indices": indices, "color": value["color"].upper()}}


def render_config(config: dict) -> dict:
    """Expand the single shared correction for existing v2 consumers, never for editing."""
    result = {k: v for k, v in config.items() if k not in ("samples", "lining")}
    lining = _lining(config).get("lining") if config.get("version") == 2 else None
    if lining and config.get("sku_colors"):
        fixed = {str(i): lining["color"] for i in lining["indices"]}
        result["material_indices"] = [*config["material_indices"], *lining["indices"]]
        result["material_colors"] = {
            k: config.get("material_colors", {}).get(k, {}) | fixed for k in config["sku_colors"]
        }
    return result


def project_config(config: dict | None, sku_ids: list[str], *, include_samples=False) -> dict | None:
    if config is None:
        return None
    colors = config.get("sku_colors") or {}
    colors = {key: colors[key].upper() for key in sku_ids
              if isinstance(colors.get(key), str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", colors[key])}
    default = config.get("default_sku_key")
    fields = MULTI_FIELDS if config.get("version") == 2 else FIELDS
    overrides = _material_colors(config, colors) if config.get("version") == 2 else {}
    if config.get("version") == 2:
        overrides.update(_lining(config))
        if include_samples:
            overrides.update(_samples(config, colors, overrides))
    if config.get("version") == 2 and type(config.get("pouch_shared_side")) is bool:
        overrides["pouch_shared_side"] = config["pouch_shared_side"]
    result = {key: config.get(key) for key in fields} | overrides | {
        "sku_colors": colors,
        "default_sku_key": default if default in colors else next(iter(colors), None),
    }
    return result if include_samples else render_config(result)


def validate_config(config: dict, asset: dict, sku_keys: dict[str, str]) -> dict:
    if not isinstance(config, dict):
        raise ValueError("model_config must be an object")
    version = config.get("version")
    if type(version) is not int or version not in (1, 2):
        raise ValueError("model_config.version must be 1 or 2")
    required = FIELDS if version == 1 else MULTI_FIELDS
    optional = {"material_colors", "samples", "lining"} if version == 2 else set()
    if version == 2 and asset.get("modelFamily") == "pouch" and type(config.get("pouch_shared_side")) is bool:
        optional.add("pouch_shared_side")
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
    if config["default_pose"] != "open" and not (
            asset.get("schemaVersion") in (3, 4) and asset.get("packageType") == "box" and config["default_pose"] == "closed"):
        raise ValueError("model_config.default_pose must be open")
    values = {key: config[key] for key in required}
    if "pouch_shared_side" in config:
        values["pouch_shared_side"] = config["pouch_shared_side"]
    if asset.get("schemaVersion") in (3, 4) and (
            version != 2 or config["material_indices"] != asset["auto_material_indices"]
            or not isinstance(config.get("lining", {}), dict)
            or ("lining" in config and config["lining"].get("indices") != asset["auto_lining_indices"])):
        raise ValueError(f"V{asset['schemaVersion']} 材质绑定必须与模型声明一致")
    if version == 2:
        values.update(_material_colors(config, mapped, sku_keys))
        guides = {m.get("index") for m in asset["materials"] if isinstance(m, dict)
                  and re.search("设计区域|定位面", str(m.get("name", "")))}
        values.update(_lining(config, indices if asset.get("schemaVersion") in (3, 4) else indices - guides))
        values.update(_samples(config, mapped, values, sku_keys))
    return {**values, "sku_colors": mapped, "default_sku_key": sku_keys.get(default),
            "camera_direction": vector}
