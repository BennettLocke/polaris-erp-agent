"""V4 validation on decoded GLB data, after product_models has bounded all byte ranges."""
from functools import lru_cache

import numpy as np
from shapely import polygons, union_all
from shapely.geometry import Polygon

from .packaging_v4 import check, scene, unique


def decoder(doc, buffers):
    def read(entry, count, width, component):
        view = doc["bufferViews"][entry["bufferView"]]
        check(not {"EXT_meshopt_compression", "KHR_meshopt_compression"} & view.get("extensions", {}).keys(),
              "无法验证压缩的定位数据，请导出未压缩模型")
        dtype = np.dtype({5120: "i1", 5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[component])
        offset = view.get("byteOffset", 0) + entry.get("byteOffset", 0)
        stride = view.get("byteStride", dtype.itemsize * width)
        return np.ndarray((count, width), dtype=dtype, buffer=buffers[view["buffer"]],
                          offset=offset, strides=(stride, dtype.itemsize))

    @lru_cache(None)
    def decode(index):
        a = doc["accessors"][index]
        width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
        count, component = a["count"], a["componentType"]
        data = (read(a, count, width, component).astype(float) if "bufferView" in a else np.zeros((count, width)))
        if sparse := a.get("sparse"):
            ids = read(sparse["indices"], sparse["count"], 1, sparse["indices"]["componentType"])
            data[ids.ravel()] = read(sparse["values"], sparse["count"], width, component)
        if a.get("normalized"):
            data = np.maximum(-1, data / {5120: 127, 5121: 255, 5122: 32767, 5123: 65535}[component])
        check(np.isfinite(data).all(), f"accessors[{index}]")
        return data

    return decode


def transform(node):
    if "matrix" in node:
        m = np.array(node["matrix"], float).reshape((4, 4)).T
    else:
        x, y, z, w = node.get("rotation", (0, 0, 0, 1))
        m = np.eye(4)
        m[:3, :3] = np.array([[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)],
                              [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)],
                              [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]]) * node.get("scale", [1]*3)
        m[:3, 3] = node.get("translation", [0]*3)
    r = m[:3, :3]
    check(np.isfinite(m).all() and np.linalg.det(r) > 0 and
          np.allclose(r.T @ r, np.eye(3), atol=.00021, rtol=0), "nodes.matrix / scale")
    return m


def triangles(p, decode):
    check(p.get("mode", 4) == 4 and not p.get("targets"), "primitive.mode / targets")
    pos = decode(p["attributes"]["POSITION"])
    idx = decode(p["indices"]).astype(int).ravel() if "indices" in p else np.arange(len(pos))
    check(len(idx) % 3 == 0, "indices")
    if "NORMAL" in p["attributes"]:
        check(decode(p["attributes"]["NORMAL"]).shape == pos.shape, "NORMAL")
    return idx.reshape(-1, 3), pos


def continuous_edges(triangles, coords, key):
    # Compare duplicated vertices along shared geometric edges, including primitive boundaries.
    xyz, uv = np.concatenate(triangles), np.concatenate(coords)
    start = xyz.reshape(-1, 3)
    end = np.roll(xyz, -1, axis=1).reshape(-1, 3)
    u, v = uv.reshape(-1, 2), np.roll(uv, -1, axis=1).reshape(-1, 2)
    _, ids = np.unique(np.concatenate([start, end]), axis=0, return_inverse=True)
    first, last = np.split(ids.ravel(), 2)
    flip = first > last
    edges = np.stack([np.minimum(first, last), np.maximum(first, last)], axis=1)
    order = np.lexsort(edges.T)
    repeated = (np.diff(edges[order], axis=0) == 0).all(axis=1)
    for values in (np.where(flip[:, None], v, u), np.where(flip[:, None], u, v)):
        check((np.abs(np.diff(values[order], axis=0)[repeated]) <= 1e-6).all(), key+" UV 断缝")


def physical_surface(primitives, decode, origin, axes):
    # Clip each receiving triangle to the tolerance slab before projecting into mm.
    parts = []
    for p in primitives:
        ids, positions = triangles(p, decode)
        xyz = ((positions-origin) @ axes.T * 1000)[ids]
        z = xyz[:, :, 2]
        inside = (abs(z) <= .05).all(axis=1)
        if inside.any():
            parts.extend(polygons(xyz[inside, :, :2]))
        for tri in xyz[~inside & (z.min(axis=1) <= .05) & (z.max(axis=1) >= -.05)]:
            points = list(tri)
            for sign in (1, -1):
                clipped = []
                for a, b in zip(points, points[1:]+points[:1]):
                    if sign*a[2] <= .05:
                        clipped.append(a)
                    if (sign*a[2] <= .05) != (sign*b[2] <= .05):
                        clipped.append(a + (b-a)*((sign*.05-a[2])/(b[2]-a[2])))
                points = clipped
            if len(points) >= 3:
                parts.append(Polygon([v[:2] for v in points]))
    return union_all([p for p in parts if p.area > 0])


