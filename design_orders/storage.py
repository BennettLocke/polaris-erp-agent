"""Public, unguessable PNG locations live outside immutable version snapshots."""
import hashlib
import re
import uuid

DOMAIN = "https://img.513sjbz.com"
PNG = "image/png"


def canonical(digest, key, url):
    return (re.fullmatch(r"design_archive/[a-f0-9-]{32,36}/[a-f0-9]{64}\.png", key)
            and key.endswith("/"+digest+".png") and url == DOMAIN+"/"+key)


def locations(connection, specs):
    found = {}
    if not specs:
        return found
    rows = connection.execute(
        "SELECT sha256,object_key,url,size,mime FROM object_storage WHERE sha256 IN ("
        + ",".join("?" for _ in specs) + ")", tuple(specs))
    for digest, key, url, size, mime in rows:
        spec = specs[digest]
        if (mime == PNG == spec.get("mime") and size == spec["bytes"]
                and canonical(digest, key, url)):
            found[digest] = url
    return found


def location(connection, spec):
    if spec.get("mime") != PNG:
        return None
    digest = spec["sha256"]
    return locations(connection, {digest: spec}).get(digest)


def upload(data, digest=None):
    from scripts.ops.oss_uploader import OSSUploader
    from src.core.config import get_config

    config = get_config().oss_config
    if config["bucket"] != "sjscw" or config["domain"] != DOMAIN:
        raise ValueError("Unexpected design OSS configuration")
    key = f"design_archive/{uuid.uuid4()}/{digest or hashlib.sha256(data).hexdigest()}.png"
    result = OSSUploader(config).upload_bytes(data, remote_path=key, content_type=PNG)
    if result.get("url") != DOMAIN+"/"+key:
        raise OSError("Design PNG upload failed")
    return result["url"]


def register(connection, spec, url):
    connection.execute("""INSERT INTO object_storage(sha256,object_key,url,size,mime)
        VALUES(?,?,?,?,?) ON CONFLICT(sha256) DO UPDATE SET object_key=excluded.object_key,
        url=excluded.url,size=excluded.size,mime=excluded.mime,created_at=CURRENT_TIMESTAMP""",
        (spec["sha256"], url.removeprefix(DOMAIN+"/"), url, spec["bytes"], PNG))
    if location(connection, spec) != url:
        raise ValueError("Invalid design object URL")


def verified_bytes(url, spec):
    import requests

    response = requests.get(url, timeout=40, allow_redirects=False)
    data = response.content
    if (response.status_code != 200 or len(data) != spec["bytes"] or
            hashlib.sha256(data).hexdigest() != spec["sha256"]):
        raise ValueError("OSS verification failed for "+spec["sha256"])
    return data
