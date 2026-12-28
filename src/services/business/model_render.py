"""Allowlisted Studio v2 snapshot. Nothing executable or product-specific is persisted."""
import json
import re
from datetime import datetime
from pathlib import Path

KEY = "model_render_v2"
DEFAULT = json.loads(Path(__file__).with_name("model_render_default.json").read_text(encoding="utf8"))


def number(value, low=-180, high=180):
    if type(value) not in (int, float) or not low <= value <= high:
        raise ValueError("方案参数缺失或超出支持范围")
    return value


def toggle(value):
    if type(value) is not bool:
        raise ValueError("方案开关无效")
    return value


def color(value):
    if not isinstance(value, str) or not re.fullmatch(r"#[a-fA-F0-9]{6}", value):
        raise ValueError("灯光颜色无效")
    return value.lower()


def shadow_settings(settings):
    defaults = DEFAULT["settings"]["shadows"]
    if "shadows" not in settings:
        return dict(defaults, enabled=False)
    value = settings["shadows"]
    if (not isinstance(value, dict) or set(value) != set(defaults) or value["type"] != "PCF"
            or type(value["mapSize"]) is not int or value["mapSize"] not in (512, 1024, 2048, 4096)):
        raise ValueError("阴影参数或贴图尺寸无效")
    # Projected shadows are retired. Accept older booleans without enabling them.
    toggle(value["enabled"])
    return dict(enabled=False, type="PCF", mapSize=value["mapSize"],
                opacity=number(value["opacity"], 0, 1), radius=number(value["radius"], 0, 16),
                bias=number(value["bias"], -.01, .01), normalBias=number(value["normalBias"], 0, .2))


def normalize(raw):
    if not isinstance(raw, dict) or raw.get("version") != 2 or raw.get("engine") != DEFAULT["engine"]:
        raise ValueError("请选择模型工作室 2.0 导出的 Three.js 0.186.1 方案")
    s = raw.get("settings")
    if not isinstance(s, dict) or not all(isinstance(s.get(k), dict) for k in ("view", "fill", "reflection")):
        raise ValueError("缺少视角、补光或环境设置")
    if not isinstance(s.get("lights"), list) or len(s["lights"]) > 6:
        raise ValueError("最多支持六盏灯")
    v, f, r = s["view"], s["fill"], s["reflection"]
    front = number(v.get("front"))
    if not raw.get("frontAxis") and front == 0:
        front = 180
    view = dict(front=front, yaw=number(v.get("yaw")), pitch=number(v.get("pitch"), -75, 90))
    env = s.get("environment")
    soft = isinstance(env, dict) and env.get("type") == "SoftStudio"
    mode = r.get("mode", "soft" if soft else "studio")
    if mode not in ("studio", "soft", "follow"):
        raise ValueError("环境模式无效")
    reflection = dict(mode=mode, enabled=toggle(r.get("enabled")), yaw=number(r.get("yaw")),
                      anchorYaw=number(r.get("anchorYaw", 0)), intensity=number(r.get("intensity"), 0, 2))
    fill = dict(enabled=toggle(f.get("enabled")), intensity=number(f.get("intensity"), 0, 2))
    lights = []
    for i, lamp in enumerate(s["lights"]):
        if not isinstance(lamp, dict):
            raise ValueError("灯光参数无效")
        if not toggle(lamp.get("enabled", True)):
            continue
        kind = lamp.get("type", "directional")
        follow = lamp.get("follow", "horizontal" if i == 0 and "name" in lamp else "fixed")
        if kind not in ("directional", "spot", "point") or follow not in ("fixed", "horizontal", "full"):
            raise ValueError("灯光类型或跟随模式不支持")
        kelvin = number(lamp.get("kelvin", 0), 0, 12000)
        if 0 < kelvin < 1000:
            raise ValueError("色温无效")
        lights.append(dict(type=kind, follow=follow, azimuth=number(lamp.get("azimuth")),
                           elevation=number(lamp.get("elevation"), -90, 90), color=color(lamp.get("color")),
                           intensity=number(lamp.get("intensity"), 0, 5), distance=number(lamp.get("distance"), 3, 18),
                           cone=number(lamp.get("cone", 30), 5, 85), kelvin=kelvin,
                           anchorYaw=number(lamp.get("anchorYaw", (front + view["yaw"] + 180) % 360 - 180)),
                           anchorPitch=number(lamp.get("anchorPitch", view["pitch"]), -75, 90)))
    if not (any(l["intensity"] for l in lights) or any(x["enabled"] and x["intensity"] for x in (reflection, fill))):
        raise ValueError("无法发布完全无光的方案")
    settings = {**DEFAULT["settings"], "shadows": shadow_settings(s), "lights": lights, "view": view, "fill": fill, "reflection": reflection,
                "environment": {"type": "SoftStudio" if mode == "soft" else "RoomEnvironment", "sigma": .04},
                "fillSky": color(s.get("fillSky")), "fillGround": color(s.get("fillGround")),
                "exposure": number(s.get("exposure"), .1, 3)}
    return {**DEFAULT, "settings": settings}


