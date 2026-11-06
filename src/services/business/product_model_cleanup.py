"""Post-commit cleanup of explicitly tombstoned, previously bound GLB objects."""
from __future__ import annotations

from . import product_models


def cleanup_product_model_assets(db, asset_ids: list[int]) -> dict:
    ids = list(dict.fromkeys(asset_ids))
    pending = []
    for asset_id in ids:
        try:
            asset = db.product_model_cleanup_target(asset_id)
            if asset and asset.get("storage_deleted_at") is not None:
                continue
            if not asset or not product_models.cleanup_model_object(asset["oss_key"]):
                pending.append(asset_id)
                continue
            if not db.mark_product_model_storage_deleted(asset_id):
                pending.append(asset_id)
        except Exception:
            # The product transaction has already committed. Persisted tombstones
            # remain retryable even if OSS or the acknowledgement write failed.
            pending.append(asset_id)
    result = {"status": "pending" if pending else "deleted" if ids else "not_required", "asset_ids": ids}
    if pending:
        result["pending_asset_ids"] = pending
        result["warning"] = "商品已保存，旧模型文件清理待重试"
    return result


def retry_product_model_cleanup(db, limit: int = 100) -> dict:
    return cleanup_product_model_assets(db, db.product_model_cleanup_candidates(limit))
