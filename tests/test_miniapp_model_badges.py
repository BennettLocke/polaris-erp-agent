"""Isolated regression coverage using production AST definitions and in-memory SQL.

No app imports, server connection, or persistent database writes are required.
Run: python -m unittest discover -s tests -p test_miniapp_model_badges.py -v
"""

import ast
import copy
import json
import sqlite3
import unittest
from pathlib import Path
from unittest.mock import Mock


ROOT = Path(__file__).resolve().parents[1]


def load_definitions(relative_path, *, functions=(), class_name=None, methods=()):
    """Compile selected definitions unchanged, excluding app startup/imports."""
    path = ROOT / relative_path
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    body = [node for node in tree.body
            if isinstance(node, ast.FunctionDef) and node.name in functions]
    if class_name:
        original = next(node for node in tree.body
                        if isinstance(node, ast.ClassDef) and node.name == class_name)
        selected = [node for node in original.body
                    if isinstance(node, ast.FunctionDef) and node.name in methods]
        body.append(ast.ClassDef(name=class_name, bases=[], keywords=[],
                                 body=selected or [ast.Pass()], decorator_list=[]))
    module = ast.Module(body=[ast.ImportFrom(module="__future__", names=[
        ast.alias(name="annotations")], level=0), *body], type_ignores=[])
    namespace = {"json": json}
    exec(compile(ast.fix_missing_locations(module), str(path), "exec"), namespace)
    return namespace