def snapshot(row):
    if not row:
        return dict(revision=0, current=normalize(DEFAULT), previous=None)
    raw = row["setting_value"]
    data = raw if isinstance(raw, dict) else json.loads(raw)
    return dict(revision=int(data["revision"]), current=normalize(data["current"]),
                previous=normalize(data["previous"]) if data.get("previous") else None)


def read(db):
    with db.cursor() as cursor:
        cursor.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s", (KEY,))
        return snapshot(cursor.fetchone())


def calibration_sources(db, ids):
    """Return only lighting signatures for live, sampled SKU colors on this page."""
    from src.engine.product_model_config import project_config
    from .model_proof import SOURCE, ACTIVE, decode

    if not re.fullmatch(r"[1-9][0-9]{0,17}(?:,[1-9][0-9]{0,17}){0,199}", ids):
        raise ValueError("商品编号无效")
    args = tuple(map(int, ids.split(",")))
    sql = ("SELECT b.spu_id,b.model_config,GROUP_CONCAT(s.id) AS sku_ids" + SOURCE +
           " JOIN product_sku s ON s.spu_id=b.spu_id AND s.deleted_at IS NULL" + ACTIVE +
           " AND b.spu_id IN (" + ",".join(["%s"] * len(args)) + ") GROUP BY b.spu_id,b.model_config")
    result = {}
    for row in db.query(sql, args):
        config = decode(row["model_config"], None)
        if not isinstance(config, dict) or not config.get("samples"):
            continue
        try:
            valid = project_config(config, row["sku_ids"].split(","), include_samples=True)
            groups = []
            for key, pair in valid.get("samples", {}).items():
                colors = valid.get("material_colors", {}).get(key, {})
                lights = {r["lighting"] for pose, r in pair.items()
                          if r.get("state") != "manual" and
                          (pose == "closed" or (str(r["material"]) in colors and
                           r["material"] != pair.get("closed", {}).get("material")))}
                if lights:
                    groups.append(sorted(lights))
            if groups:
                result[str(row["spu_id"])] = groups
        except (AttributeError, TypeError, ValueError, KeyError):
            continue
    return result


class Conflict(Exception):
    pass


def publish(db, payload, operator):
    action = payload.get("action")
    if action not in ("publish", "rollback") or type(payload.get("revision")) is not int:
        raise ValueError("操作或方案版本无效")
    profile = normalize(payload.get("profile")) if action == "publish" else None
    with db.transaction() as cursor:
        now = datetime.now()
        cursor.execute("""INSERT INTO system_setting
            (setting_key,setting_value,note,updated_by_user_id,created_at,updated_at)
            VALUES (%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE setting_key=setting_key""",
                       (KEY, json.dumps(snapshot(None)), KEY, operator, now, now))
        cursor.execute("SELECT setting_value FROM system_setting WHERE setting_key=%s FOR UPDATE", (KEY,))
        state = snapshot(cursor.fetchone())
        if state["revision"] != payload["revision"]:
            raise Conflict("全局方案已经更新，请重新打开预览")
        if action == "rollback":
            profile = state["previous"]
            if profile is None:
                raise ValueError("没有可恢复的上一版")
        if profile == state["current"]:
            return state
        new = dict(revision=state["revision"] + 1, current=profile, previous=state["current"])
        encoded = json.dumps(new, separators=(",", ":"))
        cursor.execute("""UPDATE system_setting SET setting_value=%s,updated_by_user_id=%s,updated_at=%s
                          WHERE setting_key=%s""", (encoded, operator, now, KEY))
        cursor.execute("""INSERT INTO system_setting_log
            (setting_key,old_value,new_value,changed_by_user_id,created_at) VALUES (%s,%s,%s,%s,%s)""",
                       (KEY, json.dumps(state), encoded, operator, now))
        return new