def validate(doc, buffers, family):
    decode = decoder(doc, buffers)
    parents, _, visible, slots = scene(doc)
    nodes = doc["nodes"]
    check("KHR_lights_punctual" not in doc.get("extensions", {}), "灯光")
    for i in visible:
        transform(nodes[i])
        check("EXT_mesh_gpu_instancing" not in nodes[i].get("extensions", {}), "实例化节点")
    selected = family.get("animations", {}).get("openClose", {}).get("clips")
    ends = set()
    for clip in doc.get("animations", []):
        if selected and clip.get("name") not in selected:
            continue
        times = [decode(s["input"]).ravel() for s in clip["samplers"]]
        check(all(np.all(np.diff(t) > 0) for t in times) and min(t[0] for t in times) == 0
              and max(t[-1] for t in times) > 0, "animations 时间轴")
        ends.add(max(t[-1] for t in times))
    check(not selected or len(ends) == 1, "animations.openClose 时间轴")
    occupied = {}
    for a in family["designAreas"]:
        key, slot = a["id"], a["materialIndex"]
        size = np.array([a["widthMm"], a["heightMm"]])
        planar = a["surfaceMode"] == "planar"
        if planar:
            i = unique(nodes, a["guideNodeName"], "guideNodeName")
            matrix = transform(nodes[i])
            primitives = doc["meshes"][nodes[i]["mesh"]]["primitives"]
            right, normal = np.array(a["rightLocal"]), np.array(a["normalLocal"])
            axes = np.array([right, np.cross(right, normal), normal])
        else:
            primitives = [p for _, p in slots[slot]]
        pieces, origins, boundaries = [], [], {}
        for index, p in enumerate(primitives):
            ids, pos = triangles(p, decode)
            uv = decode(p["attributes"]["TEXCOORD_0"])
            check(uv.min() >= -1e-6 and uv.max() <= 1.000001, key+" UV 范围")
            coords = uv[ids]
            edges = coords[:, 1:] - coords[:, :1]
            check((np.linalg.det(edges) < -1e-12).all(), key+" UV 退化或镜像")
            pieces.extend(polygons(coords*size))
            if planar:
                pos = pos @ matrix[:3, :3].T + matrix[:3, 3]
                origins.extend(pos - uv*size @ axes[:2]/1000)
            xyz = pos[ids]
            e = xyz[:, 1:] - xyz[:, :1]
            cross = np.cross(e[:, 0], e[:, 1])
            lengths = np.linalg.norm(cross, axis=1)
            check((lengths > 2e-14).all(), key+" 退化三角形")
            if not planar:
                points, texture = boundaries.setdefault(slots[slot][index][0], ([], []))
                points.append(xyz)
                texture.append(coords)
            if planar:
                check(((cross @ normal)/lengths > .99999).all(), key+" normalLocal")
                deriv = np.linalg.solve(edges, e)
                scales = np.linalg.norm(deriv, axis=2)
                check((abs(scales*1000-size) <= .05).all() and
                      (((deriv*axes[:2]).sum(axis=2)/scales) > .9999).all(), key+" UV 尺寸或轴向")
        for points, texture in boundaries.values():
            continuous_edges(points, texture, key)
        actual = union_all(pieces)
        expected = Polygon(a["outline"], a["holes"])
        check(actual.geom_type == "Polygon" and len(actual.interiors) == len(expected.interiors)
              and abs(sum(p.area for p in pieces)-actual.area) <= 1e-6
              and actual.boundary.hausdorff_distance(expected.boundary) <= .05, key+" UV 重叠或轮廓不符")
        if planar:
            origin = np.mean(origins, axis=0)
            check(np.linalg.norm(origins-origin, axis=1).max() <= .00005, key+" 定位原点")
            surface = physical_surface([p for j, p in slots[slot] if j == parents[i]], decode, origin, axes)
            check(surface.buffer(.05).covers(actual), key+" 定位面超出实体")
            for prev, prev_axes, prev_origin, shape in occupied.setdefault(parents[i], []):
                if normal @ prev_axes[2] > .99999 and abs((origin-prev_origin) @ normal) <= .00005:
                    from shapely.affinity import affine_transform
                    mapping = axes[:2] @ prev_axes[:2].T
                    offset = (origin-prev_origin) @ prev_axes[:2].T * 1000
                    local = affine_transform(actual, [*mapping.T.ravel(), *offset])
                    check(local.intersection(shape).area <= 1e-6, key+" 与 "+prev+" 重叠")
            occupied[parents[i]].append((key, axes, origin, actual))
