import { loginPath, resumePath } from "./lib/return-to";
import { BagMakers } from "./components/business/products/bag-makers";
import { MyDesigns } from "./components/business/sales-create/my-designs";
import { aggregateStock } from "./components/business/sales-create/design-state";
import { TeaEditor } from "./components/business/orders/tea-order-editor";
import { Checkbox } from "./components/ui/checkbox";
import { SidebarTrigger } from "./components/ui/sidebar";
import { editLabelPrice, validLabelPrice } from "./components/business/sales-create/label-price";
import { MakingPage } from "./components/business/products/pouch-pricing";
﻿import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  PanelLeft, LogOut, Layers,
  Bot,
  BarChart3,
  Boxes,
  PackagePlus,
  ClipboardList,
  Building2,
  Home,
  Images,
  Package,
  ReceiptText,
  Settings,
  ShoppingCart,
  Users,
  Wrench
} from "lucide-react";
import { ApiError, api, type SalesListQuery } from "./api";
import {
  CustomersPage,
} from "./components/business/customers";
import { DataPage } from "./components/business/data";
import { CasesPage } from "./components/business/cases/cases-page";
import { SupplierAccounts } from "./components/business/suppliers/supplier-accounts";
import { GiftPurchasePage } from "./components/business/inventory/gift-purchase-page";
import { InventoryPage } from "./components/business/inventory";
import { OrdersPage } from "./components/business/orders";
import { ProductsPage } from "./components/business/products";
import { SettingsPage } from "./components/business/settings";
import { WorkbenchPage } from "./components/business/workbench";
import { PrintFeedbackToast, useSalesPrintFeedback } from "./components/business/print-feedback";
import { PurchaseResultDialog, type PurchaseBatchResult } from "./components/business/purchase-result";
import {
  CreateCustomerDialog,
  SalesCustomerField,
  SalesLineTable,
  SalesOrderDetailSheet,
  SalesPaymentFields,
  SalesProductSearch,
  SalesResultCard,
  SalesSummaryCard,
  type SalesFormLine
} from "./components/business/sales-create";
import { salesNoteFields } from "./components/business/sales-note";
import { createSalesDraftSession, type SalesDraft, type SalesDraftSession } from "./components/business/sales-create/sales-draft-state";
import {
  SalesDeleteDialog,
  SalesListEmpty,
  SalesListTable,
  SalesListToolbar,
  SalesMergeDialog,
  SalesMergePreviewPage,
  SalesMobileCardList,
  SalesOrderDetailDialog,
  type SalesListFilters
} from "./components/business/sales-list";
import { AppShell } from "./components/layout/app-shell";
import type { AppNavGroup } from "./components/layout/app-sidebar";
import { PageHeader } from "./components/layout/page-header";
import { Toolbar } from "./components/layout/toolbar";
import { hasPermission } from "./lib/permissions";
import { queryKeys } from "./lib/admin-query";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "./components/ui/alert-dialog";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle
} from "./components/ui/card";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList
} from "./components/ui/combobox";
import { DateTimePicker } from "./components/ui/date-time-picker";
import { Field, FieldContent, FieldGroup, FieldLabel } from "./components/ui/field";
import { Input } from "./components/ui/input";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationNext,
  PaginationPrevious
} from "./components/ui/pagination";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "./components/ui/select";
import type {
  AuthUser,
  CustomerItem,
  SalesCard,
  SalesDetail,
  SalesMergeCandidates,
  SalesOrderPayload,
  SalesPaymentUpdatePayload,
  SalesPriceUpdatePayload,
  SalesProduct,
  Warehouse
} from "./types";

const PolarisPage = lazy(async () => ({ default: (await import("./PolarisPage")).PolarisPage }));

type RouteKey = "bag-makers" | "my-designs" | "dashboard" | "sales-new" | "sales" | "sales-merge-preview" | "data" | "customers" | "making" | "products" | "media" | "miniapp-images" | "inventory" | "gift-purchases" | "orders" | "cases" | "suppliers" | "polaris" | "settings";

const navGroups: Array<AppNavGroup<RouteKey>> = [
  {
    label: "销售与履约",
    items: [
      { key: "dashboard", label: "工作台", icon: Home },
      { key: "sales-new", label: "开单", icon: ShoppingCart },
      { key: "sales", label: "销售单", icon: ReceiptText },
      { key: "orders", label: "制作工单", icon: ClipboardList },
      { key: "customers", label: "客户", icon: Users }
    ]
  },
  {
    label: "设计与商品",
    items: [
      { key: "my-designs", label: "设计稿", icon: Layers },
      { key: "cases", label: "案例库", icon: Images },
      { key: "products", label: "商品库", icon: Package },
      { key: "bag-makers", label: "泡袋认厂家", icon: Building2 },
      { key: "making", label: "加工服务", icon: Wrench }
    ]
  },
  {
    label: "库存与采买",
    items: [
      { key: "inventory", label: "库存", icon: Boxes },
      { key: "gift-purchases", label: "礼盒进货", icon: PackagePlus },
      { key: "suppliers", label: "供货商对账", icon: Building2 }
    ]
  },
  {
    label: "数据与系统",
    items: [
      { key: "data", label: "经营数据", icon: BarChart3 },
      { key: "polaris", label: "北极星智能体", icon: Bot },
      { key: "settings", label: "系统设置", icon: Settings }
    ]
  }
];
const navItems = navGroups.flatMap((group) => group.items);

const pageMap: Record<RouteKey, { title: string; desc: string; status: string }> = {
  dashboard: { title: "工作台", desc: "AI 对话、结构化确认和最近业务记录。", status: "已接入" },
  "my-designs": { title: "设计稿", desc: "按客户与批次查看设计稿", status: "已接入" },
  "sales-new": { title: "开单", desc: "选择客户、商品、结款状态并创建销售单。", status: "已接入基础版" },
  sales: { title: "销售单", desc: "查看销售单卡片和账单详情。", status: "已接入基础版" },
  "sales-merge-preview": { title: "合并销售单预览", desc: "查看、打印或下载勾选销售单的连续明细。", status: "已接入" },
  data: { title: "经营数据", desc: "查看销售额、订单、客户和热销商品。", status: "已接入" },
  customers: { title: "客户", desc: "查看客户卡片、最近消费和余额。", status: "已接入基础版" },
  making: { title: "加工服务", desc: "管理加工服务的阶梯价、规格售价和计价单位。", status: "已接入" },
  "bag-makers": { title: "泡袋认厂家", desc: "暂存与核对", status: "已接入" },
  products: { title: "商品库", desc: "维护商品 SPU、SKU、颜色、件规、价格、上下架和图片绑定。", status: "已接入" },
  media: { title: "图片资产", desc: "在设置页集中维护图片上传、裁切、绑定、删除和小程序图片。", status: "已整合到设置" },
  "miniapp-images": { title: "小程序图片", desc: "维护首页、分类和底部导航使用的图片地址。", status: "已接入" },
  "gift-purchases": { title: "礼盒进货", desc: "按厂家拆单入库并登记月账。", status: "已接入" },
  inventory: { title: "库存", desc: "查看库存总览、明细、流水、出入库、盘点和调拨。", status: "已接入" },
  orders: { title: "制作工单", desc: "跟进客户订单、制作、发货和完成状态。", status: "已接入基础版" },
  cases: { title: "案例库", desc: "按分类查找和维护案例图片。", status: "已接入" },
  suppliers: { title: "供货商对账", desc: "核对进货明细与供货商月账。", status: "已接入" },
  polaris: { title: "北极星智能体", desc: "一脑多口总控台：渠道总览、大脑权限、对话审计与运行急停。", status: "总控台" },
  settings: { title: "系统设置", desc: "编号、商品基础、库存规则、收款结款、图片、用户和打印。", status: "已接入" }
};

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1
    },
    mutations: {
      retry: false
    }
  }
});

function routeFromLocation(): RouteKey {
  const segment = window.location.pathname.replace(/^\/admin\/?/, "").split("/")[0];
  const route = segment || "dashboard";
  if (route === "sales-new") return "sales-new";
  if (route === "sales-merge-preview") return "sales-merge-preview";
  if (route === "workflow") return "orders";
  if (route === "purchase") return "polaris";
  if (route === "media") return "media";
  if (route === "miniapp-images") return "miniapp-images";
  return navItems.some((item) => item.key === route) ? (route as RouteKey) : "dashboard";
}