class MiniappModelBadgeTest(unittest.TestCase):
    def setUp(self):
        native = load_definitions(
            "src/engine/native_db.py", functions=("_json_loads",),
            class_name="NativeDBClient", methods=(
                "_product_model_positive_id", "_product_model_asset_dict",
                "product_model_for_spu", "product_model_spu_ids",
            ),
        )
        self.db = native["NativeDBClient"]()
        self.connection = sqlite3.connect(":memory:")
        self.addCleanup(self.connection.close)
        self.connection.row_factory = sqlite3.Row
        # Match the MySQL functions used by the model visibility join. SQLite's
        # built-in JSON_EXTRACT would turn false into 0 instead of "false".
        def extract(value, path):
            field = json.loads(value).get(path[2:]) if value else None
            return json.dumps(field) if isinstance(field, bool) else field

        self.connection.create_function("JSON_EXTRACT", 2, extract)
        self.connection.create_function("JSON_UNQUOTE", 1, lambda value: value)
        self.connection.create_function("CONCAT", 2, lambda a, b: f"{a}{b}")
        self.connection.executescript("""
            CREATE TABLE system_setting (setting_key TEXT PRIMARY KEY, setting_value TEXT);
            CREATE TABLE product_spu (id INTEGER PRIMARY KEY, deleted_at TEXT);
            CREATE TABLE product_model_asset (
                id INTEGER PRIMARY KEY, deleted_at TEXT, url TEXT, materials_json TEXT,
                sha256 TEXT DEFAULT 'model-hash'
            );
            CREATE TABLE product_model_binding (spu_id INTEGER, model_asset_id INTEGER);
            INSERT INTO product_spu VALUES
                (10, NULL), (11, NULL), (12, NULL), (13, 'deleted'),
                (14, NULL), (15, NULL), (16, NULL), (99, NULL);
            INSERT INTO product_model_asset (id, deleted_at, url, materials_json) VALUES
                (1, NULL, 'private-model.glb', '[]'),
                (2, 'deleted', 'deleted-model.glb', '[]'),
                (3, NULL, 'deleted-spu-model.glb', '[]'),
                (4, NULL, '', '[]'),
                (5, NULL, NULL, '[]');
            INSERT INTO product_model_binding VALUES
                (10, 1), (11, 2), (13, 3), (14, 999), (15, 4), (16, 5), (17, 1), (99, 1);
        """)
        self.queries = []

        def query(sql, params=()):
            self.queries.append((sql, tuple(params)))
            cursor = self.connection.execute(sql.replace("%s", "?"), tuple(params))
            return [dict(row) for row in cursor.fetchall()]

        self.db.query = query
        service = load_definitions(
            "src/services/business/products.py", class_name="ProductService",
            methods=("model_spu_ids",),
        )
        self.service = service["ProductService"]()
        self.service.db = self.db
        self.api = load_definitions(
            "src/channels/http_api/__init__.py", functions=(
                "_safe_json", "_as_money", "_mini_int", "_mini_unique_images",
                "_mini_param", "_mini_product_params", "_mini_product_url",
                "_mini_product_content", "_mini_product_payload", "_mini_product_page_data",
            ),
        )
        self.api["get_product_service"] = Mock(return_value=self.service)

    def batch(self, ids):
        method = getattr(self.db, "product_model_spu_ids", None)
        self.assertTrue(callable(method), "missing batch model-presence query")
        return method(ids)

    def page(self, items, total=47, page=2, page_size=10):
        return self.api["_mini_product_page_data"](items, total, page, page_size)

    def test_batch_matches_public_detail_model_availability(self):
        ids = [10, 11, 12, 13, 14, 15, 16, 17, 99]
        present = self.batch(ids)
        self.assertEqual(len(self.queries), 1)
        expected = {spu_id for spu_id in ids
                    if bool((self.db.product_model_for_spu(spu_id) or {}).get("url"))}
        self.assertEqual(present, expected)
        self.assertEqual(present, {10, 99})

    def test_empty_and_null_urls_have_no_badge_despite_effective_binding(self):
        for spu_id in (15, 16):
            with self.subTest(spu_id=spu_id):
                detail = self.db.product_model_for_spu(spu_id)
                self.assertIsInstance(detail, dict)
                self.assertFalse(bool(detail.get("url")))
                self.assertEqual(self.batch([spu_id]), set())

    def test_visibility_only_applies_to_matching_product_and_model_revision(self):
        for sha, visible, hidden in (("model-hash", False, True), ("old-hash", False, False),
                                     ("model-hash", True, False)):
            with self.subTest(sha=sha, visible=visible):
                setting = {"spuId": 10, "sha256": sha, "visible": visible}
                self.connection.execute(
                    "INSERT OR REPLACE INTO system_setting VALUES ('proof_model_v1_1', ?)",
                    (json.dumps(setting),),
                )
                self.assertEqual(self.batch([10, 99]), {99} if hidden else {10, 99})
                self.assertEqual(self.db.product_model_for_spu(10).get("_hide_mini", False), hidden)
                self.assertNotIn("_hide_mini", self.db.product_model_for_spu(99))

    def test_batch_deduplicates_ids_and_selects_only_spu_ids(self):
        self.assertEqual(self.batch(iter([15, 16, 10, 10, 12])), {10})
        self.assertEqual(len(self.queries), 1)
        sql, params = self.queries[0]
        self.assertEqual(params, (10, 12, 15, 16))
        self.assertEqual(" ".join(sql.split()).split(" FROM ")[0], "SELECT b.spu_id")
        self.assertEqual(sql.count("%s"), 4)

    def test_empty_batch_has_no_database_query(self):
        self.assertEqual(self.batch([]), set())
        self.assertEqual(self.queries, [])

    def test_batch_uses_same_positive_id_validation_as_detail(self):
        for value in (0, -1, True, "10", None, 1.5):
            with self.subTest(value=value):
                method = getattr(self.db, "product_model_spu_ids", None)
                self.assertTrue(callable(method), "missing batch model-presence query")
                with self.assertRaises(ValueError):
                    method([10, value])
        self.assertEqual(self.queries, [])

    def test_batch_database_errors_are_not_silently_reported_as_false(self):
        self.db.query = Mock(side_effect=RuntimeError("missing schema"))
        method = getattr(self.db, "product_model_spu_ids", None)
        self.assertTrue(callable(method), "missing batch model-presence query")
        with self.assertRaisesRegex(RuntimeError, "missing schema"):
            method([10])

    def test_service_preserves_database_layer(self):
        method = getattr(self.service, "model_spu_ids", None)
        self.assertTrue(callable(method), "missing service batch facade")
        self.db.product_model_spu_ids = Mock(return_value={10})
        self.assertEqual(method([10, 12]), {10})
        self.db.product_model_spu_ids.assert_called_once_with([10, 12])

    def test_page_has_boolean_flags_and_same_spu_skus_agree(self):
        items = [{"id": sku, "spu_id": spu, "has_model": spu != 10}
                 for sku, spu in ((20, 10), (21, "10"), (22, 11), (23, 12),
                                  (24, 13), (25, 14), (26, 15), (27, None),
                                  (28, -1), (29, "bad"), (30, 16))]
        before = copy.deepcopy(items)
        result = self.page(items)
        self.assertEqual([row.get("has_model") for row in result["data"]],
                         [True, True, False, False, False, False, False, False, False, False, False])
        self.assertTrue(all(type(row["has_model"]) is bool for row in result["data"]))
        self.assertEqual(items, before)
        self.assertEqual(len(self.queries), 1)
        self.assertEqual(self.queries[0][1], (10, 11, 12, 13, 14, 15, 16))

    def test_page_preserves_order_count_and_pagination(self):
        result = self.page([{"id": 30, "spu_id": 12}, {"id": 20, "spu_id": 10}])
        self.assertEqual([row["id"] for row in result["data"]], [30, 20])
        self.assertEqual({key: value for key, value in result.items() if key != "data"}, {
            "current_page": 2, "per_page": 10, "total": 47,
            "last_page": 5, "page_total": 5,
        })

    def test_page_uses_one_query_and_never_hydrates_details_or_models(self):
        self.db.product_model_for_spu = Mock(side_effect=AssertionError("N+1 model lookup"))
        self.service.info = Mock(side_effect=AssertionError("N+1 detail lookup"))
        result = self.page([{"id": index, "spu_id": 10} for index in range(100)])
        self.assertTrue(all(row.get("has_model") is True for row in result["data"]))
        self.assertEqual(len(self.queries), 1)
        self.assertEqual(self.queries[0][1], (10,))
        self.service.info.assert_not_called()
        self.db.product_model_for_spu.assert_not_called()

    def test_page_only_adds_presence_not_model_metadata(self):
        model = {"id": 1, "url": "private-model.glb", "oss_key": "private-key",
                 "materials": [{"index": 0, "name": "private-material"}],
                 "uploaded_by": 7, "sha256": "private-hash"}
        item = {"id": 20, "spu_id": 10, "model": model,
                "model_config": {"private-config": True},
                "product_group_data": [{"id": 21, "model": model, "model_config": {}}]}
        before = copy.deepcopy(item)
        row = self.page([item])["data"][0]
        self.assertIs(row.get("has_model"), True)
        for field in ("model", "model_config", "model_url", "materials", "oss_key"):
            self.assertNotIn(field, row)
        self.assertNotIn("private-", json.dumps(row))
        self.assertEqual(item, before)

    def test_empty_page_never_gets_service_or_queries_database(self):
        result = self.page([], total=0)
        self.assertEqual(result["data"], [])
        self.assertEqual(result["last_page"], 0)
        self.api["get_product_service"].assert_not_called()
        self.assertEqual(self.queries, [])

    def test_missing_spu_does_not_fall_back_to_sku_id(self):
        result = self.page([{"id": 10}, {"id": 15, "spu_id": 0}])
        self.assertEqual([row.get("has_model") for row in result["data"]], [False, False])
        self.api["get_product_service"].assert_not_called()
        self.assertEqual(self.queries, [])

    def test_list_payload_defaults_false_without_hydrating_model(self):
        row = self.api["_mini_product_payload"]({"id": 20, "model": {"url": "private"}},
                                                  list_item=True)
        self.assertIs(row.get("has_model"), False)
        self.assertNotIn("model", row)
        self.api["get_product_service"].assert_not_called()


if __name__ == "__main__":
    unittest.main()
