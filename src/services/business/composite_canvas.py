"""V4 front assemblies in closed, top-left millimetre coordinates."""
from .packaging_v4 import check, number, text, valid_key


def canvases(surfaces, size, specs=None):
    areas = {s["regionKey"]: s for s in surfaces}
    automatic = specs is None
    if automatic:
        specs = [dict(regionKeys=keys, orientation=direction) for keys, direction in (
            (["front", "frontLip"], "vertical"), (["lidLeft", "lidRight"], "horizontal")
        ) if areas.keys() >= set(keys)]
        if len(specs) != 1 or not size or ("front" in areas and "front" not in specs[0]["regionKeys"]):
            return []
    check(isinstance(specs, list) and len(specs) <= 32, "compositeCanvases")
    result, used, names = [], set(), set()
    for spec in specs:
        check(isinstance(spec, dict) and spec.keys() <= {
            "canvasKey", "label", "flatPreviewKey", "orientation", "regionKeys", "gapMm"
        }, "compositeCanvases")
        keys = spec.get("regionKeys")
        direction = spec.get("orientation")
        check(isinstance(keys, list) and len(keys) == 2 and all(text(k) and k in areas for k in keys)
              and len(set(keys)) == 2 and direction in ("vertical", "horizontal"), "regionKeys / orientation")
        preview, name = spec.get("flatPreviewKey", "front"), spec.get("canvasKey", "frontComposite")
        label = spec.get("label", "正面")
        check(all(valid_key(k) for k in (preview, name))
              and text(label) and name not in names and not used.intersection([preview, *keys])
              and (preview in keys or preview not in areas), "canvasKey / flatPreviewKey")
        names.add(name)
        used.update([preview, *keys])
        vertical = direction == "vertical"
        cross, along = ("widthMm", "heightMm") if vertical else ("heightMm", "widthMm")
        a, b = (areas[k] for k in keys)
        span = a[cross]
        across, length = size[:2] if vertical else size[1::-1]
        gap = spec.get("gapMm", round(length - a[along] - b[along], 6))
        valid = (all(s.get("group") == "exterior" and s.get("pose") == "closed"
                     and s.get("surfaceMode") == "planar" for s in (a, b))
                 and span == b[cross] and number(gap, 0, 10000)
                 and (not automatic or span == across))
        if automatic and not valid:
            return []
        check(valid, "compositeCanvases / gapMm")

        def rect(offset, length):
            return {cross: span, along: length, "xMm": 0 if vertical else offset,
                    "yMm": offset if vertical else 0}

        start = round(a[along] + gap, 6)
        result.append(dict(canvasKey=name, label=label, orientation=direction, flatPreviewKey=preview,
                           **{cross: span, along: round(start + b[along], 6)},
                           members=[dict(regionKey=keys[0], **rect(0, a[along])),
                                    dict(regionKey=keys[1], **rect(start, b[along]))],
                           noPrintZones=[dict(label="合盖缝 · 禁止设计区", **rect(a[along], gap))] if gap else []))
    return result
