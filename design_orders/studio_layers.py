"""Studio v1 optional proof sheets. Only generated resource IDs cross the viewer boundary."""
import re

from .archive import require, resource


SLOTS = ("art", "white", "grain", "uv")


def proof_layers(proof, faces, resources, resolve=None):
    """Normalize uploads on write and re-project only those same slots on read."""
    require(isinstance(proof, dict) and type(proof.get("version")) is int and proof["version"] == 1
            and proof.keys() <= {"version", "faces", "faceSheets"}, "proof3d 版本或字段无效")
    sheets, mapping = proof.get("faces"), proof.get("faceSheets", {})
    require(isinstance(sheets, dict) and 1 <= len(sheets) <= len(faces) and
            all(re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,127}", key) for key in sheets),
            "proof3d 画板无效")
    require(isinstance(mapping, dict) and mapping.keys() <= faces.keys()
            and all(isinstance(v, str) and v in sheets for v in mapping.values())
            and sheets.keys() <= {mapping.get(face, face) for face in faces}, "proof3d 面与画板不匹配")
    result = dict(version=1, faces={})
    if mapping:
        result["faceSheets"] = mapping
    for index, key in enumerate(sorted(sheets)):
        sheet = sheets[key]
        require(isinstance(sheet, dict) and sheet.get("mode") in ("dual", "rgba", "baked"),
                "proof3d 模式无效")
        mode = sheet["mode"]
        out = result["faces"][key] = dict(mode=mode)
        suffix = "UploadId" if resolve else ""
        slots = [] if mode == "baked" else [s for s in SLOTS if mode == "dual" or s != "white"]
        require(sheet.keys() <= {"mode", *(s+suffix for s in slots)}, "proof3d 图层与模式不匹配")
        size = None
        for slot in slots:
            field = slot + suffix
            if field not in sheet:
                require(not resolve or slot in ("grain", "uv"), "proof3d 缺少 "+field)
                continue
            rid = f"proof3d_{index}_{slot}"
            if resolve:
                spec = resolve(sheet[field])
                resources[rid] = spec
            else:
                resource(sheet[field] == rid)
                spec = resources.get(rid)
                if not spec:
                    continue  # An incomplete historical pair falls back to the flat face.
            resource(spec.get("mime") == "image/png")
            dimensions = (spec.get("width"), spec.get("height"))
            resource(size is None or size == dimensions)
            size = dimensions
            out[slot] = rid
    return result


def layer_ids(proof):
    return {sheet[slot] for sheet in proof["faces"].values() for slot in SLOTS if slot in sheet}
