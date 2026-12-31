"""Foil parameters shared by the live palette and immutable proof snapshots."""
import re

PARAMS = ("metalness", "roughness", "clearcoat", "holoIntensity")
FINISH = {"code", "name", "baseHex", *PARAMS}


def validate_finish(item):
    if not isinstance(item.get("code"), str) or not re.fullmatch("[a-z][a-z0-9_]{0,63}", item["code"]):
        raise ValueError("编码须以小写字母开头，仅限小写字母、数字、下划线，最多 64 位")
    name = item.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > 64 or not name.isprintable():
        raise ValueError("请填写 1 至 64 字的金种名称")
    if not isinstance(item.get("baseHex"), str) or not re.fullmatch("#[0-9A-Fa-f]{6}", item["baseHex"]):
        raise ValueError("底色须为 #RRGGBB")
    if any(type(item.get(k)) not in (int, float) or not 0 <= item[k] <= 1 for k in PARAMS):
        raise ValueError("金属度、粗糙度、清漆和镭射强度均须为 0 至 1 的数值")
