"""Studio v1 optional proof sheets. Only generated resource IDs cross the viewer boundary."""
import re

from src.core.foil import FINISH, validate_finish

from .archive import Rejected, require, resource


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
        require(sheet.keys() <= {"mode", "foilLayers", *(s+suffix for s in slots)}, "proof3d 图层与模式不匹配")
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

        if "foilLayers" not in sheet:
            continue
        foils = sheet["foilLayers"]
        require(isinstance(foils, list) and len(foils) <= 8, "每张画板最多支持 8 层烫金")
        mask = "mask" + suffix
        out["foilLayers"] = []
        for i, layer in enumerate(foils):
            require(isinstance(layer, dict) and layer.keys() == FINISH | {mask}, "烫金图层字段无效")
            try:
                validate_finish(layer)
            except ValueError as exc:
                raise Rejected(str(exc)) from exc
            rid = f"proof3d_{index}_foil_{i}"
            if resolve:
                spec = resources[rid] = resolve(layer[mask], foil=True)
            else:
                resource(layer[mask] == rid)
                spec = resources.get(rid)
                if not spec:
                    continue
            dimensions = (spec.get("width"), spec.get("height"))
            resource(spec.get("mime") == "image/png" and (size is None or size == dimensions))
            if mode == "baked":
                # Baked boards use the actual flat face(s) as their artwork.
                for face in faces:
                    if mapping.get(face, face) == key:
                        flat = resources["face_" + face]
                        resource(dimensions == (flat.get("width"), flat.get("height")))
            out["foilLayers"].append({**{k: layer[k] for k in FINISH}, "mask": rid})
    return result


def layer_ids(proof):
    ids = set()
    for sheet in proof["faces"].values():
        ids.update(sheet[slot] for slot in SLOTS if slot in sheet)
        ids.update(layer["mask"] for layer in sheet.get("foilLayers", []))
    return ids
