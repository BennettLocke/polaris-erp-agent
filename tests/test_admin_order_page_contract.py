from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class AdminOrderPageContractTest(unittest.TestCase):
    def test_react_order_page_follows_order_handbook_contract(self):
        app_source = (ROOT / "apps" / "admin" / "src" / "App.tsx").read_text(encoding="utf-8")
        api_source = (ROOT / "apps" / "admin" / "src" / "api.ts").read_text(encoding="utf-8")
        type_source = (ROOT / "apps" / "admin" / "src" / "types.ts").read_text(encoding="utf-8")
        order_page_path = ROOT / "apps" / "admin" / "src" / "components" / "business" / "orders" / "orders-page.tsx"
        order_index_path = ROOT / "apps" / "admin" / "src" / "components" / "business" / "orders" / "index.ts"
        http_source = (ROOT / "src" / "channels" / "http_api" / "__init__.py").read_text(encoding="utf-8")
        style_source = (ROOT / "apps" / "admin" / "src" / "styles.css").read_text(encoding="utf-8")
        self.assertTrue(order_page_path.exists(), "OrdersPage must live in components/business/orders")
        self.assertTrue(order_index_path.exists(), "OrdersPage must be exported from a local index.ts")
        order_source = order_page_path.read_text(encoding="utf-8")
        order_index = order_index_path.read_text(encoding="utf-8")

        self.assertIn('from "./components/business/orders"', app_source)
        self.assertIn("<OrdersPage user={user} />", app_source)
        self.assertIn("user.workorder_scopes", order_source)
        self.assertLess(order_source.index("礼盒制作（UV）"), order_source.index("包茶工单"))
        self.assertLess(order_source.index("包茶工单"), order_source.index("提袋印刷"))
        self.assertIn('"orders"', app_source)
        self.assertIn('route === "workflow"', app_source)
        self.assertIn('{ key: "orders", label: "制作工单"', app_source)
        self.assertNotIn('label: "工作流"', app_source)
        self.assertIn('export { OrdersPage } from "./orders-page"', order_index)

        for type_name in [
            "ProcessOrderRaw",
            "ProcessOrder",
            "ProcessOrderListResult",
            "ProcessOrderPayload",
            "ProcessOrderStatusPayload",
        ]:
            self.assertIn(f"export type {type_name}", type_source)

        for method, endpoint in [
            ("workflowOrders", "/api/workflow/orders"),
            ("saveWorkflowOrder", "/api/workflow/orders"),
            ("updateWorkflowOrderStatus", "/api/workflow/orders/${id}/status"),
            ("deleteWorkflowOrder", "/api/workflow/orders/${id}"),
        ]:
            self.assertIn(method, api_source)
            self.assertIn(endpoint, api_source)
        self.assertIn('params.set("filter"', api_source)
        self.assertNotIn('params.set("status", query.filter', api_source)

        for component_name in [
            "OrdersPage",
            "OrdersSummaryStrip",
            "OrdersBoard",
            "OrdersTable",
            "OrderNotice",
            "OrderThumbnail",
            "OrderImageDialog",
            "OrderFormDialog",
            "OrderDetailDialog",
            "OrderDeleteDialog",
            "normalizeProcessOrder",
            "parseOrderImages",
        ]:
            self.assertIn(component_name, order_source)

        for shadcn_component in [
            "Tabs",
            "DialogContent",
            "DialogTitle",
            "AlertDialogContent",
            "Table",
            "Switch",
            "Skeleton",
            "Empty",
            "FieldGroup",
        ]:
            self.assertIn(shadcn_component, order_source)

        self.assertIn("卡片", order_source)
        self.assertIn("明细表", order_source)
        self.assertIn("待制作", order_source)
        self.assertIn("待配送", order_source)
        for old_limit in ("RECENT_COMPLETED_DAYS", "GROUP_PAGE_SIZE", "groupPages"):
            self.assertNotIn(old_limit, order_source)
        for feature in ("pageCount", "summary: true", "OrderProgress", "screen_print",
                        "sales_no", "wo-drawer", "3D 设计稿直览", "客户档案卡", "下一阶段接入"):
            self.assertIn(feature, order_source)
        self.assertIn('useState<ProcessOrderFilter>("all")', order_source)
        self.assertIn('useState<OrdersView>("board")', order_source)
        self.assertIn('["已下单", "待制作", "制作完成", "待配送", "已完成"]', order_source)
        self.assertIn('params.set("summary", "1")', api_source)
        self.assertIn('params.set("screen_print", "1")', api_source)
        self.assertIn("order-image-dialog", order_source)
        self.assertIn("order-image-thumbs", order_source)
        self.assertIn("onOpenImages", order_source)
        self.assertIn("event.stopPropagation()", order_source)
        self.assertNotIn("其他进行中", order_source)
        self.assertNotIn('"other"', order_source)
        self.assertIn("order_type", order_source)
        self.assertIn("completed", order_source)
        self.assertIn("raw.order_type", order_source)
        self.assertIn("order_images", order_source)
        self.assertIn("is_made", order_source)
        self.assertIn("is_delivered", order_source)
        self.assertIn('field: "stage"', order_source)
        self.assertIn("workflowOrders(query", order_source)
        self.assertIn("updateWorkflowOrderStatus", order_source)
        self.assertIn("saveWorkflowOrder", order_source)
        self.assertIn("deleteWorkflowOrder", order_source)
        self.assertIn("stats-grid", order_source)
        self.assertIn("orders-toast-viewport", order_source)
        self.assertIn("orders-toast", order_source)
        self.assertIn('role="status"', order_source)
        self.assertIn('window.setTimeout(() => setNotice(""), 2400)', order_source)
        self.assertNotIn('<div className="form-success">{notice}</div>', order_source)
        self.assertNotIn("orders-inline-notice", order_source)
        self.assertIn(".orders-toast-viewport", style_source)
        toast_style = style_source.split(".orders-toast-viewport", 1)[1].split(".orders-toast", 1)[0]
        self.assertIn("position: fixed", toast_style)
        self.assertIn("right: 24px", toast_style)
        self.assertIn("bottom: 24px", toast_style)
        self.assertIn("cards-grid", order_source)
        self.assertIn("card-media", order_source)
        self.assertIn("wo-card", order_source)
        self.assertIn("tbl-thumb", order_source)
        self.assertIn("table-wrap", order_source)
        self.assertIn("primaryImageUrl", order_source)
        self.assertIn("order.imageUrls[0]", order_source)
        self.assertNotIn("不会扣库存", order_source)
        self.assertNotIn("SheetContent", order_source)
        self.assertNotIn("SheetTitle", order_source)
        self.assertNotIn("OrderDetailSheet", order_source)
        self.assertNotIn(" 图", order_source)
        self.assertNotIn("<select", order_source)
        self.assertNotIn("<button", order_source)
        self.assertNotIn("<input", order_source)
        self.assertNotIn("window.confirm", order_source)

        self.assertIn('@app.route("/api/workflow/orders", methods=["GET", "POST"])', http_source)
        self.assertIn('@app.route("/api/workflow/orders/<int:order_id>/status", methods=["POST"])', http_source)
        self.assertIn('@app.route("/api/workflow/orders/<int:order_id>", methods=["DELETE"])', http_source)
        self.assertIn('request.args.get("filter"', http_source)

    def test_order_form_can_save_images_made_and_delivery_fields(self):
        api_source = (ROOT / "apps" / "admin" / "src" / "api.ts").read_text(encoding="utf-8")
        type_source = (ROOT / "apps" / "admin" / "src" / "types.ts").read_text(encoding="utf-8")
        order_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "orders" / "orders-page.tsx"
        ).read_text(encoding="utf-8")
        http_source = (ROOT / "src" / "channels" / "http_api" / "__init__.py").read_text(encoding="utf-8")
        service_source = (ROOT / "src" / "services" / "business" / "workflow.py").read_text(encoding="utf-8")
        db_source = (ROOT / "src" / "engine" / "native_db.py").read_text(encoding="utf-8")
        form_state = order_source.split("type OrderFormState = {", 1)[1].split("};", 1)[0]
        payload_source = order_source.split("function payloadFromForm", 1)[1].split("function primaryImageUrl", 1)[0]
        form_dialog_source = order_source.split("function OrderFormDialog", 1)[1].split("function OrderImageDialog", 1)[0]

        for field in ["made: boolean", "delivered: boolean", "imageUrls: string[]"]:
            self.assertIn(field, form_state)

        self.assertIn("uploadWorkflowOrderImage", api_source)
        self.assertIn("/api/workflow/images/upload", api_source)
        self.assertIn("uploadWorkflowOrderImage: (file: File)", api_source)
        self.assertIn("is_made?: number", type_source)
        self.assertIn("is_delivered?: number", type_source)

        self.assertIn("order-form-image-grid", form_dialog_source)
        self.assertIn("order-form-image-upload", form_dialog_source)
        self.assertIn("onUploadImage", form_dialog_source)
        self.assertIn("onRemoveImage", form_dialog_source)
        self.assertIn("api.uploadWorkflowOrderImage(file)", order_source)
        self.assertIn("imageUrls: order.imageUrls", order_source)
        self.assertIn("imageUrls: []", order_source)

        self.assertIn("order_images: form.imageUrls", payload_source)
        self.assertIn("is_made: form.made ? 1 : 0", payload_source)
        self.assertIn("is_delivered: form.delivered ? 1 : 0", payload_source)
        self.assertIn("id: order?.id || undefined", payload_source)
        self.assertIn('order_id=body.get("id") or body.get("order_id")', http_source)
        self.assertIn('"remark": row.get("remark") or ""', http_source)
        self.assertIn('"remark": row.get("remark") or ""', db_source)

        self.assertIn('is_made = body.get("is_made") if "is_made" in body else None', http_source)
        self.assertIn('is_delivered = body.get("is_delivered") if "is_delivered" in body else None', http_source)
        self.assertIn("is_made=is_made", http_source)
        self.assertIn("is_delivered=is_delivered", http_source)
        self.assertIn("is_made: int | None = None", service_source)
        self.assertIn("is_delivered: int | None = None", service_source)
        self.assertIn("is_made=is_made", service_source)
        self.assertIn("is_delivered=is_delivered", service_source)
        self.assertIn("is_made: int | None = None", db_source)
        self.assertIn("is_delivered: int | None = None", db_source)
        self.assertIn("COALESCE(%s, is_made)", db_source)
        self.assertIn("COALESCE(%s, is_delivered)", db_source)


if __name__ == "__main__":
    unittest.main()
