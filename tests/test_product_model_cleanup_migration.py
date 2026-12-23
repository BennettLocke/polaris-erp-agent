"""The cleanup acknowledgement is additive, explicit and MySQL 5.7 safe."""
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock


class ModelCleanupMigrationTest(unittest.TestCase):
    def test_direct_help_does_not_connect(self):
        result = subprocess.run([sys.executable, "scripts/migrations/migrate_product_model_cleanup.py", "--help"],
            cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_adds_only_missing_nullable_datetime_without_touching_history(self):
        from scripts.migrations.migrate_product_model_cleanup import migrate
        cursor = Mock()
        cursor.fetchone.side_effect = [None, {"DATA_TYPE": "datetime", "IS_NULLABLE": "YES"}]
        self.assertTrue(migrate(cursor))
        self.assertFalse(migrate(cursor))
        statements = [call.args[0] for call in cursor.execute.call_args_list]
        self.assertEqual(sum("ALTER TABLE" in sql for sql in statements), 1)
        self.assertIn("storage_deleted_at DATETIME NULL", statements[1])
        self.assertNotIn("IF NOT EXISTS", statements[1])
        self.assertFalse(any("UPDATE " in sql or "DELETE " in sql or "DROP " in sql for sql in statements))

    def test_incompatible_column_aborts(self):
        from scripts.migrations.migrate_product_model_cleanup import migrate
        for kind, nullable in (("varchar", "YES"), ("datetime", "NO")):
            cursor = Mock()
            cursor.fetchone.return_value = {"DATA_TYPE": kind, "IS_NULLABLE": nullable}
            with self.assertRaises(ValueError):
                migrate(cursor)
            self.assertEqual(cursor.execute.call_count, 1)

    def test_fresh_schema_has_nullable_storage_acknowledgement(self):
        schema = (Path(__file__).resolve().parents[1] / "database/schema/005_product_models.sql").read_text(encoding="utf-8")
        self.assertIn("storage_deleted_at DATETIME NULL", schema)
