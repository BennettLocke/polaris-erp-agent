from contextlib import nullcontext
from unittest.mock import MagicMock

import pytest
from PIL import Image

from src.services.business import gift_worker, sku_color_sampler as sampler


@pytest.mark.parametrize("name,value", [("咖色", "#6E544D"), ("黑色", "#212121"),
                                        ("深红", "#901832"), ("米白", "#EEE8DC")])
def test_extract(name, value):
    image = Image.new("RGB", (100, 100), "#FFFFFF")
    image.paste(value, (15, 15, 85, 85))
    assert sampler.extract(image, name) == (value, True, True)


def test_reject_background_and_untrusted_sources():
    with pytest.raises(ValueError):
        sampler.extract(Image.new("RGB", (80, 80), "red"), "红")
    with pytest.raises(ValueError):
        sampler.download("https://img.513sjbz.com@localhost/test.jpg")


def test_publish_remains_committed_after_sampling_error(tmp_path, monkeypatch):
    import scripts.ops.oss_uploader as oss
    from src.core import config
    from src.services.business import bag_import_store
    db = MagicMock()
    db.transaction.return_value = nullcontext(db)
    db.fetchone.return_value = dict(status="publishing", revision=1)
    db.save_product_in_cursor.return_value = dict(code=0, data=dict(spu_id=9))
    monkeypatch.setattr(gift_worker, "ROOT", tmp_path)
    monkeypatch.setattr(bag_import_store, "number_lock", lambda db: nullcontext())
    monkeypatch.setattr(config, "get_config", MagicMock())
    monkeypatch.setattr(oss, "OSSUploader", MagicMock())
    for name in ("validate", "categories", "preflight", "ensure_owner", "payload"):
        monkeypatch.setattr(gift_worker, name, MagicMock())
    hook = MagicMock(side_effect=TimeoutError)
    monkeypatch.setattr(sampler, "sample_product", hook)
    gift_worker.publish(db, dict(id="test", revision=1, owner_id=7), dict(form=dict(rows=[]), photos=[]))
    hook.assert_called_once_with(db, 9, apply=True, actor=7, local={})
    assert any("SET status='published'" in c.args[0] for c in db.execute.call_args_list)


def test_script_defaults_to_one_preview_and_requires_explicit_write_scope(monkeypatch, capsys):
    from scripts import backfill_2d_sku_colors as script
    from src.engine import native_db
    db = MagicMock()
    db.query.return_value = [dict(id=9, title="示例")]
    monkeypatch.setattr(native_db, "get_native_db_client", lambda: db)
    sample = MagicMock(return_value=[("6", "深红", "#921231", "通过", "预览")])
    monkeypatch.setattr(sampler, "sample_product", sample)
    assert script.main([]) == 0
    assert "LIMIT 1" in db.query.call_args.args[0]
    sample.assert_called_once_with(db, 9, apply=False, only_flat=True)
    assert "#921231" in capsys.readouterr().out
    with pytest.raises(SystemExit):
        script.main(["--apply"])
    assert script.main(["--spu-id", "9", "--dry-run"]) == 0
    assert db.query.call_args.args[1] == (9,)
    assert script.main(["--all-2d", "--apply"]) == 0
    assert "LIMIT 1" not in db.query.call_args.args[0]
    sample.assert_called_with(db, 9, apply=True, only_flat=True)
