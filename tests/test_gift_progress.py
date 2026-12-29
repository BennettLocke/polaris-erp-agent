import json
import threading
from unittest.mock import MagicMock, patch

import pytest

from src.services.business import gift_import as store, gift_vision as vision, gift_worker as worker


def task(count=1, status="reading"):
    photos = [dict(i=i, sha=str(i)) for i in range(1, count+1)]
    data = dict(photos=photos, settings=store.normalize_settings(dict(series="好茶", auto=True)))
    return dict(id="sample", owner_id=7, revision=3, status=status, data=store.dumps(data))


def test_vision_budget_and_private_client(caplog):
    vision.vision_client.cache_clear()
    with patch("src.core.config.get_config") as config, patch("langchain_anthropic.ChatAnthropic") as constructor, \
            patch.object(vision.time, "sleep"):
        config.return_value.llm_model = "mimo-v2.6"
        client = constructor.return_value
        client.model = "mimo-v2.6"
        invoke = client.bind.return_value.invoke
        invoke.side_effect = TimeoutError("secret-token")
        try:
            with pytest.raises(vision.VisionError, match="请求超时"):
                vision.ask(b"image", vision.READ)
            assert constructor.call_args.kwargs["timeout"] == 25
            assert constructor.call_args.kwargs["max_retries"] == 0
            assert invoke.call_count == 2
            assert client.bind.call_args.kwargs["thinking"] == {"type": "disabled"}
            assert "secret-token" not in caplog.text
        finally:
            vision.vision_client.cache_clear()


def test_concurrent_progress_persists_before_first_photo_finishes(tmp_path, monkeypatch):
    db = MagicMock()
    row = task(5)
    folder = tmp_path / row["id"]
    folder.mkdir()
    for i in range(1,6):
        (folder / f"{i}.view").write_text(str(i))
    barrier = threading.Barrier(5, timeout=5)
    release = threading.Event()
    snapshots = []

    def ask(image, prompt):
        barrier.wait()
        if image == b"1":
            assert release.wait(5)
            raise vision.VisionError("请求超时")
        return {"状态":"合盖", "颜色":"红"}

    def write(sql, args):
        if "revision=revision+1" not in sql:
            status, encoded, tid, rev = args
            assert (tid,rev) == ("sample",3)
            data = json.loads(encoded)
            snapshots.append((status,data["progress"]["done"],data["progress"]["total"]))
            if len(snapshots) == 2:
                assert "state" not in data["photos"][0]
                assert sum(p.get("state") == "合盖" for p in data["photos"]) == 1
                release.set()

    db.execute.side_effect = write
    monkeypatch.setattr(worker,"ROOT",tmp_path)
    monkeypatch.setattr(worker,"ensure_owner",lambda _: None)
    monkeypatch.setattr(vision,"ask",ask)
    worker.process(db,row)
    assert snapshots == [("reading",i,5) for i in range(6)] + [("checking",0,0)]
    encoded,status,error,_,_ = db.execute.call_args.args[1]
    assert status == "review" and "请求超时" in error
    assert json.loads(encoded)["photos"][0]["state"] == "识别失败"


def test_poison_does_not_hide_or_block_next_task(monkeypatch):
    db = MagicMock()
    bad = dict(task(), data="{bad")
    good = dict(task(), id="next")
    db.query.return_value = [bad,good]
    tasks = store.listing(db,7)["tasks"]
    assert tasks[0]["data"]["photos"] == [] and tasks[1]["id"] == "next"
    monkeypatch.setattr(worker,"cleanup",MagicMock(side_effect=OSError()))
    monkeypatch.setattr(worker,"next_task",MagicMock(side_effect=[RuntimeError(),bad,good,SystemExit()]))
    monkeypatch.setattr(worker,"isolated_task",worker.process)
    monkeypatch.setattr(worker.time,"sleep",lambda _: None)
    monkeypatch.setattr(worker,"ensure_owner",MagicMock())
    monkeypatch.setattr(worker,"recognize",MagicMock(side_effect=vision.VisionError("请求超时")))
    with pytest.raises(SystemExit):
        worker.run(db)
    first,second = [call.args[1] for call in db.execute.call_args_list]
    assert first[0] == "failed" and "数据损坏" in first[1]
    assert second[2] == "next" and "请求超时" in second[1]