function LoginView({ onLogin }: { onLogin: (user: AuthUser) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const data = await api.login(username, password);
      onLogin(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-panel">
        <div className="brand-mark" aria-hidden="true" />
        <h1>北极星系统</h1>
        <p>肆计包装</p>
        <form onSubmit={submit} className="login-form">
          <label>
            账号
            <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" />
          </label>
          <label>
            密码
            <input
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              type="password"
              autoComplete="current-password"
            />
          </label>
          {error ? <div className="form-error">{error}</div> : null}
          <button type="submit" className="primary-action" disabled={loading}>
            {loading ? "登录中" : "登录"}
          </button>
        </form>
      </section>
    </main>
  );
}

function money(value?: string | number) {
  const raw = value === undefined || value === null || value === "" ? "0" : String(value);
  const num = Number(raw);
  return Number.isFinite(num) ? `¥${num.toFixed(2)}` : `¥${raw}`;
}

function displayDate(value?: string) {
  if (!value) return "未记录";
  return value.length > 16 ? value.slice(0, 16) : value;
}

const payTypeOptions = [
  { value: "wechat", label: "微信" },
  { value: "alipay", label: "支付宝" },
  { value: "bank", label: "对公" },
  { value: "cash", label: "现金" },
  { value: "balance", label: "余额" },
  { value: "transfer", label: "转账" }
];

function defaultDateTimeValue() {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

function customerDisplayName(customer?: CustomerItem | null) {
  return customer?.customer_name || customer?.company_name || customer?.name || (customer?.id ? `客户${customer.id}` : "");
}

function productVariants(product: SalesProduct) {
  const variants = product.product_group_data || [];
  return variants.length ? variants : [product];
}

function productDisplayTitle(product?: SalesProduct | null) {
  return product?.title || product?.name || "商品";
}

function productSearchText(product?: SalesProduct | null) {
  if (!product) return "";
  return [
    productDisplayTitle(product),
    product.product_category_text,
    product.color_text,
    product.sku_no,
    product.coding
  ].filter(Boolean).join(" ");
}

function productDisplaySpec(product?: SalesProduct | null) {
  return product?.spec || product?.color || "默认颜色";
}

function toNumber(value: unknown, fallback = 0) {
  const num = Number(value ?? fallback);
  return Number.isFinite(num) ? num : fallback;
}

function parseCasePackQty(value: unknown) {
  const text = String(value ?? "").trim();
  if (!text) return 0;
  const matched = text.match(/(\d+(?:\.\d+)?)/);
  const num = Number(matched?.[1] || 0);
  return Number.isFinite(num) && num > 1 ? num : 0;
}

function salesShortagePurchasePlan(line: SalesFormLine, shortage: number) {
  const shortageQty = Math.max(0, toNumber(shortage));
  const casePackQty = parseCasePackQty(line.case_pack_qty || line.piece_text);
  const isOneCase = line.purchase_policy === "one_case" || Number(line.is_one_case_purchase || 0) === 1;
  if (isOneCase && casePackQty > 1) {
    const caseCount = Math.max(1, Math.ceil(shortageQty / casePackQty));
    return {
      purchaseQuantity: caseCount * casePackQty,
      casePackQty,
      caseCount
    };
  }
  return {
    purchaseQuantity: shortageQty,
    casePackQty: 0,
    caseCount: 0
  };
}

function hasUncertainOutcome(error: unknown) {
  return !(error instanceof ApiError) || error.status >= 500 || error.status === 408 || error.code === -1;
}

function inputNoWheel(event: React.WheelEvent<HTMLInputElement>) {
  event.currentTarget.blur();
}

function salesResultId(result: { id?: number; sales_id?: number } | null) {
  return Number(result?.id || result?.sales_id || 0);
}

type SalesStockShortageLine = {
  line: SalesFormLine;
  available: number;
  requested: number;
  shortage: number;
  purchaseQuantity: number;
  casePackQty: number;
  caseCount: number;
  warehouseName: string;
  unitName: string;
};

type SalesStockShortage = {
  payload: SalesOrderPayload;
  lines: SalesStockShortageLine[];
} | null;

function defaultSalesDraft(): SalesDraft {
  return {
    selectedCustomer: null, customerKeyword: "", productKeyword: "", lines: [],
    defaultWarehouseId: 2, lineQty: 1, createTime: defaultDateTimeValue(),
    payStatus: "paid", payType: "wechat"
  };
}

function SalesNewPage({ user, draftSession, active, onReviewSales, onReviewInventory, onLogout }: { user:AuthUser; onLogout:()=>void; draftSession: SalesDraftSession; active: boolean; onReviewSales: () => void; onReviewInventory: () => void }) {
  const queryClient = useQueryClient();
  const { draft, storageAvailable, submitting, needsSubmissionReview } = useSyncExternalStore(draftSession.subscribe, draftSession.getSnapshot);
  const { customerKeyword, selectedCustomer, productKeyword, defaultWarehouseId, lines, lineQty, createTime, payStatus, payType } = draft;
  const canRestock = hasPermission(user,"调库存");
  const [teaCustomer,setTeaCustomer] = useState<{id:number;name:string}|null>(null);
  const pending = draft.pendingDesigns?.[0];
  const designIssue = draft.designRequestId && customerKeyword !== customerDisplayName(selectedCustomer)
    ? "请先选定客户" : pending ? "请先补全设计稿缺项" : lines.find(l=>l.design?.missing?.artwork)?.design?.missing?.artwork
    || (lines.some(l=>l.design && !l.buy_number) ? "请填写计划数量" : "")
    || (draft.designRequestId && !lines.some(l=>l.design) ? "请清空本单后重新导入设计稿" : "");
  const setCustomerKeyword = (value: string) => draftSession.setField("customerKeyword", value);
  const setSelectedCustomer = (value: CustomerItem | null) => draftSession.setField("selectedCustomer", value);
  const setProductKeyword = (value: string) => draftSession.setField("productKeyword", value);
  const setDefaultWarehouseId = (value: number) => draftSession.setField("defaultWarehouseId", value);
  const setLines = (value: React.SetStateAction<SalesFormLine[]>) => draftSession.setField("lines", value);
  const setLineQty = (value: number) => draftSession.setField("lineQty", value);
  const setCreateTime = (value: string) => draftSession.setField("createTime", value);
  const setPayStatus = (value: SalesOrderPayload["pay_status"]) => draftSession.setField("payStatus", value);
  const setPayType = (value: string) => draftSession.setField("payType", value);
  const [customerResults, setCustomerResults] = useState<CustomerItem[]>([]);
  const [customerSearched, setCustomerSearched] = useState(false);
  const [createCustomerOpen, setCreateCustomerOpen] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState("");
  const [newCustomerContact, setNewCustomerContact] = useState("");
  const [newCustomerPhone, setNewCustomerPhone] = useState("");
  const [productResults, setProductResults] = useState<SalesProduct[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const pendingAdditions = useRef(0);
  const [addingProduct, setAddingProduct] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState("");
  const [lastResult, setLastResult] = useState<{ id?: number; sales_id?: number; sales_no?: string; order_no?: string } | null>(null);
  const [detailOrder, setDetailOrder] = useState<SalesDetail | null>(null);
  const [stockShortage, setStockShortage] = useState<SalesStockShortage>(null);
  const [purchaseResult, setPurchaseResult] = useState<PurchaseBatchResult | null>(null);
  const [purchaseResultOpen, setPurchaseResultOpen] = useState(false);
  const printFeedback = useSalesPrintFeedback();

  const quantities = new Map<string,number>();
  for (const line of lines) {
    const unit = line.making && "unit" in line.making ? line.making.unit : "件";
    quantities.set(unit, (quantities.get(unit) || 0) + toNumber(line.buy_number));
  }
  const totalQty = Array.from(quantities, ([unit,qty]) => salesQuantityText(qty) + " " + unit).join("、") || "0 件";
  const totalAmount = lines.reduce((sum, line) => sum + (line.making_total ?? toNumber(line.buy_number) * toNumber(line.price)), 0);
  const selectedCustomerName = customerDisplayName(selectedCustomer);
  const invalidLabel = lines.some(line => line.making?.project_code === "label_print" && !validLabelPrice(String(line.price)));
  const canSubmit = Boolean(selectedCustomer?.id && lines.length && !designIssue && !invalidLabel && createTime && !submitting && !addingProduct && !needsSubmissionReview);
  const disabledReason = designIssue || (!selectedCustomer?.id
    ? "请先选择客户"
    : !lines.length
      ? "请先加入商品明细"
      : !createTime
        ? "请选择开单时间"
        : invalidLabel ? "标签单价必须为正数，最多两位小数" : "");

  useEffect(() => {
    const revision = draftSession.getRevision();
    let cancelled = false;
    api.warehouses()
      .then((data) => {
        if (cancelled) return;
        const list = data.list || [];
        setWarehouses(list);
        const defaultWarehouse = list.find((item) => Number(item.is_default_sales || 0) === 1) || list[0];
        if (defaultWarehouse?.id) draftSession.initialize({ defaultWarehouseId: Number(defaultWarehouse.id) }, revision);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [draftSession]);

  // 默认选中"散客"
  useEffect(() => {
    const revision = draftSession.getRevision();
    let cancelled = false;
    if (draftSession.getSnapshot().hasDraft) return;
    api.quickCustomers("散客")
      .then((list) => {
        if (cancelled) return;
        const defaultCustomer = (list || []).find((c) => c.name === "散客" || c.company_name === "散客");
        if (defaultCustomer) {
          const monthly = Boolean(Number(defaultCustomer.is_monthly_customer || 0));
          draftSession.initialize({
            selectedCustomer: defaultCustomer, customerKeyword: customerDisplayName(defaultCustomer),
            payStatus: monthly ? "monthly" : "paid", payType: monthly ? "monthly" : "wechat"
          }, revision);
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [draftSession]);

  useEffect(() => {
    if (active) return;
    setCreateCustomerOpen(false);
    setClearConfirmOpen(false);
    setDetailOrder(null);
    if (!draftSession.getSnapshot().submitting) setStockShortage(null);
  }, [active, draftSession, submitting]);

  function selectCustomer(customer: CustomerItem) {
    const current = draftSession.getSnapshot();
    if (current.submitting || current.needsSubmissionReview) return;
    if (current.draft.designRequestId && Number(current.draft.selectedCustomer?.id) !== Number(customer.id)) {
      clearForm();
      setNotice("已取消设计稿导入并清空本单，原稿仍可开单。");
    }
    setSelectedCustomer(customer);
    setCustomerKeyword(customerDisplayName(customer));
    setCustomerResults([]);
    setCustomerSearched(false);
    if (Number(customer.is_monthly_customer || 0)) {
      setPayStatus("monthly");
      setPayType("monthly");
    } else {
      setPayStatus("paid");
      setPayType("wechat");
    }
  }

  async function searchCustomers() {
    const keyword = customerKeyword.trim();
    const generation = draftSession.getGeneration();
    if (!keyword) {
      setCustomerResults([]);
      setCustomerSearched(false);
      return;
    }
    setLoading("customer");
    setError("");
    try {
      const list = await api.quickCustomers(keyword);
      if (!draftSession.isCurrent(generation) || draftSession.getSnapshot().draft.customerKeyword.trim() !== keyword) return;
      const nextList = (list || []).slice(0, 12);
      setCustomerResults(nextList);
      setCustomerSearched(true);
      if (nextList.length === 1) selectCustomer(nextList[0]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "客户搜索失败");
    } finally {
      setLoading("");
    }
  }

  async function createCustomer() {
    const generation = draftSession.getGeneration();
    const name = (newCustomerName || customerKeyword).trim();
    if (!name) {
      setError("请输入客户名称");
      return;
    }
    setLoading("create-customer");
    setError("");
    try {
      const customer = await api.createCustomer({
        name,
        contacts_name: newCustomerContact.trim(),
        contacts_tel: newCustomerPhone.trim()
      });
      if (!draftSession.isCurrent(generation)) return;
      selectCustomer(customer);
      setCreateCustomerOpen(false);
      setNewCustomerName("");
      setNewCustomerContact("");
      setNewCustomerPhone("");
      setNotice(customer ? "客户已选中" : "客户已创建");
    } catch (err) {
      setError(err instanceof Error ? err.message : "客户创建失败");
    } finally {
      setLoading("");
    }
  }

  async function searchProducts() {
    const keyword = productKeyword.trim();
    const generation = draftSession.getGeneration();
    if (!keyword) {
      setProductResults([]);
      return;
    }
    setLoading("product");
    setError("");
    try {
      const data = await api.searchProductsForSales(keyword, 24);
      if (!draftSession.isCurrent(generation) || draftSession.getSnapshot().draft.productKeyword.trim() !== keyword) return;
      setProductResults(data.list || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "商品搜索失败");
    } finally {
      setLoading("");
    }
  }

  function attachDesign(line:SalesFormLine) {
    if (!pending) return false;
    if (pending.kind==="pouch" ? !line.making || !("bag_style" in line.making) || (pending.bag_style && line.making.bag_style!==pending.bag_style) : !!line.making) {
      setError(pending.kind==="pouch" ? "请添加对应袋型的泡袋加工服务" : "请从商品搜索结果中选择真实 SKU");
      return true;
    }
    if (!line.making && !pending.planned_quantity && !pending.quantityChecked) {
      setError("请先填写计划数量");
      return true;
    }
    setLines(prev=>[...prev,{...line,design:pending,screenPrint:pending.screen_print,teaPacking:pending.tea_packing}]);
    draftSession.setField("pendingDesigns", (draft.pendingDesigns || []).slice(1));
    setLineQty(draft.pendingDesigns?.[1]?.planned_quantity||1);
    setProductResults([]);
    setProductKeyword("");
    setError("");
    return true;
  }

  async function addSalesLine(product: SalesProduct, variant: SalesProduct = product) {
    if (draftSession.getSnapshot().submitting || draftSession.getSnapshot().needsSubmissionReview) return;
    const generation = draftSession.getGeneration();
    const productId = Number(variant.id || variant.product_id || product.id || product.product_id || 0);
    if (!productId) {
      setError("没有取到商品编号，不能加入明细");
      return;
    }
    pendingAdditions.current++;
    setAddingProduct(true);
    setLoading(`line-${productId}`);
    setError("");
    try {
      let price = toNumber(variant.price || variant.min_price || product.price || product.min_price);
      let priceSource = "retail_price";
      let pricePolicy = "off";
      let suggestedHistoryPrice: number | string | null = null;
      let priceWarning = "";
      let priceReferenceItemId: number | null = null;
      let priceSpuId = Number(variant.spu_id || product.spu_id || 0);
      if (selectedCustomer?.id) {
        try {
          const preview = await api.pricePreview(
            Number(selectedCustomer.id),
            productId,
            Math.max(1, Number(lineQty || 1)),
            Number(variant.unit_id || product.unit_id || 1)
          );
          if (preview.price !== null && preview.price !== undefined && preview.price !== "") price = toNumber(preview.price, price);
          priceSource = preview.source || priceSource;
          pricePolicy = preview.effective_policy || preview.policy || pricePolicy;
          suggestedHistoryPrice = preview.history?.price ?? null;
          priceWarning = (preview.warnings || []).join("；");
          priceSpuId = Number(preview.sku?.spu_id || priceSpuId || 0);
          priceReferenceItemId = preview.price_reference_item_id || null;
        } catch {
          if (!draftSession.isCurrent(generation)) return;
          const retail = await api.retailPrice(productId).catch(() => null);
          if (retail?.price !== null && retail?.price !== undefined && retail?.price !== "") {
            price = toNumber(retail.price, price);
          }
        }
      }
      if (!draftSession.isCurrent(generation) || draftSession.getSnapshot().draft.selectedCustomer?.id !== selectedCustomer?.id) return;
      const warehouseId = defaultWarehouseId || Number(warehouses[0]?.id || 2);
      const nextLine: SalesFormLine = {
        product_id: productId,
        spu_id: priceSpuId || undefined,
        unit_id: Number(variant.unit_id || product.unit_id || 1),
        unit_name: variant.unit_name || product.unit_name || "",
        title: productDisplayTitle(product),
        spec: productDisplaySpec(variant),
        swatch: product.model_config?.sku_colors?.[String(productId)],
        coding: variant.coding || product.coding || "",
        buy_number: Math.max(1, Number(lineQty || 1)),
        price,
        warehouse_id: warehouseId,
        inventory: variant.inventory ?? product.inventory ?? "",
        is_stock_item: Number(variant.is_stock_item ?? product.is_stock_item ?? 1),
        purchase_policy: variant.purchase_policy || product.purchase_policy || "",
        is_one_case_purchase: Number(variant.is_one_case_purchase ?? product.is_one_case_purchase ?? 0),
        case_pack_qty: variant.case_pack_qty || product.case_pack_qty || "",
        piece_text: variant.piece_text || product.piece_text || "",
        price_source: priceSource,
        price_policy: pricePolicy,
        suggested_history_price: suggestedHistoryPrice,
        price_warning: priceWarning,
        price_reference_item_id: priceReferenceItemId
      };
      if (pending && pending.order_id !== draftSession.getSnapshot().draft.pendingDesigns?.[0]?.order_id) return;
      if (attachDesign(nextLine)) return;
      setLines((prev) => {
        const sharedPriceLine = prev.find((line) => (
          nextLine.spu_id
          && line.spu_id === nextLine.spu_id
          && Number(line.unit_id || 0) === Number(nextLine.unit_id || 0)
        ));
        const resolvedLine = sharedPriceLine
          ? {
              ...nextLine,
              price: sharedPriceLine.price,
              price_source: sharedPriceLine.price_source,
              price_reference_item_id: sharedPriceLine.price_reference_item_id
            }
          : nextLine;
        const index = prev.findIndex((line) => !line.design && !line.making && line.product_id === resolvedLine.product_id && line.warehouse_id === resolvedLine.warehouse_id);
        if (index < 0) return [...prev, resolvedLine];
        return prev.map((line, lineIndex) => (
          lineIndex === index
            ? {
                ...line,
                buy_number: toNumber(line.buy_number) + resolvedLine.buy_number,
                price: resolvedLine.price,
                price_source: resolvedLine.price_source,
                price_policy: resolvedLine.price_policy,
                suggested_history_price: resolvedLine.suggested_history_price,
                price_warning: resolvedLine.price_warning,
                price_reference_item_id: resolvedLine.price_reference_item_id
              }
            : line
        ));
      });
      setLineQty(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加入商品失败");
    } finally {
      pendingAdditions.current--;
      setAddingProduct(pendingAdditions.current > 0);
      setLoading("");
    }
  }

  function updateLine(index: number, field: "buy_number" | "price" | "warehouse_id", value: string) {
    setLines((prev) => {
      const target = prev[index];
      if (!target) return prev;
      const clean = field === "price" ? Math.max(0, toNumber(value)) : Math.max(1, toNumber(value, 1));
      return prev.map((line, lineIndex) => {
        const samePriceGroup = Boolean(
          field === "price"
          && target.spu_id
          && line.spu_id === target.spu_id
          && Number(line.unit_id || 0) === Number(target.unit_id || 0)
        );
        if (lineIndex !== index && !samePriceGroup) return line;
        if (field === "price") {
          if (line.making?.project_code === "label_print") return editLabelPrice(line, clean);
          return { ...line, price: clean, price_source: "manual_override", price_reference_item_id: null };
        }
        return { ...line, [field]: clean };
      });
    });
  }

  function salesLineWarehouseName(line: SalesFormLine) {
    const warehouse = warehouses.find((item) => Number(item.id) === Number(line.warehouse_id));
    return warehouse?.name || warehouse?.warehouse_name || `仓库${line.warehouse_id}`;
  }

  function salesQuantityText(value: number) {
    return Number(value || 0).toLocaleString("zh-CN", { maximumFractionDigits: 3 });
  }

  function buildSalesOrderPayload(): SalesOrderPayload {
    const cleanPayType = payStatus === "paid" ? payType : payStatus;
    return {
      request_id:draft.designRequestId, confirm_new_version:draft.confirmNewVersion,
      customer_id: Number(selectedCustomer?.id || 0),
      customer_name: selectedCustomerName,
      ...salesNoteFields(draft.note ?? ""),
      warehouse_id: defaultWarehouseId || Number(lines[0]?.warehouse_id || 2),
      create_time: `${createTime.replace("T", " ")}:00`,
      pay_status: payStatus,
      pay_type: cleanPayType,
      allow_negative_stock: false,
      products: lines.map((line) => ({
        design:line.design && {order_id:line.design.order_id,version_id:line.design.version_id},
        screen_print:line.screenPrint, tea_packing:line.teaPacking,
        making: line.making, making_total: line.making_total,
        product_id: line.product_id,
        unit_id: line.unit_id || 1,
        warehouse_id: Number(line.warehouse_id || defaultWarehouseId || 2),
        buy_number: Number(line.buy_number || 1),
        price: Number(line.price || 0),
        price_source: line.price_source || "manual_override",
        price_reference_item_id: line.price_reference_item_id || null
      }))
    };
  }

  async function ensureSalesStockBeforeSubmit(payload: SalesOrderPayload) {
    const generation = draftSession.getGeneration();
    const latestWarehouses = await api.warehouses();
    if (!draftSession.isCurrent(generation)) return false;
    const warehouseList = latestWarehouses.list || [];
    setWarehouses(warehouseList);
    const missingWarehouseLine = lines.find((line) => Number(line.is_stock_item ?? 1) !== 0
      && !warehouseList.some((warehouse) => Number(warehouse.id) === Number(line.warehouse_id || payload.warehouse_id)));
    if (missingWarehouseLine) throw new Error(`${missingWarehouseLine.title}的仓库已停用或不存在，请重新选择仓库`);
    const shortages: SalesStockShortageLine[] = [];
    for (const line of aggregateStock(lines,payload.warehouse_id)) {
      const warehouseId = Number(line.warehouse_id || payload.warehouse_id || defaultWarehouseId || 2);
      const data = await api.inventoryBalances({
        skuId: line.product_id,
        warehouseId,
        stockStatus: "all",
        page: 1,
        pageSize: 20
      });
      if (!draftSession.isCurrent(generation)) return false;
      const row = (data.list || []).find((item) => (
        Number(item.product_id || item.sku_id || item.id || 0) === Number(line.product_id)
        && Number(item.warehouse_id || 0) === warehouseId
      ));
      const available = toNumber(row?.available_qty ?? row?.quantity ?? row?.inventory ?? row?.stock ?? 0);
      const requested = toNumber(line.buy_number, 1);
      if (available < requested) {
        const shortage = requested - available;
        const purchasePlan = salesShortagePurchasePlan(line, shortage);
        shortages.push({
          line,
          available,
          requested,
          shortage,
          ...purchasePlan,
          unitName: row?.unit_name || line.unit_name || "",
          warehouseName: warehouseList.find((warehouse) => Number(warehouse.id) === warehouseId)?.name
            || warehouseList.find((warehouse) => Number(warehouse.id) === warehouseId)?.warehouse_name
            || salesLineWarehouseName({ ...line, warehouse_id: warehouseId })
        });
      }
    }
    if (!shortages.length) return true;
    if (canRestock && shortages.some((item) => !item.unitName)) {
      const options = await queryClient.fetchQuery({ queryKey: queryKeys.products.options(), queryFn: () => api.productOptions() });
      if (!draftSession.isCurrent(generation)) return false;
      for (const item of shortages) {
        item.unitName ||= options.unit_list?.find((unit) => Number(unit.id) === Number(item.line.unit_id))?.name || "";
        if (!item.unitName) throw new Error(`${item.line.title}的商品单位无法读取，请刷新商品资料后重试`);
      }
    }
    setStockShortage({ payload, lines: shortages });
    return false;
  }

  async function submitSalesOrderAfterStockReady(payload: SalesOrderPayload) {
    const generation = draftSession.getGeneration();
    const result = await api.createSalesOrder(payload);
    void queryClient.invalidateQueries({ queryKey: queryKeys.inventory.root });
    void queryClient.invalidateQueries({ queryKey: queryKeys.sales.root });
    if (!draftSession.isCurrent(generation)) return null;
    if (lines.some(l=>l.teaPacking)) setTeaCustomer({id:payload.customer_id,name:selectedCustomerName});
    setLastResult(result);
    setNotice(`开单成功${result.sales_no ? `：${result.sales_no}` : ""}`);
    draftSession.reset({ ...draftSession.getSnapshot().draft, designRequestId:undefined, pendingDesigns:undefined, confirmNewVersion:undefined, note: "", lines: [], productKeyword: "", lineQty: 1 });
    setProductResults([]);
    return result;
  }

  async function submitSalesOrder() {
    if (draftSession.getSnapshot().submitting || pendingAdditions.current || draftSession.getSnapshot().needsSubmissionReview) return;
    if (!selectedCustomer?.id) {
      setError("请先选择客户");
      return;
    }
    if (!lines.length) {
      setError("请先加入商品明细");
      return;
    }
    if (designIssue) {setError(designIssue); return;}
    if (invalidLabel) {
      setError("标签单价必须为正数，最多两位小数");
      return;
    }
    if (!createTime) {
      setError("请选择开单时间");
      return;
    }
    draftSession.setSubmitting(true);
    setLoading("submit");
    setError("");
    setNotice("");
    try {
      const payload = buildSalesOrderPayload();
      const stockReady = await ensureSalesStockBeforeSubmit(payload);
      if (!stockReady) return;
      await submitSalesOrderAfterStockReady(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "开单失败");
    } finally {
      draftSession.setSubmitting(false);
      setLoading("");
    }
  }

  async function purchaseShortageAndCreateOrder() {
    if (!canRestock || !stockShortage || draftSession.getSnapshot().submitting) return;
    const generation = draftSession.getGeneration();
    const current = stockShortage;
    draftSession.setSubmitting(true);
    setStockShortage(null);
    setLoading("stock-purchase-submit");
    setError("");
    setNotice("");
    const outcome: PurchaseBatchResult = { items: [], failedItems: [], unprocessedCount: current.lines.length, salesStatus: "not_created" };
    let attemptedPurchase: SalesStockShortageLine | null = null;
    let salesStarted = false;
    try {
      for (const item of current.lines) {
        if (!draftSession.isCurrent(generation)) return;
        attemptedPurchase = item;
        const warehouseId = Number(item.line.warehouse_id || current.payload.warehouse_id || defaultWarehouseId || 2);
        const result = await api.createInventoryPurchase({
          product_id: item.line.product_id,
          unit_id: item.line.unit_id || 1,
          warehouse_id: warehouseId,
          quantity: item.purchaseQuantity,
          note: [
            `开单前自动补货：${selectedCustomerName || current.payload.customer_name || ""} ${item.line.title}`.trim(),
            `缺口${salesQuantityText(item.shortage)}，补货${salesQuantityText(item.purchaseQuantity)}`
          ].filter(Boolean).join("；")
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.inventory.root });
        if (!draftSession.isCurrent(generation)) return;
        if (!result?.id && !result?.doc_no) throw new ApiError("入库接口未返回单号，请先核对库存流水。", 200, -1);
        outcome.items.push({
          productId: item.line.product_id,
          productName: item.line.title,
          color: item.line.spec || "默认颜色",
          quantity: item.purchaseQuantity,
          unitName: item.unitName,
          caseCount: item.caseCount || undefined,
          warehouseId,
          warehouseName: item.warehouseName,
          docNo: result.doc_no || String(result.id)
        });
        outcome.unprocessedCount--;
        attemptedPurchase = null;
      }
      if (!draftSession.isCurrent(generation)) return;
      salesStarted = true;
      const sales = await submitSalesOrderAfterStockReady(current.payload);
      if (!sales) return;
      outcome.salesStatus = "created";
      outcome.salesNo = sales.sales_no || sales.order_no;
      setPurchaseResult(outcome);
      setPurchaseResultOpen(true);
    } catch (err) {
      if (!draftSession.isCurrent(generation)) return;
      const uncertain = hasUncertainOutcome(err);
      const message = err instanceof Error ? err.message : "请求未完成";
      if (attemptedPurchase) {
        outcome.failedItems.push({
          productName: attemptedPurchase.line.title,
          color: attemptedPurchase.line.spec || "默认颜色",
          warehouseName: attemptedPurchase.warehouseName,
          message,
          uncertain
        });
        outcome.unprocessedCount--;
        outcome.error = uncertain ? "进货结果待核对，请先核对库存流水，不要重复进货。" : "进货未全部完成，未创建销售单。";
        void queryClient.invalidateQueries({ queryKey: queryKeys.inventory.root });
      } else if (salesStarted) {
        outcome.salesStatus = uncertain ? "uncertain" : "failed";
        outcome.error = uncertain ? "已进货，销售单结果待核对，请先检查销售单记录，不要重复开单。" : `已进货，销售单创建失败：${message}`;
        void queryClient.invalidateQueries({ queryKey: queryKeys.sales.root });
      }
      if (uncertain) draftSession.requireSubmissionReview();
      setPurchaseResult(outcome);
      setPurchaseResultOpen(true);
      setError(outcome.error || message);
    } finally {
      setStockShortage(null);
      draftSession.setSubmitting(false);
      setLoading("");
    }
  }

  async function printSalesById(id: number, terminal?:number) {
    if (!id) return;
    setError("");
    setNotice("");
    try {
      await printFeedback.printSales(id,terminal);
    } catch (err) {
      setError(err instanceof Error ? err.message : "打印任务创建失败");
    }
  }

  async function printLastSales(terminal?:number) {
    await printSalesById(salesResultId(lastResult),terminal);
  }

  function previewLastSales() {
    const id = salesResultId(lastResult);
    if (!id) return;
    window.open(`/api/sales/${id}/print-html?auto=0`, "_blank", "noopener");
  }

  async function openLastSalesDetail() {
    const id = salesResultId(lastResult);
    if (!id) return;
    setLoading("detail-last");
    setError("");
    try {
      const detail = await api.salesDetail(id);
      setDetailOrder(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : "销售单详情加载失败");
    } finally {
      setLoading("");
    }
  }

  async function deleteDetailSales(order: SalesDetail) {
    const id = Number(order.id || order.sales_id || 0);
    if (!id) return;
    setLoading(`delete-${id}`);
    setError("");
    try {
      await api.deleteSales(id);
      void queryClient.invalidateQueries({ queryKey: queryKeys.inventory.root });
      void queryClient.invalidateQueries({ queryKey: queryKeys.sales.root });
      setDetailOrder(null);
      setLastResult(null);
      setNotice("销售单已删除，库存和余额已按规则处理");
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除销售单失败");
    } finally {
      setLoading("");
    }
  }

  function continueSameCustomer() {
    if (draftSession.getSnapshot().submitting) return;
    draftSession.reset({ ...draftSession.getSnapshot().draft, designRequestId:undefined, pendingDesigns:undefined, confirmNewVersion:undefined, note: "", productKeyword: "", lines: [], lineQty: 1, createTime: defaultDateTimeValue() });
    setProductResults([]);
    setLastResult(null);
    setNotice("");
    setError("");
  }

  function startNewCustomerOrder() {
    requestClearForm();
  }

  function requestClearForm() {
    if (draftSession.getSnapshot().submitting) return;
    if (lines.length || pending) setClearConfirmOpen(true);
    else clearForm();
  }

  function clearForm() {
    if (draftSession.getSnapshot().submitting) return;
    const defaultWarehouse = warehouses.find((item) => Number(item.is_default_sales || 0) === 1) || warehouses[0];
    draftSession.reset({ ...defaultSalesDraft(), defaultWarehouseId: Number(defaultWarehouse?.id || 2) });
    setClearConfirmOpen(false);
    setCustomerResults([]);
    setCustomerSearched(false);
    setTeaCustomer(null);
    setProductResults([]);
    setStockShortage(null);
    setLastResult(null);
    setNotice("");
    setError("");
  }

  return (
    <section className={draft.designRequestId?"sales-create-page design-checkout":"sales-create-page"}>
      <header className="sale-head">
        <Toolbar title={<div className="sale-page-title">
          <SidebarTrigger className="topbar-sidebar-trigger"><PanelLeft /></SidebarTrigger>
          <h1>{draft.designRequestId?"设计稿开单":"手动开单"}</h1>
        </div>} actions={<>
          <Button variant="ghost" size="sm" disabled={submitting} onClick={requestClearForm}>清空本单</Button>
          <Button variant="ghost" size="icon-sm" title="退出" aria-label="退出" onClick={onLogout}><LogOut /></Button>
        </>} />
      </header>
      <div className="sale-notices">
          {draft.designRequestId && (
            <Toolbar className="flex-wrap" title={<span>来自设计稿 · {selectedCustomerName}　切换客户或取消导入将清空本单，原稿仍可开单。</span>}
              actions={<Button className="whitespace-nowrap shrink-0" size="sm" disabled={submitting || needsSubmissionReview}
                onClick={clearForm}>取消导入 / 改开其他客户</Button>} />
          )}
          {notice ? <div className="form-success">{notice}</div> : null}
          {error ? <div className="form-error">{error}</div> : null}
          {!storageAvailable ? <div className="form-error" role="status">当前浏览器无法暂存草稿，切换页面仍可保留，刷新后可能丢失。</div> : null}
          {needsSubmissionReview ? (
            <div className="form-error" role="status">
              上次提交被中断，销售单可能已创建，或进货结果尚未确认，请先核对再继续。
              <div className="sales-draft-review-actions">
                <Button variant="outline" size="sm" onClick={onReviewSales}>核对销售单</Button>
                <Button variant="outline" size="sm" onClick={onReviewInventory}>核对库存</Button>
                <Button variant="outline" size="sm" onClick={() => draftSession.acknowledgeSubmissionReview()}>已核对，继续编辑</Button>
              </div>
            </div>
          ) : null}

      </div>
      <Card className="sale-basics">
        <CardContent>
          <fieldset className="sales-create-fields" disabled={submitting || needsSubmissionReview}>
              <FieldGroup className="sales-create-basic-grid">
                <SalesCustomerField
                  customerKeyword={customerKeyword}
                  customerResults={customerResults}
                  selectedCustomer={selectedCustomer}
                  selectedCustomerName={selectedCustomerName}
                  loading={loading}
                  searched={customerSearched}
                  onKeywordChange={(next) => {
                    setCustomerKeyword(next);
                    setCustomerSearched(false);
                    if (!draft.designRequestId && selectedCustomer && next !== selectedCustomerName) setSelectedCustomer(null);
                  }}
                  onSearch={() => void searchCustomers()}
                  onSelectCustomer={selectCustomer}
                  onOpenCreateCustomer={() => {
                    setNewCustomerName(customerKeyword);
                    setCreateCustomerOpen(true);
                  }}
                />
                <SalesPaymentFields
                  createTime={createTime}
                  payStatus={payStatus}
                  payType={payType}
                  payTypeOptions={payTypeOptions}
                  warehouses={warehouses}
                  defaultWarehouseId={defaultWarehouseId}
                  onCreateTimeChange={setCreateTime}
                  onPayStatusChange={(next) => {
                    setPayStatus(next);
                    setPayType(next === "paid" ? "wechat" : next);
                  }}
                  onPayTypeChange={setPayType}
                  onDefaultWarehouseChange={setDefaultWarehouseId}
                />
              </FieldGroup>
          </fieldset>
        </CardContent>
      </Card>
      <div className="sales-create-main">
        <Card className="sales-create-card">
          <CardContent className="sales-create-content">
            <fieldset className="sales-create-fields" disabled={submitting || needsSubmissionReview}>
            <section className="sales-create-section">
              <div className="section-title">
                <h3>商品与加工服务明细</h3>
              </div>
              {pending && <div className="design-warning" role="alert">
                {pending.title} · V{pending.seq}　{Object.values(pending.missing||{}).join(" · ")}
                {pending.kind==="gift_box" && !pending.planned_quantity && <label className="design-qty">计划数量
                  <Input min={1} type="number" value={pending.quantityChecked ? lineQty : ""} onChange={event=>{
                    const value=Number(event.target.value);
                    draftSession.setField("pendingDesigns", rows=>rows?.map((row,i)=>i?row:{...row,quantityChecked:Number.isInteger(value)&&value>0}));
                    setLineQty(Math.max(1,value));
                  }}/>
                </label>}
                <div>{pending.kind==="pouch"?"下方添加对应加工服务并核对数量":"请核对加入数量，下一个选中的商品将关联此款"}</div>
              </div>}
              {lines.map((line,i)=>line.design && <div className="design-options" key={line.design.version_id}>
                <div className="design-source">
                  <img src={line.design.previews.front||Object.values(line.design.previews)[0]} alt={line.design.title}/>
                  <strong>{i+1}. {line.design.title} · V{line.design.seq}</strong>
                  <Badge variant="outline">{line.design.kind==="gift_box"?"礼盒 UV":"泡袋加工"}</Badge>
                </div>
                {!line.buy_number && <span className="design-warning">请在明细中填写计划数量</span>}
                {line.design.missing?.artwork && <span className="design-warning">{line.design.missing.artwork}</span>}
                {line.design.kind==="gift_box" && <label><Checkbox disabled={line.design.screen_print} checked={!!line.screenPrint}
                  onCheckedChange={v=>setLines(rows=>rows.map(r=>r===line?{...r,screenPrint:!!v}:r))}/>提袋丝印</label>}
                <label><Checkbox checked={!!line.teaPacking}
                  onCheckedChange={v=>setLines(rows=>rows.map(r=>r===line?{...r,teaPacking:!!v}:r))}/>包茶（开单后补来料）</label>
              </div>)}
              <SalesProductSearch
                customerId={Number(selectedCustomer?.id) || undefined}
                onAddMaking={line => {
                  const next = {...line, warehouse_id:defaultWarehouseId||2};
                  if (!attachDesign(next)) setLines(prev=>[...prev,next]);
                }}
                productKeyword={productKeyword}
                productResults={productResults}
                lineQty={lineQty}
                loading={loading}
                onKeywordChange={setProductKeyword}
                onQtyChange={setLineQty}
                onSearchProducts={() => void searchProducts()}
                addedProductIds={lines.filter(line => !line.making && !line.design).map((line) => line.product_id)}
                onAddLine={(product, variant) => void addSalesLine(product, variant)}
              />
              <SalesLineTable
                lines={lines}
                warehouses={warehouses}
                onUpdateLine={updateLine}
                onRemoveLine={(index) => setLines((prev) => prev.filter((_, lineIndex) => lineIndex !== index))}
              />
            </section>
            </fieldset>
          </CardContent>
        </Card>
      </div>

      <aside className="sales-create-side">
        <SalesSummaryCard
          selectedCustomer={selectedCustomer}
          selectedCustomerName={selectedCustomerName}
          payStatus={payStatus}
          payType={payType}
          payTypeOptions={payTypeOptions}
          note={draft.note ?? ""}
          onNoteChange={value => draftSession.setField("note", value)}
          makingAmount={lines.reduce((sum,line) => sum + (line.making_total ?? 0), 0)}
          totalQty={totalQty}
          totalAmount={totalAmount}
          lineCount={lines.length}
          loading={loading}
          canSubmit={canSubmit}
          disabledReason={disabledReason}
          onSubmit={() => void submitSalesOrder()}
        />
        {purchaseResult ? (
          <div className="sales-create-result-actions" role="status">
            <span>最近一次进货：{purchaseResult.items.length} 项已确认入库</span>
            <Button type="button" size="sm" variant="outline" onClick={() => setPurchaseResultOpen(true)}>查看进货信息</Button>
          </div>
        ) : null}
        <SalesResultCard
          result={lastResult}
          loading={printFeedback.busySalesId ? "print-last" : loading}
          onPrint={terminal => void printLastSales(terminal)}
          onOpenDetail={() => void openLastSalesDetail()}
          onPreview={previewLastSales}
          onContinueSameCustomer={continueSameCustomer}
          onStartNewCustomerOrder={startNewCustomerOrder}
        />
      </aside>

      {teaCustomer && active && <TeaEditor order={null} initial={teaCustomer} canUpload={hasPermission(user,"图片上传")}
        onClose={()=>setTeaCustomer(null)} onSaved={(order,again)=>{
          setNotice("已创建包茶工单 "+order.order_no);
          void queryClient.invalidateQueries({queryKey:["tea-orders"]});
          setTeaCustomer(again?order.customer:null);
        }} key={notice}/>}
      <PurchaseResultDialog result={active && purchaseResultOpen ? purchaseResult : null} onClose={() => setPurchaseResultOpen(false)} />

      <CreateCustomerDialog
        open={active && createCustomerOpen}
        name={newCustomerName}
        contact={newCustomerContact}
        phone={newCustomerPhone}
        loading={loading === "create-customer"}
        onOpenChange={setCreateCustomerOpen}
        onNameChange={setNewCustomerName}
        onContactChange={setNewCustomerContact}
        onPhoneChange={setNewCustomerPhone}
        onSubmit={() => void createCustomer()}
      />
      <SalesOrderDetailSheet
        order={active ? detailOrder : null}
        busy={
          loading.startsWith("delete-")
          || Boolean(printFeedback.busySalesId && printFeedback.busySalesId === Number(detailOrder?.id || detailOrder?.sales_id || 0))
        }
        onClose={() => setDetailOrder(null)}
        onPrint={(id,terminal) => void printSalesById(id,terminal)}
        onDelete={(order) => void deleteDetailSales(order)}
      />
      <AlertDialog open={active && Boolean(stockShortage)} onOpenChange={(open) => {
        if (!open && loading !== "stock-purchase-submit") setStockShortage(null);
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>库存不足</AlertDialogTitle>
            <AlertDialogDescription>
              {canRestock ? "下面商品库存不够，直接开单会造成负库存。确认后会先按商品进货规则补货到对应仓库，再继续创建销售单。" : "当前账号没有进货权限，请转管理员补货后再开单。本次未进货、未扣库存。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="sales-stock-shortage-list">
            {stockShortage?.lines.map((item) => (
              <div className="sales-stock-shortage-row" key={`${item.line.product_id}-${item.line.warehouse_id}`}>
                <div>
                  <strong>{item.line.title}</strong>
                  <span>{item.line.spec || "默认颜色"} · {item.warehouseName}</span>
                </div>
                <div>
                  <span>库存 {salesQuantityText(item.available)}</span>
                  <span>开单 {salesQuantityText(item.requested)}</span>
                  <span>缺口 {salesQuantityText(item.shortage)}</span>
                  {canRestock && <strong>
                    进货 {salesQuantityText(item.purchaseQuantity)} {item.unitName}
                    {item.caseCount && item.casePackQty ? `（${item.caseCount}件，${salesQuantityText(item.casePackQty)}${item.unitName}/件）` : ""}
                  </strong>}
                </div>
              </div>
            ))}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={loading === "stock-purchase-submit"}>取消</AlertDialogCancel>
            {canRestock && <AlertDialogAction disabled={loading === "stock-purchase-submit"} onClick={(event) => {
              event.preventDefault();
              void purchaseShortageAndCreateOrder();
            }}>
              {loading === "stock-purchase-submit" ? "处理中" : "先进货并开单"}
            </AlertDialogAction>}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={active && clearConfirmOpen} onOpenChange={setClearConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>清空当前开单？</AlertDialogTitle>
            <AlertDialogDescription>已填写的客户和商品明细将被清除，清空后无法恢复。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留草稿</AlertDialogCancel>
            <AlertDialogAction onClick={clearForm}>确认清空</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {active ? <PrintFeedbackToast feedback={printFeedback.feedback} onClose={printFeedback.closeFeedback} /> : null}
    </section>
  );
}

const defaultSalesFilters: SalesListFilters = {
  keyword: "",
  payStatus: "",
  status: "active",
  dateFilter: ""
};

function localDateString(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function salesDateRange(dateFilter: SalesListFilters["dateFilter"]) {
  const now = new Date();
  if (dateFilter === "today") {
    const today = localDateString(now);
    return { dateFrom: today, dateTo: today };
  }
  if (dateFilter === "month") {
    return {
      dateFrom: localDateString(new Date(now.getFullYear(), now.getMonth(), 1)),
      dateTo: localDateString(new Date(now.getFullYear(), now.getMonth() + 1, 0))
    };
  }
  return {};
}

function SalesPage({ onCreate }: { onCreate: () => void }) {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<SalesListFilters>(defaultSalesFilters);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<SalesCard[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [detail, setDetail] = useState<SalesDetail | null>(null);
  const [mergeCandidates, setMergeCandidates] = useState<SalesMergeCandidates | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeLoading, setMergeLoading] = useState(false);
  const [mergeError, setMergeError] = useState("");
  const [busySalesId, setBusySalesId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SalesCard | SalesDetail | null>(null);
  const printFeedback = useSalesPrintFeedback();
  const activeBusySalesId = busySalesId || printFeedback.busySalesId;

  async function load(nextPage = page, nextFilters = filters) {
    setLoading(true);
    setError("");
    const query: SalesListQuery = {
      keyword: nextFilters.keyword.trim(),
      page: nextPage,
      pageSize: 20,
      payStatus: nextFilters.payStatus,
      status: nextFilters.status,
      ...salesDateRange(nextFilters.dateFilter)
    };
    try {
      const data = await queryClient.fetchQuery({
        queryKey: queryKeys.sales.cards(query),
        queryFn: ({ signal }) => api.salesCards(query, 1, 20, { signal }),
        staleTime: 30_000
      });
      setItems(data.list || []);
      setTotal(data.total || 0);
      setPage(nextPage);
    } catch (err) {
      setError(err instanceof Error ? err.message : "销售单加载失败");
    } finally {
      setLoading(false);
    }
  }

  async function openDetail(id: number) {
    setError("");
    const detailKey = queryKeys.sales.detail(id);
    const cached = queryClient.getQueryData<SalesDetail>(detailKey);
    const preview = items.find((item) => Number(item.id || item.sales_id || 0) === id);
    if (cached) {
      setDetail(cached);
    } else if (preview) {
      setDetail(preview as SalesDetail);
    }
    try {
      const data = await queryClient.fetchQuery({
        queryKey: detailKey,
        queryFn: ({ signal }) => api.salesDetail(id, { signal }),
        staleTime: 30_000
      });
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "销售单详情加载失败");
    }
  }

  async function handlePrint(id: number, terminal?:number) {
    if (!id) return;
    setError("");
    setNotice("");
    try {
      await printFeedback.printSales(id,terminal);
    } catch (err) {
      setError(err instanceof Error ? err.message : "打印任务创建失败");
    }
  }

  function handlePreview(id: number) {
    if (!id) return;
    window.open(`/api/sales/${encodeURIComponent(id)}/print-html?auto=0`, "_blank", "noopener");
  }

  function handleDelete(order: SalesCard | SalesDetail) {
    setError("");
    setNotice("");
    setDeleteTarget(order);
  }

  async function handleUpdatePayment(id: number, payload: SalesPaymentUpdatePayload) {
    if (!id) return;
    setError("");
    setNotice("");
    setBusySalesId(id);
    try {
      const result = await api.updateSalesPayment(id, payload);
      const paymentText = [result.pay_status_text, result.pay_type_text].filter(Boolean).join(" / ") || "已更新";
      setNotice(`销售单收款方式已更新：${paymentText}`);
      queryClient.invalidateQueries({ queryKey: queryKeys.sales.root });
      setDetail(await queryClient.fetchQuery({
        queryKey: queryKeys.sales.detail(id),
        queryFn: ({ signal }) => api.salesDetail(id, { signal }),
        staleTime: 0
      }));
      await load(page, filters);
    } catch (err) {
      setError(err instanceof Error ? err.message : "收款方式更新失败");
      throw err;
    } finally {
      setBusySalesId(null);
    }
  }

  async function handleOpenMergePreview(id: number) {
    if (!id) return;
    setMergeOpen(true);
    setMergeCandidates(null);
    setMergeError("");
    setMergeLoading(true);
    try {
      const data = await queryClient.fetchQuery({
        queryKey: queryKeys.sales.mergeCandidates(id),
        queryFn: ({ signal }) => api.salesMergeCandidates(id, { signal }),
        staleTime: 0
      });
      setMergeCandidates(data);
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : "可合并销售单加载失败");
    } finally {
      setMergeLoading(false);
    }
  }

  function openGeneratedMergePreview(selectedIds: number[]) {
    if (!mergeCandidates || !selectedIds.length) return;
    const params = new URLSearchParams({
      base: String(mergeCandidates.base_sales_id),
      ids: selectedIds.join(",")
    });
    window.open(`/admin/sales-merge-preview?${params.toString()}`, "_blank", "noopener");
    setMergeOpen(false);
  }

  async function handleUpdatePrices(id: number, payload: SalesPriceUpdatePayload) {
    if (!id) return;
    setError("");
    setNotice("");
    setBusySalesId(id);
    try {
      const result = await api.updateSalesPrices(id, payload);
      setNotice(
        result.changed_count > 0
          ? `销售单价格已更新，应收金额 ¥${result.receivable_amount}`
          : payload.note !== undefined ? "销售单备注已保存" : "销售单价格没有变化"
      );
      queryClient.invalidateQueries({ queryKey: queryKeys.sales.root });
      queryClient.invalidateQueries({ queryKey: queryKeys.customers.root });
      setDetail(await queryClient.fetchQuery({
        queryKey: queryKeys.sales.detail(id),
        queryFn: ({ signal }) => api.salesDetail(id, { signal }),
        staleTime: 0
      }));
      await load(page, filters);
    } catch (err) {
      setError(err instanceof Error ? err.message : "销售单价格更新失败");
      throw err;
    } finally {
      setBusySalesId(null);
    }
  }

  async function confirmDeleteSales() {
    const id = Number(deleteTarget?.id || deleteTarget?.sales_id || 0);
    if (!id) return;
    setError("");
    setNotice("");
    setBusySalesId(id);
    try {
      await api.deleteSales(id);
      setNotice("销售单已删除，库存和余额已按服务层规则回滚");
      setDeleteTarget(null);
      if (detail && Number(detail.id || detail.sales_id || 0) === id) {
        setDetail(null);
      }
      queryClient.invalidateQueries({ queryKey: queryKeys.sales.root });
      queryClient.invalidateQueries({ queryKey: queryKeys.inventory.root });
      await load(page, filters);
    } catch (err) {
      setError(err instanceof Error ? err.message : "销售单删除失败");
    } finally {
      setBusySalesId(null);
    }
  }

  useEffect(() => {
    void load(1, defaultSalesFilters);
  }, []);

  const pageCount = Math.max(1, Math.ceil(total / 20));

  return (
    <Card className="data-panel sales-list-page">
      <CardHeader className="sales-page-header">
        <Toolbar
          title={(
            <div className="sales-page-title-block">
              <CardTitle>销售单</CardTitle>
              <CardDescription>查单、看明细、补打和删除错误单。</CardDescription>
            </div>
          )}
          actions={(
            <div className="sales-page-header-actions">
              <span className="sales-page-count">第 {page} / {pageCount} 页 · 共 {total} 单</span>
              <Button type="button" size="sm" onClick={onCreate}>
                新建开单
              </Button>
            </div>
          )}
        />
      </CardHeader>
      <CardContent className="sales-page-content">
      {notice ? <div className="form-success">{notice}</div> : null}
      {error ? <div className="form-error">{error}</div> : null}
      <SalesListToolbar
        filters={filters}
        onFiltersChange={setFilters}
        onSearch={() => void load(1, filters)}
        onReset={() => {
          setFilters(defaultSalesFilters);
          void load(1, defaultSalesFilters);
        }}
      />
      {loading || !items.length ? (
        <SalesListEmpty loading={loading} />
      ) : (
        <>
          <SalesListTable
            orders={items}
            busySalesId={activeBusySalesId}
            onOpenDetail={(id) => void openDetail(id)}
            onPrint={(id,terminal) => void handlePrint(id,terminal)}
            onPreview={handlePreview}
            onDelete={handleDelete}
          />
          <SalesMobileCardList
            orders={items}
            busySalesId={activeBusySalesId}
            onOpenDetail={(id) => void openDetail(id)}
            onPrint={(id,terminal) => void handlePrint(id,terminal)}
            onPreview={handlePreview}
            onDelete={handleDelete}
          />
        </>
      )}
      <Pagination>
        <PaginationContent>
          <PaginationItem>
            <PaginationPrevious disabled={page <= 1 || loading} onClick={() => load(page - 1, filters)}>上一页</PaginationPrevious>
          </PaginationItem>
          <PaginationItem>
            <Badge variant="outline">{page} / {pageCount}</Badge>
          </PaginationItem>
          <PaginationItem>
            <PaginationNext disabled={page >= pageCount || loading} onClick={() => load(page + 1, filters)}>下一页</PaginationNext>
          </PaginationItem>
        </PaginationContent>
      </Pagination>
      </CardContent>
      <SalesOrderDetailDialog
        order={detail}
        onClose={() => setDetail(null)}
        busySalesId={activeBusySalesId}
        onPrint={handlePrint}
        onPreview={handlePreview}
        onMergePreview={(id) => void handleOpenMergePreview(id)}
        onUpdatePayment={handleUpdatePayment}
        onUpdatePrices={handleUpdatePrices}
        onDelete={handleDelete}
      />
      <SalesMergeDialog
        open={mergeOpen}
        loading={mergeLoading}
        error={mergeError}
        candidates={mergeCandidates}
        onOpenChange={setMergeOpen}
        onGenerate={openGeneratedMergePreview}
      />
      <SalesDeleteDialog
        order={deleteTarget}
        busy={Boolean(activeBusySalesId && Number(deleteTarget?.id || deleteTarget?.sales_id || 0) === activeBusySalesId)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDeleteSales}
      />
      <PrintFeedbackToast feedback={printFeedback.feedback} onClose={printFeedback.closeFeedback} />
    </Card>
  );
}

function PlaceholderPage({ route }: { route: RouteKey }) {
  const page = pageMap[route];
  return (
    <section className="panel placeholder-panel">
      <div>
        <span className="pill">{page.status}</span>
        <h1>{page.title}</h1>
        <p>{page.desc}</p>
      </div>
      <Tabs.Root defaultValue="contract" className="tabs">
        <Tabs.List className="tabs-list">
          <Tabs.Trigger value="contract">接口合同</Tabs.Trigger>
          <Tabs.Trigger value="plan">开发顺序</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="contract" className="tab-content">
          当前页面会按 `docs/react_admin_api_contract.md` 接入，不在前端重写业务规则。
        </Tabs.Content>
        <Tabs.Content value="plan" className="tab-content">
          先完成登录和工作台，再迁设置、客户销售、商品图片、库存。
        </Tabs.Content>
      </Tabs.Root>
    </section>
  );
}

function AdminArea({ user, onLogout }: { user: AuthUser; onLogout: () => void }) {
  const specialist = user.workorder_scopes?.length === 1;
  const [selectedRoute, setRoute] = useState<RouteKey>(routeFromLocation);
  const canViewData = user.is_admin === 1 || user.role === "admin";
  const denied = (selectedRoute === "data" && !canViewData) || (selectedRoute === "bag-makers" && !canViewData);
  const route = specialist ? "orders" : denied ? "dashboard" : selectedRoute;
  useEffect(() => {
    if (!denied) return;
    window.history.replaceState({}, "", specialist ? "/admin/orders" : "/admin");
    setRoute(specialist ? "orders" : "dashboard");
  }, [denied, specialist]);
  const [salesDraftSession] = useState(() => createSalesDraftSession(Number(user.native_user_id || user.id), defaultSalesDraft));
  const [importNumber,setImportNumber] = useState(0);
  const [salesVisited, setSalesVisited] = useState(() => !specialist && routeFromLocation() === "sales-new");
  const { submitting } = useSyncExternalStore(salesDraftSession.subscribe, salesDraftSession.getSnapshot);
  const managePolaris = user.is_admin === 1 || user.role === "admin";
  const canDesign = managePolaris || user.role === "designer";
  const canPurchase = hasPermission(user, "调库存") && hasPermission(user, "供货商对账");
  const allowedNavGroups = useMemo(() => navGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => (!specialist || item.key === "orders") && (item.key !== "polaris" || managePolaris)
        && (item.key !== "bag-makers" || managePolaris)
        && (item.key !== "data" || canViewData)
        && (item.key !== "my-designs" || canDesign)
        && (item.key !== "settings" || hasPermission(user, "设置"))
        && (item.key !== "gift-purchases" || canPurchase)
        && (item.key !== "suppliers" || managePolaris))
    }))
    .filter((group) => group.items.length > 0), [user]);

  useEffect(() => {
    if (route === "media") {
      window.history.replaceState({}, "", "/admin/settings?section=media");
      setRoute("settings");
    }
    if (route === "miniapp-images") {
      window.history.replaceState({}, "", "/admin/settings?section=miniapp");
      setRoute("settings");
    }
  }, [route]);

  useEffect(() => {
    if ((route === "my-designs" && !canDesign) || (route === "polaris" && !managePolaris) ||
        (route === "settings" && !hasPermission(user, "设置")) ||
        (route === "gift-purchases" && !canPurchase) ||
        (route === "suppliers" && !managePolaris)) {
      setRoute("dashboard");
      window.history.replaceState({}, "", "/admin");
    }
  }, [route, user]);

  const activePage = useMemo(() => pageMap[route], [route]);

  useEffect(() => {
    const onPopState = () => {
      const next = routeFromLocation();
      if (next === "sales-new") setSalesVisited(true);
      setRoute(next);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (!submitting) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [submitting]);

  function navigate(next: RouteKey) {
    if (next === "sales-new") {
      if (!salesVisited) salesDraftSession.initialize({ createTime: defaultDateTimeValue() }, salesDraftSession.getRevision());
      setSalesVisited(true);
    }
    setRoute(next);
    window.history.pushState({}, "", next === "dashboard" ? "/admin" : `/admin/${next}`);
  }

  async function logout() {
    salesDraftSession.endSession();
    await api.logout().catch(() => undefined);
    queryClient.clear();
    onLogout();
    window.history.replaceState({}, "", "/admin/login");
  }

  if (route === "bag-makers" && managePolaris) return <BagMakers back={() => navigate("products")} />;

  if (route === "sales-merge-preview") {
    return <SalesMergePreviewPage />;
  }

  return (
    <AppShell activeRoute={route} navGroups={allowedNavGroups} onNavigate={navigate} user={user}>
      {route !== "sales-new" && <PageHeader title={activePage.title} onLogout={logout} />}
      {(salesVisited || route === "sales-new") ? (
        <div hidden={route !== "sales-new"}>
          <SalesNewPage key={importNumber} user={user} onLogout={logout} draftSession={salesDraftSession} active={route === "sales-new"} onReviewSales={() => navigate("sales")} onReviewInventory={() => navigate("inventory")} />
        </div>
      ) : null}
      {route === "my-designs" && canDesign ? (
        <MyDesigns admin={managePolaris} session={salesDraftSession} defaults={defaultSalesDraft}
          onImport={()=>{setImportNumber(v=>v+1); navigate("sales-new")}}/>
      ) : route === "polaris" && managePolaris ? (
        <Suspense fallback="加载中…"><PolarisPage /></Suspense>
      ) : route === "dashboard" ? (
        <WorkbenchPage canViewData={canViewData} />
      ) : route === "settings" || route === "media" || route === "miniapp-images" ? (
        <SettingsPage currentUser={user} />
      ) : route === "customers" ? (
        <CustomersPage currentUser={user} />
      ) : route === "sales-new" ? (
        null
      ) : route === "sales" ? (
        <SalesPage onCreate={() => navigate("sales-new")} />
      ) : route === "data" && canViewData ? (
        <DataPage />
      ) : route === "making" ? (
        <MakingPage />
      ) : route === "products" ? (
        <ProductsPage canTag={managePolaris} printAccount={hasPermission(user, "打印") ? Number(user.native_user_id || user.id) : undefined} />
      ) : route === "inventory" ? (
        <InventoryPage currentUser={user} onGiftPurchase={canPurchase ? () => navigate("gift-purchases") : undefined} />
      ) : route === "gift-purchases" && canPurchase ? (
        <GiftPurchasePage key={user.id} canEdit={hasPermission(user, "设置")} />
      ) : route === "orders" ? (
        <OrdersPage user={user} />
      ) : route === "cases" ? (
        <CasesPage />
      ) : route === "suppliers" && managePolaris ? (
        <SupplierAccounts key={user.id} canPurchase={canPurchase} />
      ) : (
        <PlaceholderPage route={route} />
      )}
    </AppShell>
  );
}
function AppContent() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsLogin, setNeedsLogin] = useState(window.location.pathname.startsWith("/admin/login"));

  useEffect(() => {
    api
      .me()
      .then((data) => {
        setUser(data.user);
        setNeedsLogin(false);
        if (window.location.pathname.startsWith("/admin/login")) {
          window.history.replaceState({}, "", resumePath());
        }
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) {
          setNeedsLogin(true);
          if (!window.location.pathname.startsWith("/admin/login")) {
            window.history.replaceState({}, "", loginPath());
          }
        }
      })
      .finally(() => setLoading(false));
  }, []);

  function handleLogin(nextUser: AuthUser) {
    window.history.replaceState({}, "", resumePath());
    setUser(nextUser);
    setNeedsLogin(false);
  }

  if (loading) {
    return <div className="loading-screen">北极星系统加载中</div>;
  }

  if (needsLogin || !user) {
    return <LoginView onLogin={handleLogin} />;
  }



  return <AdminArea key={user.native_user_id || user.id} user={user} onLogout={() => setUser(null)} />;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AppContent />
    </QueryClientProvider>
  );
}
