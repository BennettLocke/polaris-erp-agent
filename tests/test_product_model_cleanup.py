"""Cleanup stays separate from save commits and never sweeps live model history."""
import subprocess
import sys
import unittest
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
from unittest.mock import Mock, patch

from src.services.business.product_model_cleanup import cleanup_product_model_assets, retry_product_model_cleanup
from tests import test_native_product_models as native_models


class ModelCleanupTest(unittest.TestCase):
    def setUp(self):
        self.db = Mock()
        self.path = "product_models/20261104/" + "a" * 32 + ".glb"
        self.db.product_model_cleanup_target.return_value = {"oss_key": self.path, "storage_deleted_at": None}

    def test_success_marks_acknowledgement_after_storage_delete(self):
        events = []
        self.db.mark_product_model_storage_deleted.side_effect = lambda _id: events.append("mark") or True
        with patch("src.services.business.product_models.cleanup_model_object", side_effect=lambda _path: events.append("delete") or True):
            result = cleanup_product_model_assets(self.db, [3, 3])
        self.assertEqual(events, ["delete", "mark"])
        self.assertEqual(result, {"status": "deleted", "asset_ids": [3]})

    def test_ineligible_assets_never_touch_storage(self):
        self.db.product_model_cleanup_target.return_value = None
        with patch("src.services.business.product_models.cleanup_model_object") as delete:
            self.assertEqual(cleanup_product_model_assets(self.db, [3])["status"], "pending")
        delete.assert_not_called()
        self.db.mark_product_model_storage_deleted.assert_not_called()

    def test_storage_failure_remains_retryable_and_continues_next_asset(self):
        with patch("src.services.business.product_models.cleanup_model_object", side_effect=[False, True]):
            result = cleanup_product_model_assets(self.db, [3, 4])
        self.assertEqual(result["pending_asset_ids"], [3])
        self.db.mark_product_model_storage_deleted.assert_called_once_with(4)

    def test_acknowledgement_failure_returns_pending_not_false_success(self):
        self.db.mark_product_model_storage_deleted.side_effect = RuntimeError("db unavailable")
        with patch("src.services.business.product_models.cleanup_model_object", return_value=True):
            self.assertEqual(cleanup_product_model_assets(self.db, [3])["status"], "pending")

    def test_rejected_acknowledgement_remains_pending(self):
        self.db.mark_product_model_storage_deleted.return_value = False
        with patch("src.services.business.product_models.cleanup_model_object", return_value=True):
            self.assertEqual(cleanup_product_model_assets(self.db, [3])["status"], "pending")

    def test_completed_retry_does_not_delete_again(self):
        self.db.product_model_cleanup_target.return_value["storage_deleted_at"] = "2026-11-04 20:00:00"
        with patch("src.services.business.product_models.cleanup_model_object") as delete:
            self.assertEqual(cleanup_product_model_assets(self.db, [3])["status"], "deleted")
        delete.assert_not_called()

    def test_generated_path_allowlist_is_enforced_before_configuration_or_network(self):
        from src.services.business import product_models
        for path in ("products/a.jpg", "product_models/20261104/../../a.glb", "product-models/random.glb", "https://example/a.glb"):
            self.db.product_model_cleanup_target.return_value["oss_key"] = path
            with patch.object(product_models, "get_config") as config:
                result = cleanup_product_model_assets(self.db, [3])
            self.assertEqual(result["status"], "pending")
            config.assert_not_called()
        self.db.mark_product_model_storage_deleted.assert_not_called()

    def test_retry_uses_only_database_candidates(self):
        self.db.product_model_cleanup_candidates.return_value = [4]
        with patch("src.services.business.product_models.cleanup_model_object", return_value=True):
            self.assertEqual(retry_product_model_cleanup(self.db, 10)["asset_ids"], [4])
        self.db.product_model_cleanup_candidates.assert_called_once_with(10)

    def test_retry_command_help_and_timer_are_standalone(self):
        root = Path(__file__).resolve().parents[1]
        result = subprocess.run([sys.executable, "scripts/ops/cleanup_product_models.py", "--help"], cwd=root, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        service = (root / "deploy/systemd/sjagent-product-model-cleanup.service").read_text()
        timer = (root / "deploy/systemd/sjagent-product-model-cleanup.timer").read_text()
        self.assertIn("cleanup_product_models.py", service)
        self.assertIn("OnUnitActiveSec=", timer)

    def test_retry_command_reports_status_and_failure_exit_code_without_secrets(self):
        from scripts.ops.cleanup_product_models import main
        for status, expected in (("deleted", 0), ("not_required", 0), ("pending", 1)):
            output = io.StringIO()
            with patch("src.engine.native_db.get_native_db_client", return_value=self.db), \
                 patch("src.services.business.product_model_cleanup.retry_product_model_cleanup", return_value={"status": status}) as retry, \
                 patch("dotenv.load_dotenv"), redirect_stdout(output):
                self.assertEqual(main(["--limit", "12"]), expected)
            retry.assert_called_once_with(self.db, 12)
            self.assertEqual(json.loads(output.getvalue())["status"], status)
        output = io.StringIO()
        with patch("src.engine.native_db.get_native_db_client", side_effect=RuntimeError("secret connection details")), \
             patch("dotenv.load_dotenv"), redirect_stdout(output):
            self.assertEqual(main([]), 1)
        self.assertNotIn("secret connection details", output.getvalue())


class NativeCleanupEligibilityTest(unittest.TestCase):
    def setUp(self):
        fixture = native_models.NativeProductModelsTest()
        fixture.setUp()
        self.db, self.connection = fixture.client, fixture.connection
        self.asset = fixture.record()
        self.fixture = fixture

    def test_staged_live_history_and_bound_tombstone_are_not_cleanup_targets(self):
        self.assertIsNone(self.db.product_model_cleanup_target(self.asset["id"]))
        self.fixture.save(self.asset["id"])
        self.assertIsNone(self.db.product_model_cleanup_target(self.asset["id"]))
        row = self.connection.state["assets"][self.asset["id"]]
        row["deleted_at"] = "2026-11-04 20:00:00"
        self.assertIsNone(self.db.product_model_cleanup_target(self.asset["id"]))
        row["deleted_at"] = None
        self.connection.state["bindings"].clear()
        self.assertIsNone(self.db.product_model_cleanup_target(self.asset["id"]))

    def test_cleanup_locks_spu_then_asset_then_binding_and_marks_success(self):
        self.fixture.save(self.asset["id"])
        self.fixture.save(None)
        self.connection.statements.clear()
        self.assertEqual(self.db.product_model_cleanup_target(self.asset["id"])["id"], self.asset["id"])
        locks = [sql for sql, _ in self.connection.statements if "FOR UPDATE" in sql]
        self.assertIn("FROM product_spu", locks[0])
        self.assertIn("FROM product_model_asset", locks[1])
        self.assertIn("FROM product_model_binding", locks[2])
        self.db.mark_product_model_storage_deleted(self.asset["id"])
        self.assertIsNotNone(self.connection.state["assets"][self.asset["id"]]["storage_deleted_at"])

    def test_acknowledgement_never_marks_live_bound_or_missing_asset(self):
        self.assertFalse(self.db.mark_product_model_storage_deleted(self.asset["id"]))
        self.assertFalse(self.db.mark_product_model_storage_deleted(999))
        self.fixture.save(self.asset["id"])
        self.connection.state["assets"][self.asset["id"]]["deleted_at"] = "2026-11-04 20:00:00"
        self.assertFalse(self.db.mark_product_model_storage_deleted(self.asset["id"]))
        self.assertIsNone(self.connection.state["assets"][self.asset["id"]]["storage_deleted_at"])

    def test_retry_query_excludes_live_history_pending_uploads_completed_and_bound(self):
        self.db.query = Mock(return_value=[{"id": 7}])
        self.assertEqual(self.db.product_model_cleanup_candidates(15), [7])
        sql, params = self.db.query.call_args.args
        for clause in ("a.deleted_at IS NOT NULL", "a.storage_deleted_at IS NULL", "a.origin_spu_id IS NOT NULL", "NOT EXISTS", "REGEXP", "product_models/"):
            self.assertIn(clause, sql)
        self.assertEqual(params, (15,))
        for invalid in (True, 0, 1001, "100"):
            with self.assertRaises(ValueError):
                self.db.product_model_cleanup_candidates(invalid)