def test_task_deadline_kills_child_and_guards_revision(monkeypatch):
    db = MagicMock()
    context = MagicMock()
    monkeypatch.setattr(worker.multiprocessing,"get_context",lambda _:context)
    child = context.Process.return_value
    child.is_alive.return_value = True
    worker.isolated_task(db,task())
    child.join.assert_any_call(timeout=600)
    child.kill.assert_called_once()
    sql, args = db.execute.call_args.args
    assert "WHERE id=%s AND revision=%s" in sql
    assert args[0]=="failed" and "超时" in args[1] and args[2:]==("sample",3)


@pytest.mark.parametrize("exc,summary", [
    (ModuleNotFoundError("secret"),"组件缺失"),
    (ValueError("图片上传失败，请稍后重试"),"图片上传失败"),
    (RuntimeError("https://secret"),"RuntimeError"),
])
def test_publish_errors_keep_draft_and_redact(monkeypatch,exc,summary):
    db = MagicMock()
    monkeypatch.setattr(worker,"ensure_owner",MagicMock())
    monkeypatch.setattr(worker,"publish",MagicMock(side_effect=exc))
    worker.process(db,task(status="publishing"))
    status,error,_,_ = db.execute.call_args.args[1]
    assert status == "review" and "入库失败" in error and summary in error and "secret" not in error


def test_check_timeout_preserves_crop_and_manual_commit(tmp_path,monkeypatch):
    from PIL import Image
    row = task(status="review")
    data = store.read_data(row)
    data["photos"][0].update(w=300,h=500)
    Image.new("RGB",(300,500)).save(tmp_path/"1","JPEG")
    (tmp_path/"1.view").write_bytes(b"poster")

    def ask(image,prompt):
        if prompt == vision.CHECK:
            raise vision.VisionError("请求超时")
        return {"状态":"打开","框":[10,200,980,760],"款式":"半斤","全部颜色":["黄"],
                "装箱":"24套/件","尺寸":"35x22x7cm"}

    monkeypatch.setattr(vision,"ask",ask)
    snapshots = []
    cats = [dict(id=1,name="半斤礼盒")]
    vision.recognize(data,tmp_path,cats,lambda status:snapshots.append((status,data["progress"]["done"])))
    assert snapshots[-2:] == [("checking",0),("checking",1)]
    assert data["photos"][0]["error"] == "请求超时"
    assert data["form"]["rows"][0]["color"] == ""
    row["data"] = store.dumps(data)
    data["form"]["rows"][0].update(color="黄色",price=28)
    db = MagicMock()
    db.query.return_value = cats
    cursor = db.transaction.return_value.__enter__.return_value
    cursor.fetchone.return_value = row
    item = dict(id=row["id"],revision=row["revision"],form=data["form"])
    store.change(db,7,dict(action="commit",items=[item]))
    status,encoded,_ = cursor.execute.call_args.args[1]
    assert status == "publishing"
    product = worker.payload(json.loads(encoded)["form"],1,["main.jpg"],["detail.jpg"])
    assert product["base"]["new_0"]["spec"] == "黄色"


def test_gateway_rejects_fast_mode_then_uses_defaults(monkeypatch):
    client = MagicMock(model="mimo-v2.5-pro")
    rejected = RuntimeError()
    rejected.status_code = 400
    client.bind.return_value.invoke.side_effect = rejected
    client.invoke.return_value.content = '{"状态":"打开"}'
    monkeypatch.setattr(vision,"vision_client",lambda:client)
    monkeypatch.setattr(vision.time,"sleep",lambda _:None)
    assert vision.ask(b"image",vision.READ) == {"状态":"打开"}
    client.bind.assert_called_once_with(thinking={"type":"disabled"},max_tokens=768)
    client.invoke.assert_called_once()
