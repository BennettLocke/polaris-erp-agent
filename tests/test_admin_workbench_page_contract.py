from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


def extract_function_section(source: str, name: str) -> str:
    signature_index = source.index(f"function {name}(")
    paren_depth = 0
    body_start = -1
    for index in range(source.index("(", signature_index), len(source)):
        char = source[index]
        if char == "(":
            paren_depth += 1
        elif char == ")":
            paren_depth -= 1
        elif char == "{" and paren_depth == 0:
            body_start = index
            break
    if body_start < 0:
        raise AssertionError(f"Could not find body for function {name}")
    depth = 0
    for index in range(body_start, len(source)):
        char = source[index]
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return source[signature_index:index + 1]
    raise AssertionError(f"Could not extract function {name}")


class AdminWorkbenchPageContractTest(unittest.TestCase):
    def test_admin_home_is_ai_workbench_not_dashboard(self):
        app_source = (ROOT / "apps" / "admin" / "src" / "App.tsx").read_text(encoding="utf-8")
        api_source = (ROOT / "apps" / "admin" / "src" / "api.ts").read_text(encoding="utf-8")
        types_source = (ROOT / "apps" / "admin" / "src" / "types.ts").read_text(encoding="utf-8")
        workbench_page_path = ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        workbench_index_path = ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "index.ts"

        self.assertTrue(workbench_page_path.exists(), "WorkbenchPage must live in components/business/workbench")
        self.assertTrue(workbench_index_path.exists(), "WorkbenchPage must be exported from a local index.ts")

        workbench_source = workbench_page_path.read_text(encoding="utf-8")
        workbench_index = workbench_index_path.read_text(encoding="utf-8")

        self.assertIn('from "./components/business/workbench"', app_source)
        self.assertIn("<WorkbenchPage canViewData={canViewData} />", app_source)
        self.assertIn('dashboard: { title: "工作台", desc: "AI 对话、结构化确认和最近业务记录。"', app_source)
        self.assertNotIn("function DashboardCards", app_source)
        self.assertNotIn("function RecentList", app_source)
        self.assertIn('export { WorkbenchPage } from "./workbench-page"', workbench_index)

        for type_name in [
            "AgentSessionSnapshot",
            "AgentChatResponse",
            "AgentHistoryResult",
            "AgentImageUploadResult",
        ]:
            self.assertIn(type_name, types_source)

        for api_method in [
            "agentChat",
            "agentHistory",
            "updateSessionPending",
            "uploadAgentImage",
            "uploadAgentImages",
            "dashboardSummary",
        ]:
            self.assertIn(api_method, api_source)

        for endpoint in [
            '"/api/agent/chat"',
            '"/api/session/pending"',
            '"/api/images/upload"',
            '"/api/images/upload-batch"',
            '"/api/agent/history',
        ]:
            self.assertIn(endpoint, api_source)

    def test_workbench_reads_hot_products_for_dashboard_preview(self):
        api_source = (ROOT / "apps" / "admin" / "src" / "api.ts").read_text(encoding="utf-8")
        types_source = (ROOT / "apps" / "admin" / "src" / "types.ts").read_text(encoding="utf-8")
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        styles_source = (ROOT / "apps" / "admin" / "src" / "styles.css").read_text(encoding="utf-8")

        self.assertIn("AnalyticsHotProduct", types_source)
        self.assertIn("AnalyticsHotProductsResult", types_source)
        self.assertIn("analyticsHotProducts", api_source)
        self.assertIn('"/api/analytics/hot-products"', api_source)
        self.assertIn("hotProducts", workbench_source)
        self.assertIn("setHotProducts", workbench_source)
        self.assertIn("HotProductsMiniPanel", workbench_source)
        self.assertIn('api.analyticsHotProducts({ period: "7d", limit: 5 })', workbench_source)
        self.assertIn("workbench-hot-products", workbench_source)
        self.assertIn(".workbench-hot-products", styles_source)

    def test_workbench_refreshes_dashboard_summary_realtime(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        workbench_section = extract_function_section(workbench_source, "WorkbenchPage")

        self.assertIn("DASHBOARD_SUMMARY_REFRESH_MS", workbench_source)
        self.assertIn("refreshSummary", workbench_section)
        self.assertIn("window.setInterval", workbench_section)
        self.assertIn("window.addEventListener(\"focus\"", workbench_section)
        self.assertIn("document.addEventListener(\"visibilitychange\"", workbench_section)
        self.assertIn("document.hidden", workbench_section)

    def test_workbench_new_session_resets_conversation_state(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        new_session_section = extract_function_section(workbench_source, "createNewSession")

        for statement in [
            "setSessionId(next)",
            "setMessages([WELCOME_MESSAGE])",
            "setBusinessHistory([])",
            "setSessionSnapshot(null)",
            "setResultDialog(null)",
            "setInput(\"\")",
            "setFiles([])",
            "setError(\"\")",
            "setConfirmOpen(false)",
            "setConfirming(false)",
        ]:
            self.assertIn(statement, new_session_section)

    def test_workbench_only_renders_real_image_urls_as_images(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        image_line_section = extract_function_section(workbench_source, "isImageLine")

        self.assertIn('if (clean.startsWith("/api/images/file/")) return true;', image_line_section)
        self.assertIn('if (!clean.startsWith("http://") && !clean.startsWith("https://")) return false;', image_line_section)
        self.assertIn('/\\.(png|jpe?g|webp|gif)(\\?.*)?$/i.test(clean)', image_line_section)
        self.assertNotIn('return clean.startsWith("/api/images/file/") || /\\.(png|jpe?g|webp|gif)(\\?.*)?$/i.test(clean);', image_line_section)

    def test_workbench_shows_ordered_image_attachment_thumbnails(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        styles_source = (ROOT / "apps" / "admin" / "src" / "styles.css").read_text(encoding="utf-8")

        self.assertIn("function WorkbenchAttachmentPreview", workbench_source)
        self.assertIn("URL.createObjectURL(file)", workbench_source)
        self.assertIn("URL.revokeObjectURL(objectUrl)", workbench_source)
        self.assertIn('className="workbench-attachment-index"', workbench_source)
        self.assertIn("<WorkbenchAttachmentPreview", workbench_source)
        self.assertIn(".workbench-attachment-preview", styles_source)
        self.assertIn(".workbench-attachment-index", styles_source)

    def test_workbench_attachment_thumbnails_open_a_centered_image_dialog(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        styles_source = (ROOT / "apps" / "admin" / "src" / "styles.css").read_text(encoding="utf-8")

        self.assertIn("function WorkbenchAttachmentImageDialog", workbench_source)
        self.assertIn('className="workbench-attachment-image-dialog"', workbench_source)
        self.assertIn('aria-label="上一张图片"', workbench_source)
        self.assertIn('aria-label="下一张图片"', workbench_source)
        self.assertIn("onPreview", workbench_source)
        self.assertIn("disabled={isSending}", workbench_source)
        self.assertIn("URL.revokeObjectURL(url)", workbench_source)
        self.assertIn(".workbench-attachment-image-dialog", styles_source)
        self.assertIn("width: 72px;", styles_source)
        self.assertIn("height: 72px;", styles_source)

    def test_workbench_uses_dialog_input_and_agent_sections(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        styles_source = (ROOT / "apps" / "admin" / "src" / "styles.css").read_text(encoding="utf-8")

        for component_name in [
            "WorkbenchPage",
            "WorkbenchStatusStrip",
            "ConversationPanel",
            "MessageList",
            "CommandStrip",
            "ChatComposer",
            "WorkbenchResultDialog",
            "AgentResultDialog",
            "InventoryResultDialog",
            "ImageOcrResultDialog",
            "PendingStatusCard",
            "BusinessContextPanel",
            "AgentConfirmDialog",
        ]:
            self.assertIn(component_name, workbench_source)

        for ui_component in [
            "Card",
            "Badge",
            "Button",
            "Input",
            "ScrollArea",
            "DialogContent",
            "DialogTitle",
            "Skeleton",
            "Empty",
        ]:
            self.assertIn(ui_component, workbench_source)

        for label in [
            "AI 业务工作台",
            "最近业务记录",
            "结构化确认",
            "上传图片",
            "确认执行",
            "新会话",
        ]:
            self.assertIn(label, workbench_source)

        for label in [
            "agent-result-dialog",
            "inventory-result-dialog",
            "image-ocr-result-dialog",
            "workbench-result-dialog",
            "pending-status-card",
            "onOpenHistory",
        ]:
            self.assertIn(label, workbench_source)

        self.assertIn('className="workbench-chat-input"', workbench_source)
        self.assertIn(".conversation-panel .conversation-footer", styles_source)
        self.assertIn("grid-template-columns: 1fr", styles_source)
        self.assertIn("grid-template-columns: auto minmax(0, 1fr) auto", styles_source)
        self.assertIn(".workbench-composer-main {", styles_source)
        self.assertIn("width: 100%", styles_source)
        self.assertIn("height: 42px", styles_source)
        self.assertNotIn("Textarea", workbench_source)
        self.assertNotIn("rows={3}", workbench_source)
        self.assertNotIn(".workbench-composer-main .sj-textarea", styles_source)
        self.assertNotIn("max-height: 180px", styles_source)
        self.assertNotIn("function ExecutionPanel", workbench_source)
        self.assertNotIn("function PendingIntentCard", workbench_source)
        self.assertNotIn("Sheet", workbench_source)
        self.assertNotIn("Drawer", workbench_source)
        self.assertNotIn("window.alert", workbench_source)
        self.assertNotIn("window.confirm", workbench_source)

    def test_purchase_result_has_scoped_copy_button(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        styles_source = (ROOT / "apps" / "admin" / "src" / "styles.css").read_text(encoding="utf-8")
        result_table_section = extract_function_section(workbench_source, "ResultLineTable")
        extract_section = extract_function_section(workbench_source, "extractPurchaseResult")
        message_section = extract_function_section(workbench_source, "MessageBubble")
        copy_button_section = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "purchase-result" / "purchase-result-copy-button.tsx"
        ).read_text(encoding="utf-8")
        result_dialog_section = extract_function_section(workbench_source, "WorkbenchResultDialog")

        self.assertNotIn("purchaseResultFirstLine", result_table_section)
        self.assertNotIn("purchaseResultFirstLine", message_section)
        self.assertNotIn("<PurchaseResultCopyButton", result_table_section)
        self.assertNotIn("<PurchaseResultCopyButton", message_section)
        self.assertIn("<PurchaseResultCopyButton", result_dialog_section)
        self.assertIn('aria-label={copied ? "已复制" : "复制进货信息"}', copy_button_section)
        self.assertIn("复制进货信息", copy_button_section)
        self.assertIn("navigator.clipboard.writeText(text)", copy_button_section)
        self.assertIn('text={purchaseResult}', result_dialog_section)
        self.assertIn('response.indexOf("【进货结果】")', extract_section)
        self.assertIn('/\\n(?:开单成功|开单失败)/', extract_section)
        self.assertIn('line !== "【进货结果】"', result_table_section)
        self.assertLess(result_dialog_section.index("<PurchaseResultCopyButton"), result_dialog_section.index(">关闭</Button>"))
        self.assertNotIn(".workbench-result-copy", styles_source)
        self.assertNotIn(".workbench-message-purchase-title", styles_source)

    def test_workbench_confirm_dialog_uses_typed_business_sections(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        styles_source = (ROOT / "apps" / "admin" / "src" / "styles.css").read_text(encoding="utf-8")
        dialog_section = extract_function_section(workbench_source, "AgentConfirmDialog")

        for symbol in [
            "type PendingConfirmKind",
            "confirmKindForSession",
            "buildConfirmSections",
            "ConfirmSectionEditor",
            "confirm-section-title",
        ]:
            self.assertIn(symbol, workbench_source)

        for business_label in [
            "销售单明细",
            "调货明细",
            "进货明细",
            "盘点明细",
            "工作流订单",
            "商品匹配",
        ]:
            self.assertIn(business_label, workbench_source)

        self.assertIn("buildConfirmSections(session)", dialog_section)
        self.assertIn("<ConfirmSectionEditor", dialog_section)
        self.assertNotIn("flattenState(session?.state", dialog_section)

        for selector in [
            ".confirm-section-list",
            ".confirm-section-card",
            ".confirm-field-grid",
            ".confirm-section-title",
        ]:
            self.assertIn(selector, styles_source)

    def test_workbench_upload_keeps_image_visible_in_user_message(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        http_source = (ROOT / "src" / "channels" / "http_api" / "__init__.py").read_text(encoding="utf-8")
        upload_section = extract_function_section(workbench_source, "uploadImageFile")
        choose_section = extract_function_section(workbench_source, "chooseFiles")
        paste_section = extract_function_section(workbench_source, "handlePaste")

        self.assertIn("WORKBENCH_UPLOAD_ACCEPT", workbench_source)
        self.assertIn('".zip"', workbench_source)
        self.assertIn("function isWorkbenchUploadFile", workbench_source)
        self.assertIn("isZipUploadFile", workbench_source)
        self.assertIn("filter(isWorkbenchUploadFile)", choose_section)
        self.assertIn("filter(isWorkbenchUploadFile)", paste_section)
        self.assertIn("filter(isWorkbenchUploadFile)", workbench_source)
        self.assertIn('const userMessageId = appendMessage("user"', upload_section)
        self.assertIn("updateMessage(userMessageId", upload_section)
        self.assertIn("previewUrl", upload_section)
        self.assertIn("upload_label", http_source)
        self.assertIn("upload_user_text", http_source)
        self.assertIn("session.save_turn(upload_user_text, response_text)", http_source)

    def test_workbench_inventory_result_uses_inventory_cards(self):
        api_source = (ROOT / "apps" / "admin" / "src" / "api.ts").read_text(encoding="utf-8")
        types_source = (ROOT / "apps" / "admin" / "src" / "types.ts").read_text(encoding="utf-8")
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        styles_source = (ROOT / "apps" / "admin" / "src" / "styles.css").read_text(encoding="utf-8")

        self.assertIn("WorkbenchInventoryCard", types_source)
        self.assertIn("InventoryCardsResult", types_source)
        self.assertIn("inventoryCards", api_source)
        self.assertIn('"/api/inventory/cards"', api_source)
        self.assertIn("inventoryKeywordFromMessage", workbench_source)
        self.assertIn("loadInventoryCardsForMessage", workbench_source)
        self.assertIn("InventoryCardGrid", workbench_source)
        self.assertIn("inventoryCards", workbench_source)
        self.assertIn(".workbench-inventory-card-grid", styles_source)
        self.assertIn(".workbench-inventory-card", styles_source)

    def test_workbench_inventory_result_uses_dedicated_lookup_dialog(self):
        api_source = (ROOT / "apps" / "admin" / "src" / "api.ts").read_text(encoding="utf-8")
        types_source = (ROOT / "apps" / "admin" / "src" / "types.ts").read_text(encoding="utf-8")
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        styles_source = (ROOT / "apps" / "admin" / "src" / "styles.css").read_text(encoding="utf-8")

        self.assertIn("WorkbenchInventoryLookupRow", types_source)
        self.assertIn("InventoryLookupResult", types_source)
        self.assertIn("type InventoryLookupQuery", api_source)
        self.assertIn("inventoryLookup", api_source)
        self.assertIn('"/api/inventory/lookup"', api_source)
        self.assertIn("inventoryLookupQueryFromMessage", workbench_source)
        self.assertIn("loadInventoryLookupForMessage", workbench_source)
        self.assertIn("InventoryLookupTable", workbench_source)
        self.assertIn("inventoryLookup", workbench_source)
        self.assertIn("自己店里", workbench_source)
        self.assertIn("百鑫仓库", workbench_source)
        self.assertIn("inventoryLookupEmptyTitle", workbench_source)
        self.assertIn("暂无匹配库存", workbench_source)
        self.assertIn(".workbench-inventory-lookup-table", styles_source)
        self.assertIn(".workbench-inventory-lookup-zero", styles_source)
        self.assertIn(".sj-dialog-content.workbench-result-dialog", styles_source)
        self.assertIn("overflow-x: auto", styles_source)
        self.assertIn('<th>商品</th>', workbench_source)
        self.assertIn("{inventoryQuantityText(qty)} {unitName}", workbench_source)
        self.assertIn("{inventoryQuantityText(row.total_stock)} {row.unit_name || \"套\"}", workbench_source)
        self.assertNotIn("未编号", workbench_source)
        self.assertNotIn("piece_text || row.unit_name", workbench_source)

    def test_workbench_inventory_lookup_ignores_session_warehouse_when_message_unspecified(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        lookup_query = extract_function_section(workbench_source, "inventoryLookupQueryFromMessage")

        self.assertIn("const messageWarehouseId = inventoryWarehouseIdFromMessage(message)", lookup_query)
        self.assertIn("messageWarehouseId !== undefined ? messageWarehouseId : undefined", lookup_query)
        self.assertNotIn("textParam(params.warehouse_id) || inventoryWarehouseIdFromMessage(message)", lookup_query)

    def test_workbench_inventory_lookup_dialog_fills_default_warehouses_when_unscoped(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        table_section = extract_function_section(workbench_source, "InventoryLookupTable")

        self.assertIn("DEFAULT_INVENTORY_LOOKUP_WAREHOUSES", workbench_source)
        self.assertIn("inventoryLookupWarehouses(lookup, rows)", table_section)
        self.assertIn("if (lookup.warehouse_id !== undefined && lookup.warehouse_id !== null && lookup.warehouse_id !== \"\")", workbench_source)
        self.assertIn("自己店里", workbench_source)
        self.assertIn("百鑫仓库", workbench_source)

    def test_workbench_inventory_dialog_prefers_table_rows_from_agent_response(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        load_section = extract_function_section(workbench_source, "loadInventoryLookupForMessage")

        self.assertIn("inventoryLookupFromResponse(response, query)", load_section)
        self.assertIn("if (responseLookup) return responseLookup", load_section)
        self.assertIn("function inventoryLookupFromResponse", workbench_source)
        self.assertIn("normalizeInventoryWarehouseName", workbench_source)
        self.assertIn("line.split(\"|\")", workbench_source)
        self.assertIn("inventoryLookupFromResponse(", extract_function_section(workbench_source, "resultFromHistory"))

    def test_workbench_prefers_backend_inventory_lookup_payload(self):
        types_source = (ROOT / "apps" / "admin" / "src" / "types.ts").read_text(encoding="utf-8")
        http_source = (ROOT / "src" / "channels" / "http_api" / "__init__.py").read_text(encoding="utf-8")
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        send_section = extract_function_section(workbench_source, "sendTextMessage")

        self.assertIn("inventory_lookup?: InventoryLookupResult | null", types_source)
        self.assertIn("_inventory_lookup_from_agent_response", http_source)
        self.assertIn('"inventory_lookup": _safe_json(inventory_lookup)', http_source)
        self.assertIn("data.inventory_lookup || await loadInventoryLookupForMessage", send_section)

    def test_workbench_image_workflow_confirm_skips_empty_root_section(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        confirm_sections = extract_function_section(workbench_source, "buildConfirmSections")

        self.assertIn("hasWorkflowRows", confirm_sections)
        self.assertIn("workflowRowSections", confirm_sections)
        self.assertIn("return workflowRowSections;", confirm_sections)
        self.assertIn('pendingAction === "confirm_image_workflow_orders"', confirm_sections)

    def test_workbench_failed_image_correction_shows_global_customer_and_each_preview(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        confirm_sections = extract_function_section(workbench_source, "buildConfirmSections")
        confirm_dialog = extract_function_section(workbench_source, "AgentConfirmDialog")
        section_editor = extract_function_section(workbench_source, "ConfirmSectionEditor")

        self.assertIn('pendingAction === "confirm_image_workflow_correction"', confirm_sections)
        self.assertIn('"设计稿识别校准"', workbench_source)
        self.assertIn('firstConfirmField(state, ["customer_name", "customer"], "客户")', confirm_sections)
        self.assertIn("previewUrl", workbench_source)
        self.assertIn("recognitionError", workbench_source)
        self.assertIn("section.previewUrl", section_editor)
        self.assertIn("error={error}", workbench_source)
        self.assertIn("workbench-confirm-error", confirm_dialog)

    def test_workbench_image_sales_confirm_reads_nested_order_params_customer(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        confirm_sections = extract_function_section(workbench_source, "buildConfirmSections")

        self.assertIn('pendingAction === "confirm_image_sales"', confirm_sections)
        self.assertIn("orderParamsPrefix", confirm_sections)
        self.assertIn('"order_params.customer"', confirm_sections)
        self.assertIn('"order_params.customer_name"', confirm_sections)
        self.assertIn('["order_params.products", "products", "items", "detail"]', confirm_sections)

    def test_workbench_confirm_dialog_displays_warehouse_names_instead_of_numeric_ids(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        confirm_sections = extract_function_section(workbench_source, "buildConfirmSections")
        dialog_section = extract_function_section(workbench_source, "AgentConfirmDialog")

        self.assertIn("warehouseNameFromId", workbench_source)
        self.assertIn("isWarehousePath", workbench_source)
        self.assertIn("displayConfirmValue", workbench_source)
        self.assertIn("editableConfirmValue", workbench_source)
        self.assertIn("coerceConfirmValue", workbench_source)
        self.assertIn("valueLabel(row.value, row.path)", workbench_source)
        self.assertIn('["warehouse_name", "warehouse_id"]', confirm_sections)
        self.assertIn('["warehouse_name", "purchase_warehouse_id", "warehouse_id"]', confirm_sections)
        self.assertNotIn('["purchase_warehouse_id", "warehouse_id", "warehouse_name"]', confirm_sections)
        self.assertIn("editableConfirmValue(field)", dialog_section)
        self.assertIn("coerceConfirmValue(nextValue, field)", dialog_section)

    def test_workbench_sales_confirm_uses_product_warehouse_select_only(self):
        workbench_source = (
            ROOT / "apps" / "admin" / "src" / "components" / "business" / "workbench" / "workbench-page.tsx"
        ).read_text(encoding="utf-8")
        confirm_sections = extract_function_section(workbench_source, "buildConfirmSections")
        editor_section = extract_function_section(workbench_source, "ConfirmSectionEditor")

        self.assertIn('paths: ["warehouse_id", "warehouse_name"], label: "仓库", required: false, options: { control: "warehouse-select" as const }', confirm_sections)
        self.assertNotIn('optionalConfirmField(state, [`${orderParamsPrefix}warehouse_name`, `${orderParamsPrefix}warehouse_id`, "warehouse_name", "warehouse_id"], "仓库")', confirm_sections)
        self.assertIn('field.control === "warehouse-select"', editor_section)
        self.assertIn('<SelectItem value="1">自己店里</SelectItem>', editor_section)
        self.assertIn('<SelectItem value="2">百鑫仓库</SelectItem>', editor_section)


if __name__ == "__main__":
    unittest.main()
