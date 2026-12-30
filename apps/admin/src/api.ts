import type { BagImageExportPreview } from "./components/business/products/bag-image-export-types";
import type {
  AdminDesignsResult,
  ApiResult,
  AgentChatResponse,
  AgentHistoryResult,
  AgentImageBatchUploadResult,
  AgentImageUploadResult,
  AgentSessionSnapshot,
  AnalyticsHotProductsResult,
  AnalyticsSalesOverview,
  BagUploadOptions,
  BagUploadResult,
  BagImportBatch,
  BagImportLimits,
  BagImportDefaults,
  BagImportItem,
  BagImportPatch,
  CustomerBalanceActionPayload,
  CustomerBalanceLedgerResult,
  CustomerPriceHistoryItem,
  CustomerWechatBindingsResult,
  DesignShareFirstClaim,
  AuthUser,
  CustomerItem,
  CustomerListResult,
  CustomerSalesResult,
  CustomerStatement,
  DashboardSummary,
  InventoryActionPayload,
  InventoryActionResult,
  InventoryBalanceResult,
  InventoryCardsResult,
  InventoryLedgerResult,
  InventoryLookupResult,
  ListResult,
  ManufacturerSavePayload,
  MiniappImageCreatePayload,
  MiniappImageConfig,
  MiniappImageUpdatePayload,
  NumberSequenceSettings,
  PrintSettings,
  ProcessOrderListResult,
  ProcessOrderPayload,
  ProcessOrderRaw,
  ProcessOrderStatusPayload,
  ProductCategory,
  ProductManufacturer,
  ProductCategorySavePayload,
  ProductItem,
  ProductMediaAsset,
  ProductModelAsset,
  ProductOptions,
  ProductSavePayload,
  ProductUploadResult,
  RecentSale,
  RecentWorkflow,
  SalesCard,
  SalesDetail,
  SalesMergeCandidates,
  SalesOrderPayload,
  SalesOrderResult,
  SalesPricePreview,
  SalesPaymentUpdatePayload,
  SalesPriceUpdatePayload,
  SalesPrintTask,
  SalesProduct,
  StockDocumentItem,
  StocktakeItem,
  SystemSetting,
  TaobaoDetailExportJob,
  TransferItem,
  UserListItem,
  Warehouse
} from "./types";

export type SalesListQuery = {
  keyword?: string;
  page?: number;
  pageSize?: number;
  payStatus?: "paid" | "monthly" | "unpaid" | "";
  status?: "active" | "deleted" | "";
  dateFrom?: string;
  dateTo?: string;
};

export type CustomerListQuery = {
  keyword?: string;
  page?: number;
  pageSize?: number;
  filter?: "all" | "monthly" | "normal" | "debt" | "normal_debt" | "credit" | "no_phone";
};

export type CustomerStatementQuery = {
  month?: string;
  dateFrom?: string;
  dateTo?: string;
};

export type UserUpdatePayload = Partial<Pick<UserListItem, "role" | "is_active" | "linked_party_id">> & {
  linked_party_id?: number | null;
};

export type InventoryListQuery = {
  keyword?: string;
  skuId?: number | string;
  spuId?: number | string;
  bizGroup?: string;
  stockStatus?: string;
  warehouseId?: number | string;
  groupByProduct?: boolean;
  page?: number;
  pageSize?: number;
};

export type InventoryCardsQuery = {
  keyword?: string;
  onlyInStock?: boolean;
  limit?: number;
};

export type InventoryLookupQuery = {
  keyword?: string;
  color?: string;
  warehouseId?: number | string | null;
  limit?: number;
};

export type ProcessOrderListQuery = {
  keyword?: string;
  page?: number;
  pageSize?: number;
  filter?: "active" | "all" | "pending" | "unmade" | "pending_make" | "pending_delivery" | "completed";
  summary?: boolean;
  screenPrint?: boolean;
  urgent?: boolean;
};

export type SquareCropPayload = {
  sourceUrl: string;
  sourceX: number;
  sourceY: number;
  sourceSize: number;
  outputSize?: number;
};

export type AnalyticsHotProductsQuery = {
  period?: string;
  limit?: number;
  dimension?: "product" | "sku";
  categoryNames?: string[];
};

const AGENT_HISTORY_ENDPOINT = "/api/agent/history";
const ANALYTICS_SALES_OVERVIEW_ENDPOINT = "/api/analytics/sales-overview";

export type ApiRequestOptions = {
  signal?: AbortSignal;
};

export type TaobaoDetailExportStartOptions = {
  includeMainImage?: boolean;
  mainImageFile?: File | null;
};

export class ApiError extends Error {
  status: number;
  code: number;

  constructor(message: string, status: number, code = -1) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {})
    },
    ...init
  });
  const payload = (await response.json().catch(() => null)) as ApiResult<T> | null;
  if (!response.ok || !payload || payload.code !== 0) {
    throw new ApiError(payload?.msg || response.statusText || "请求失败", response.status, payload?.code ?? -1);
  }
  return payload.data;
}

function withRequestOptions(init?: RequestInit, options?: ApiRequestOptions): RequestInit | undefined {
  if (!init && !options?.signal) return undefined;
  return {
    ...(init || {}),
    ...(options?.signal ? { signal: options.signal } : {})
  };
}

export async function requestForm<T>(path: string, form: FormData): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "include",
    body: form
  });
  const payload = (await response.json().catch(() => null)) as ApiResult<T> | null;
  if (!response.ok || !payload || payload.code !== 0) {
    const fallback = response.status === 413
      ? "上传文件过大，超过服务器大小限制。请拆分压缩包后重试。"
      : response.statusText || "请求失败";
    throw new ApiError(payload?.msg || fallback, response.status, payload?.code ?? -1);
  }
  return payload.data;
}

function filenameFromDisposition(disposition: string | null, fallback: string) {
  if (!disposition) return fallback;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const normalMatch = disposition.match(/filename="?([^";]+)"?/i);
  if (!normalMatch?.[1]) return fallback;
  try {
    return decodeURIComponent(normalMatch[1]);
  } catch {
    return normalMatch[1];
  }
}

async function requestBlob(path: string, fallbackFilename: string): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(path, { credentials: "include" });
  if (!response.ok) {
    const contentType = response.headers.get("Content-Type") || "";
    const payload = contentType.includes("application/json")
      ? ((await response.json().catch(() => null)) as ApiResult<unknown> | null)
      : null;
    const fallbackMessage = payload?.msg || (await response.text().catch(() => "")) || response.statusText || "文件下载失败";
    throw new ApiError(fallbackMessage, response.status, payload?.code ?? -1);
  }
  return {
    blob: await response.blob(),
    filename: filenameFromDisposition(response.headers.get("Content-Disposition"), fallbackFilename)
  };
}

function customerStatementParams(options: CustomerStatementQuery = {}) {
  const params = new URLSearchParams();
  if (options.month) params.set("month", options.month);
  if (options.dateFrom) params.set("date_from", options.dateFrom);
  if (options.dateTo) params.set("date_to", options.dateTo);
  return params.toString();
}

function listParams(options: InventoryListQuery = {}) {
  const params = new URLSearchParams();
  params.set("keyword", options.keyword || "");
  params.set("page", String(options.page || 1));
  params.set("page_size", String(options.pageSize || 50));
  if (options.warehouseId && options.warehouseId !== "all") {
    params.set("warehouse_id", String(options.warehouseId));
  }
  if (options.skuId) {
    params.set("sku_id", String(options.skuId));
  }
  if (options.spuId) {
    params.set("spu_id", String(options.spuId));
  }
  if (options.bizGroup) {
    params.set("biz_group", options.bizGroup);
  }
  if (options.stockStatus && options.stockStatus !== "all") {
    params.set("stock_status", options.stockStatus);
  }
  if (options.groupByProduct) {
    params.set("group_by_product", "1");
  }
  return params.toString();
}

export type CaseCategoryInput = { name: string; sort_order: number; is_active: boolean; parent_id?: number };
export type CaseCategory = CaseCategoryInput & { id: number; count: number; effective_active?: boolean };
export type CaseDraft = {
  draft_id: string;
  title: string;
  url: string;
  thumbnail_url: string;
  width: number;
  height: number;
};
export type CaseInput = { title: string; category_id: number; draft_id?: string; weight?: number };
export type CaseItem = {
  id: number;
  weight: number;
  code: string;
  title: string;
  category_id: number;
  category_name: string;
  url: string;
  thumbnail_url: string;
  created_at: string;
};

const casesPath = "/api/cases";
export type CaseRules = {
  version: number; updated_at: string;
  keys: Record<string, string[]>; defaults: Record<string, number>;
};
export const caseApi = {
  categories: () => request<{ list: CaseCategory[]; can_manage: boolean; can_configure: boolean; rules?: CaseRules }>(casesPath + "/categories"),
  saveRules: (input: { version: number; parent_id: number; keys: CaseRules["keys"]; default_id: number | null }) =>
    request<CaseRules>(casesPath + "/categories/rules", { method: "PUT", body: JSON.stringify(input) }),
  saveCategory: (input: CaseCategoryInput, id?: number) =>
    request<unknown>(casesPath + "/categories" + (id == null ? "" : "/" + id), {
      method: id == null ? "POST" : "PATCH", body: JSON.stringify(input)
    }),
  deleteCategory: (id: number) => request<unknown>(casesPath + "/categories/" + id, { method: "DELETE" }),
  list: (category: string, keyword: string, page: number, signal?: AbortSignal) => {
    const query = new URLSearchParams({ category_id: category, keyword, page: String(page), page_size: "30" });
    return request<{ list: CaseItem[]; total: number; page: number; page_size: number }>(casesPath + "?" + query, { signal });
  },
  upload: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return requestForm<CaseDraft>(casesPath + "/drafts", form);
  },
  discard: (id: string) => request<unknown>(casesPath + "/drafts/" + encodeURIComponent(id), { method: "DELETE" }),
  create: (input: CaseInput & { draft_id: string }) => request<CaseItem>(casesPath, { method: "POST", body: JSON.stringify(input) }),
  update: (id: number, input: CaseInput | Pick<CaseInput, "category_id"> | { weight: number }) =>
    request<CaseItem>(casesPath + "/" + id, { method: "PATCH", body: JSON.stringify(input) }),
  delete: (id: number) => request<{ deleted: true }>(casesPath + "/" + id, { method: "DELETE" }),
  download: async (ids: number[]) => {
    const response = await fetch(casesPath + "/download", {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids })
    });
    if (!response.ok || response.headers.get("Content-Type")?.includes("json")) {
      const payload = await response.json().catch(() => null);
      throw new ApiError(payload?.msg || "案例下载失败", response.status, payload?.code);
    }
    return response.blob();
  }
};

export const api = {
  bagImportSuppliers: () => request<{suppliers: {id: number; name: string}[]}>("/api/product/bag-import/suppliers"),
  bagImportLimits: (options?: ApiRequestOptions) =>
    request<BagImportLimits>("/api/product/bag-import/limits", withRequestOptions(undefined, options)),
  bagImportBatches: (options?: ApiRequestOptions) =>
    request<{ batches: BagImportBatch[] }>("/api/product/bag-import/batches", withRequestOptions(undefined, options)),
  bagImportBatch: (id: string, options?: ApiRequestOptions) =>
    request<BagImportBatch>(`/api/product/bag-import/batches/${encodeURIComponent(id)}`, withRequestOptions(undefined, options)),
  createBagImportBatch: (files: File[], options: BagImportDefaults & { request_id: string }) => {
    const form = new FormData();
    files.forEach((file) => form.append(file.name.toLowerCase().endsWith(".zip") ? "archive" : "files", file, file.name));
    form.append("request_id", options.request_id);
    form.append("bag_type", options.bag_type);
    form.append("price", String(options.price));
    if (options.supplier) form.append("supplier", String(options.supplier));
    if (options.cost_price != null) form.append("cost_price", String(options.cost_price));
    form.append("is_listed", options.is_listed ? "1" : "0");
    return requestForm<BagImportBatch>("/api/product/bag-import/batches", form);
  },
  patchBagImportItem: (id: string, payload: BagImportPatch) =>
    request<BagImportItem>(`/api/product/bag-import/items/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) }),
  replaceBagImportSource: (id: string, file: File, revision: number) => {
    const form = new FormData();
    form.append("file", file, file.name);
    form.append("revision", String(revision));
    return requestForm<BagImportItem>(`/api/product/bag-import/items/${encodeURIComponent(id)}/source`, form);
  },
  generateBagImportItem: (id: string, revision: number) =>
    request<BagImportItem>(`/api/product/bag-import/items/${encodeURIComponent(id)}/generate`, { method: "POST", body: JSON.stringify({ revision }) }),
  removeBagImportItem: (id: string, revision: number) =>
    request<BagImportItem>(`/api/product/bag-import/items/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ revision }) }),
  commitBagImportBatch: (id: string, items: { id: string; revision: number }[], confirm_updates: boolean) =>
    request<BagImportBatch>(`/api/product/bag-import/batches/${encodeURIComponent(id)}/commit`, { method: "POST", body: JSON.stringify({ items, confirm_updates }) }),
  me: () => request<{ user: AuthUser }>("/api/web-auth/me"),
  login: (username: string, password: string) =>
    request<{ user: AuthUser }>("/api/web-auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password })
    }),
  logout: () => request<Record<string, never>>("/api/web-auth/logout", { method: "POST" }),
  dashboardSummary: () => request<DashboardSummary>("/api/dashboard/summary"),
  analyticsHotProducts: (query: AnalyticsHotProductsQuery = {}) => {
    const endpoint = "/api/analytics/hot-products";
    const params = new URLSearchParams();
    params.set("period", query.period || "7d");
    params.set("limit", String(query.limit || 5));
    params.set("dimension", query.dimension || "product");
    if (query.categoryNames?.length) params.set("category_names", query.categoryNames.join(","));
    return request<AnalyticsHotProductsResult>(`${endpoint}?${params.toString()}`);
  },
  analyticsSalesOverview: (period = "7d") =>
    request<AnalyticsSalesOverview>(`${ANALYTICS_SALES_OVERVIEW_ENDPOINT}?period=${encodeURIComponent(period)}`),
  agentChat: (payload: { message: string; session_id: string; user_id?: string }) =>
    request<AgentChatResponse>("/api/agent/chat", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  agentHistory: (sessionId: string) =>
    request<AgentHistoryResult>(`${AGENT_HISTORY_ENDPOINT}?session_id=${encodeURIComponent(sessionId)}`),
  updateSessionPending: (sessionId: string, state: AgentSessionSnapshot["state"], execute?: "confirm" | "cancel") =>
    request<{ session: AgentSessionSnapshot; response?: string; session_id?: string }>("/api/session/pending", {
      method: "POST",
      body: JSON.stringify({ session_id: sessionId, state, ...(execute ? { execute } : {}) })
    }),
  agentUploadLimits: () => request<{
    image_bytes: number;
    archive_bytes: number;
    image_batch_bytes?: number;
    image_batch_files?: number;
  }>("/api/images/upload-limits"),
  uploadBags: (archive: File, options: BagUploadOptions) => {
    const form = new FormData();
    form.append("archive", archive, archive.name);
    form.append("bag_type", options.bag_type);
    form.append("price", options.price);
    form.append("is_listed", options.is_listed ? "1" : "0");
    return requestForm<BagUploadResult>("/api/product/bag-upload", form);
  },
  uploadAgentImage: async (file: File, sessionId: string) => {
    const limits = await api.agentUploadLimits();
    const isArchive = file.name.toLowerCase().endsWith(".zip");
    const limit = isArchive ? limits.archive_bytes : limits.image_bytes;
    if (file.size > limit) {
      throw new ApiError(
        `${file.name} 为 ${(file.size / 1048576).toFixed(1)}MB，${isArchive ? "ZIP 压缩包" : "单张图片"}最多允许 ${limit / 1048576}MB。请缩小文件或拆分后重试。`,
        413
      );
    }
    const form = new FormData();
    form.append("image", file, file.name || `agent_${Date.now()}.jpg`);
    form.append("session_id", sessionId);
    return requestForm<AgentImageUploadResult>("/api/images/upload", form);
  },
  uploadAgentImages: async (files: File[], sessionId: string, batchId: string) => {
    if (!files.length) throw new ApiError("请至少选择一张设计稿图片", 400);
    if (files.length > 6) throw new ApiError("一次最多上传 6 张设计稿图片", 400);
    if (files.some((file) => file.name.toLowerCase().endsWith(".zip") || ["application/zip", "application/x-zip-compressed"].includes(file.type))) {
      throw new ApiError("设计稿图片不能与 ZIP 混合上传", 400);
    }
    const limits = await api.agentUploadLimits();
    for (const file of files) {
      if (file.size > limits.image_bytes) {
        throw new ApiError(
          `${file.name} 为 ${(file.size / 1048576).toFixed(1)}MB，单张图片最多允许 ${limits.image_bytes / 1048576}MB。`,
          413
        );
      }
    }
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    const batchByteLimit = limits.image_batch_bytes || limits.archive_bytes;
    if (totalBytes > batchByteLimit) {
      throw new ApiError(`本批图片超过 ${batchByteLimit / 1048576}MB，请减少图片后重试。`, 413);
    }
    const form = new FormData();
    files.forEach((file) => form.append("images", file, file.name || `design_${Date.now()}.jpg`));
    form.append("session_id", sessionId);
    form.append("batch_id", batchId);
    return requestForm<AgentImageBatchUploadResult>("/api/images/upload-batch", form);
  },
  recentOrders: (limit = 6) =>
    request<{ sales: RecentSale[]; workflows: RecentWorkflow[] }>(`/api/orders/recent?limit=${limit}`),
  workflowOrders: (query: ProcessOrderListQuery = {}, options?: ApiRequestOptions) => {
    const params = new URLSearchParams();
    params.set("keyword", query.keyword || "");
    params.set("page", String(query.page || 1));
    params.set("page_size", String(query.pageSize || 30));
    params.set("filter", query.filter || "active");
    if (query.summary) params.set("summary", "1");
    if (query.screenPrint) params.set("screen_print", "1");
    if (query.urgent) params.set("urgent", "1");
    return request<ProcessOrderListResult>(`/api/workflow/orders?${params.toString()}`, withRequestOptions(undefined, options));
  },
  saveWorkflowOrder: (payload: ProcessOrderPayload) =>
    request<ProcessOrderRaw>("/api/workflow/orders", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  uploadWorkflowOrderImage: (file: File) => {
    const form = new FormData();
    form.append("image", file, file.name || `workflow_${Date.now()}.jpg`);
    return requestForm<ProductUploadResult>("/api/workflow/images/upload", form);
  },
  updateWorkflowOrderStatus: (id: number, payload: ProcessOrderStatusPayload) =>
    request<ProcessOrderRaw>(`/api/workflow/orders/${id}/status`, {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  deleteWorkflowOrder: (id: number) =>
    request<{ id: number; affected?: number }>(`/api/workflow/orders/${id}`, {
      method: "DELETE"
    }),
  customers: (query: CustomerListQuery | string = "", limit = 80, options?: ApiRequestOptions) => {
    if (typeof query === "string") {
      return request<CustomerListResult>(
        `/api/customers?keyword=${encodeURIComponent(query)}&limit=${limit}`,
        withRequestOptions(undefined, options)
      );
    }
    const params = new URLSearchParams();
    params.set("keyword", query.keyword || "");
    params.set("page", String(query.page || 1));
    params.set("page_size", String(query.pageSize || 18));
    params.set("filter", query.filter || "all");
    return request<CustomerListResult>(`/api/customers?${params.toString()}`, withRequestOptions(undefined, options));
  },
  quickCustomers: (keyword = "") =>
    request<CustomerItem[]>(`/api/customer/list?keyword=${encodeURIComponent(keyword)}`),
  createCustomer: (payload: { name: string; contacts_name?: string; contacts_tel?: string }) =>
    request<CustomerItem>("/api/customer/create", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateCustomerMonthly: (id: number, isMonthlyCustomer: boolean) =>
    request<{ id: number; is_monthly_customer: number }>(`/api/customers/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ is_monthly_customer: isMonthlyCustomer ? 1 : 0 })
    }),
  updateCustomer: (id: number, payload: { name?: string; contacts_name?: string; phone?: string; address?: string }) =>
    request<Record<string, unknown>>(`/api/customers/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  customerSales: (id: number, options: { page?: number; pageSize?: number; period?: string; month?: string; payStatus?: string } = {}) => {
    const params = new URLSearchParams();
    params.set("page", String(options.page || 1));
    params.set("page_size", String(options.pageSize || 20));
    if (options.period) params.set("period", options.period);
    if (options.month) params.set("month", options.month);
    if (options.payStatus) params.set("pay_status", options.payStatus);
    return request<CustomerSalesResult>(`/api/customers/${id}/sales?${params.toString()}`);
  },
  customerBalanceLedger: (id: number, page = 1, pageSize = 20) =>
    request<CustomerBalanceLedgerResult>(
      `/api/customers/${id}/balance-ledger?page=${page}&page_size=${pageSize}`
    ),
  customerStatement: (id: number, options: CustomerStatementQuery = {}) => {
    const query = customerStatementParams(options);
    return request<CustomerStatement>(`/api/customers/${id}/statement${query ? `?${query}` : ""}`);
  },
  customerStatementPdfUrl: (id: number, options: CustomerStatementQuery = {}) => {
    const params = new URLSearchParams(customerStatementParams(options));
    params.set("_", String(Date.now()));
    const query = params.toString();
    return `/api/customers/${id}/statement.pdf${query ? `?${query}` : ""}`;
  },
  applyCustomerBalance: (id: number, payload: CustomerBalanceActionPayload) =>
    request<Record<string, unknown>>(`/api/customers/${id}/balance`, {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  customerWechatBindings: (id: number) =>
    request<CustomerWechatBindingsResult>(`/api/customers/${id}/wechat-bindings`),
  unbindCustomerWechat: (customerId: number, userId: number) =>
    request<{ customer_id: number; user_id: number; unbound: boolean }>(
      `/api/customers/${customerId}/wechat-bindings/${userId}`,
      { method: "DELETE" }
    ),
  adminDesigns: (options: { customerId?: number; keyword?: string; page?: number; pageSize?: number } = {}) => {
    const params = new URLSearchParams();
    if (options.customerId) params.set("customer_id", String(options.customerId));
    if (options.keyword) params.set("keyword", options.keyword);
    params.set("page", String(options.page || 1));
    params.set("page_size", String(options.pageSize || 20));
    return request<AdminDesignsResult>(`/api/admin/designs?${params.toString()}`);
  },
  resetAdminDesignShareClaim: (orderId: string, shareId: string) =>
    request<{ shareId: string; firstClaim: DesignShareFirstClaim }>(
      `/api/admin/designs/${encodeURIComponent(orderId)}/shares/${encodeURIComponent(shareId)}/reset-claim`,
      { method: "POST", body: JSON.stringify({}) }
    ),
  salesCards: (query: SalesListQuery | string = "", page = 1, pageSize = 20, requestOptions?: ApiRequestOptions) => {
    const salesQuery: SalesListQuery = typeof query === "string" ? { keyword: query, page, pageSize } : query;
    const params = new URLSearchParams();
    params.set("keyword", salesQuery.keyword || "");
    params.set("page", String(salesQuery.page || 1));
    params.set("page_size", String(salesQuery.pageSize || 20));
    if (salesQuery.payStatus) params.set("pay_status", salesQuery.payStatus);
    if (salesQuery.status) params.set("status", salesQuery.status);
    if (salesQuery.dateFrom) params.set("date_from", salesQuery.dateFrom);
    if (salesQuery.dateTo) params.set("date_to", salesQuery.dateTo);
    return request<ListResult<SalesCard>>(`/api/sales/cards?${params.toString()}`, withRequestOptions(undefined, requestOptions));
  },
  salesDetail: (id: number, options?: ApiRequestOptions) =>
    request<SalesDetail>(`/api/sales/${id}/detail`, withRequestOptions(undefined, options)),
  salesMergeCandidates: (id: number, options?: ApiRequestOptions) =>
    request<SalesMergeCandidates>(
      `/api/sales/${id}/merge-candidates`,
      withRequestOptions(undefined, options)
    ),
  updateSalesPayment: (id: number, payload: SalesPaymentUpdatePayload) =>
    request<{
      id: number;
      sales_id?: number;
      pay_status: string;
      pay_status_text: string;
      pay_type: string;
      pay_type_text: string;
      balance_action?: string;
    }>(`/api/sales/${id}/payment`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  searchProductsForSales: (keyword: string, pageSize = 20, options?: ApiRequestOptions) =>
    request<ListResult<SalesProduct>>(
      `/api/product/list?keyword=${encodeURIComponent(keyword)}&page=1&page_size=${pageSize}&group=1`,
      withRequestOptions(undefined, options)
    ),
  productList: (options: {
    keyword?: string;
    page?: number;
    pageSize?: number;
    categoryId?: string | number;
    productType?: string;
    listedState?: string;
    stockMode?: string;
    quality?: string;
  } = {}, requestOptions?: ApiRequestOptions) => {
    const params = new URLSearchParams();
    params.set("keyword", options.keyword || "");
    params.set("page", String(options.page || 1));
    params.set("page_size", String(options.pageSize || 20));
    params.set("group", "1");
    if (options.categoryId) params.set("category_id", String(options.categoryId));
    if (options.productType) params.set("product_type", options.productType);
    if (options.listedState) params.set("listed_state", options.listedState);
    if (options.stockMode) params.set("stock_mode", options.stockMode);
    if (options.quality) params.set("quality", options.quality);
    return request<ListResult<ProductItem>>(`/api/product/list?${params.toString()}`, withRequestOptions(undefined, requestOptions));
  },
  productCategories: (options?: ApiRequestOptions) =>
    request<ListResult<ProductCategory>>("/api/product/categories", withRequestOptions(undefined, options)),
  productDetail: (id: number, options?: ApiRequestOptions) =>
    request<ProductItem>(`/api/product/${id}`, withRequestOptions(undefined, options)),
  bagImageExportPreview: (skuId: number) =>
    request<BagImageExportPreview>(`/api/product/${skuId}/bag-image-export/preview`),
  bagImageExportBatchPreview: (product_ids: number[]) =>
    request<{ products: BagImageExportPreview[]; manifest_token: string; image_count: number; title: string }>("/api/product/bag-image-export/batch/preview", { method: "POST", body: JSON.stringify({ product_ids }) }),
  startBagImageExportBatch: (payload: { product_ids: number[]; manifest_token: string; request_id: string }) =>
    request<TaobaoDetailExportJob>("/api/product/bag-image-export/batch/jobs", { method: "POST", body: JSON.stringify(payload) }),
  startBagImageExport: (skuId: number, payload: { manifest_token: string; request_id: string }) =>
    request<TaobaoDetailExportJob>(`/api/product/${skuId}/bag-image-export/jobs`, { method: "POST", body: JSON.stringify(payload) }),
  bagImageExportJobs: (ids: string[]) =>
    request<{ list: TaobaoDetailExportJob[] }>(`/api/product/bag-image-export/jobs?ids=${ids.map(encodeURIComponent).join(",")}`),
  downloadBagImageExportJob: (jobId: string, fallbackFilename = "bag-images.zip") =>
    requestBlob(`/api/product/bag-image-export/jobs/${encodeURIComponent(jobId)}/download`, fallbackFilename),
  exportProductTaobaoDetail: (id: number) =>
    requestBlob(`/api/product/${id}/taobao-detail-export`, `taobao-detail-${id}.zip`),
  startProductTaobaoDetailExport: (id: number, options: TaobaoDetailExportStartOptions = {}) => {
    if (options.includeMainImage) {
      if (!options.mainImageFile) throw new Error("请上传淘宝主图 PNG");
      const form = new FormData();
      form.append("include_main_image", "1");
      form.append("main_image", options.mainImageFile);
      return requestForm<TaobaoDetailExportJob>(`/api/product/${id}/taobao-detail-export/jobs`, form);
    }
    return request<TaobaoDetailExportJob>(`/api/product/${id}/taobao-detail-export/jobs`, { method: "POST" });
  },
  productTaobaoDetailExportJob: (jobId: string) =>
    request<TaobaoDetailExportJob>(`/api/product/taobao-detail-export/jobs/${encodeURIComponent(jobId)}`),
  productTaobaoDetailExportJobs: (ids: string[]) =>
    request<{ list: TaobaoDetailExportJob[] }>(
      `/api/product/taobao-detail-export/jobs?ids=${ids.join(",").split(",").map(encodeURIComponent).join(",")}`
    ),
  downloadProductTaobaoDetailExportJob: (jobId: string, fallbackFilename = "taobao-detail.zip") =>
    requestBlob(`/api/product/taobao-detail-export/jobs/${encodeURIComponent(jobId)}/download`, fallbackFilename),
  productOptions: (id?: number, options?: ApiRequestOptions) =>
    request<ProductOptions>(`/api/product/options${id ? `?id=${id}` : ""}`, withRequestOptions(undefined, options)),
  saveProduct: (payload: ProductSavePayload) =>
    request<{ id?: number; sku_ids?: number[]; spu_id?: number; model_cleanup?: { status: string; warning?: string } }>("/api/product/save", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  deleteProduct: (ids: Array<number | string> | number | string) =>
    request<{ ids?: number[]; sku_ids?: number[]; spu_ids?: number[]; affected?: number }>("/api/product/delete", {
      method: "POST",
      body: JSON.stringify({ ids: Array.isArray(ids) ? ids : [ids] })
    }),
  updateProductShelves: (
    id: number,
    state: number,
    options: { spuId?: number; skuIds?: Array<number | string> } = {}
  ) =>
    request<{ id?: number; spu_id?: number; sku_ids?: number[]; is_listed: number; affected?: number }>(
      `/api/product/${id}/shelves`,
      {
        method: "POST",
        body: JSON.stringify({ state, spu_id: options.spuId, sku_ids: options.skuIds })
      }
    ),
  uploadProductImage: (file: File) => {
    const form = new FormData();
    form.append("image", file, file.name || `product_${Date.now()}.jpg`);
    return requestForm<ProductUploadResult>("/api/product/upload", form);
  },
  uploadProductModel: (file: File, onProgress?: (percent: number) => void): Promise<ProductModelAsset> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/product/models/upload");
      xhr.withCredentials = true;
      xhr.timeout = 300_000;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress?.(Math.min(100, Math.floor(event.loaded / event.total * 100)));
      };
      xhr.onload = () => {
        let payload: ApiResult<ProductModelAsset> | null = null;
        try { payload = JSON.parse(xhr.responseText) as ApiResult<ProductModelAsset>; } catch { /* Keep a readable error for non-JSON proxy responses. */ }
        if (xhr.status < 200 || xhr.status >= 300 || payload?.code !== 0 || !payload.data?.id || !payload.data.url) {
          reject(new ApiError(payload?.msg || (xhr.status === 413 ? "模型文件最多允许 50MB" : "模型上传失败，请重试"), xhr.status, payload?.code ?? -1));
          return;
        }
        resolve(payload.data);
      };
      xhr.onerror = () => reject(new ApiError("网络中断，模型上传结果未知，请稍后重试", 0));
      xhr.ontimeout = () => reject(new ApiError("模型上传超时，请稍后重试", 408));
      const form = new FormData();
      form.append("model", file);
      xhr.send(form);
    }),
  deletePendingProductModel: (assetId: number) =>
    request<{ id: number; storage_deleted: boolean }>(`/api/product/models/${assetId}/pending`, { method: "DELETE" }),
  cropProductImageSquare: (payload: SquareCropPayload) =>
    request<ProductUploadResult>("/api/product/crop-square", {
      method: "POST",
      body: JSON.stringify({
        url: payload.sourceUrl,
        source_x: payload.sourceX,
        source_y: payload.sourceY,
        source_size: payload.sourceSize,
        output_size: payload.outputSize || 1200
      })
    }),
  setCategoryCycle: (enabled: boolean) => request<{ enabled: boolean }>("/api/miniapp/image-config", {
    method: "PATCH", body: JSON.stringify({ target_type: "category_cycle", enabled })
  }),
  miniappImageConfig: () => request<MiniappImageConfig & { category_cycle: boolean }>("/api/miniapp/image-config"),
  uploadMiniappImage: (file: File) => {
    const form = new FormData();
    form.append("image", file, file.name || `miniapp_${Date.now()}.jpg`);
    return requestForm<ProductUploadResult>("/api/miniapp/image-config/upload", form);
  },
  setCasesTab: (id: number, enabled: boolean) =>
    request<{ enabled: boolean }>("/api/miniapp/image-config", {
      method: "PATCH", body: JSON.stringify({ target_type: "cases_tab", id, enabled })
    }),
  saveDesignPreview: (preview: NonNullable<MiniappImageConfig["design_preview"]>) =>
    request<{ value: typeof preview }>("/api/miniapp/image-config", {
      method: "PATCH", body: JSON.stringify({ target_type: "design_preview", ...preview })
    }),
  updateMiniappImage: (payload: MiniappImageUpdatePayload) =>
    request<{ id: number; affected?: number }>("/api/miniapp/image-config", {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  createMiniappImageAsset: (payload: MiniappImageCreatePayload) =>
    request<{ id: number; scene: string; name: string }>("/api/miniapp/image-config/assets", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  deleteMiniappImageAsset: (id: number) =>
    request<{ id: number; affected?: number }>(`/api/miniapp/image-config/assets/${id}`, {
      method: "DELETE"
    }),
  productMedia: (
    options: { page?: number; pageSize?: number; mediaType?: string; productId?: number; includePending?: boolean } = {},
    requestOptions?: ApiRequestOptions
  ) => {
    const params = new URLSearchParams();
    params.set("page", String(options.page || 1));
    params.set("page_size", String(options.pageSize || 24));
    if (options.mediaType) params.set("media_type", options.mediaType);
    if (options.productId) params.set("product_id", String(options.productId));
    if (options.includePending !== undefined) params.set("include_pending", options.includePending ? "1" : "0");
    return request<ListResult<ProductMediaAsset>>(`/api/product/media?${params.toString()}`, withRequestOptions(undefined, requestOptions));
  },
  deleteProductMedia: (id: number) =>
    request<{ id: number; affected: number }>(`/api/product/media/${id}`, {
      method: "DELETE"
    }),
  deletePendingProductMedia: (ids: number[]) =>
    request<{ ids: number[]; affected: number }>("/api/product/media/pending", {
      method: "DELETE",
      body: JSON.stringify({ ids })
    }),
  customerPrice: (customerId: number, productId: number) =>
    request<{ price: number | string | null }>(
      `/api/customer/price?customer_id=${customerId}&product_id=${productId}`
    ),
  pricePreview: (customerId: number, productId: number, quantity = 1, unitId?: number) => {
    const params = new URLSearchParams({
      customer_id: String(customerId),
      product_id: String(productId),
      quantity: String(quantity)
    });
    if (unitId) params.set("unit_id", String(unitId));
    return request<SalesPricePreview>(`/api/sales/price-preview?${params.toString()}`);
  },
  customerPriceHistory: (id: number, page = 1, pageSize = 20) =>
    request<ListResult<CustomerPriceHistoryItem>>(
      `/api/customers/${id}/price-history?page=${page}&page_size=${pageSize}`
    ),
  customerPriceMemories: (id: number, page = 1, pageSize = 20) =>
    request<ListResult<CustomerPriceHistoryItem>>(
      `/api/customers/${id}/price-memories?page=${page}&page_size=${pageSize}`
    ),
  updateCustomerPriceMemory: (customerId: number, memoryId: number, payload: { unit_price: number; note?: string }) =>
    request<{ id: number; unit_price: string }>(`/api/customers/${customerId}/price-memories/${memoryId}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  updateSalesPrices: (id: number, payload: SalesPriceUpdatePayload) =>
    request<{
      id: number;
      sales_id?: number;
      changed_count: number;
      goods_amount: string;
      receivable_amount: string;
      balance_delta?: string;
    }>(`/api/sales/${id}/prices`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  deleteCustomerPriceMemory: (customerId: number, memoryId: number) =>
    request<{ id: number }>(`/api/customers/${customerId}/price-memories/${memoryId}`, {
      method: "DELETE"
    }),
  retailPrice: (productId: number) =>
    request<{ price: number | string | null }>(`/api/product/retail-price?product_id=${productId}`),
  createSalesOrder: (payload: SalesOrderPayload) =>
    request<SalesOrderResult>("/api/sales/add", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  createSalesPrintTask: (id: number, terminal_id?: number) =>
    request<SalesPrintTask>(`/api/sales/${id}/print-task`, {
      method: "POST",
      body: JSON.stringify({terminal_id})
    }),
  salesPrintTaskStatus: (id: number) =>
    request<SalesPrintTask>(`/api/sales/print-tasks/${id}`),
  deleteSales: (id: number) =>
    request<{ id: number }>(`/api/sales/${id}`, {
      method: "DELETE"
    }),
  skuNumberSettings: () => request<NumberSequenceSettings>("/api/settings/number/sku"),
  saveSkuNumberSettings: (payload: Partial<NumberSequenceSettings>) =>
    request<NumberSequenceSettings>("/api/settings/number/sku", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  systemSetting: (key: string) => request<SystemSetting>(`/api/settings/system/${encodeURIComponent(key)}`),
  saveSystemSetting: (key: string, payload: { value: Record<string, unknown> }) =>
    request<SystemSetting>(`/api/settings/system/${encodeURIComponent(key)}`, {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  saveProductCategory: (payload: ProductCategorySavePayload) =>
    request<{ category: ProductCategory; synced?: { sku?: number; spu?: number } }>("/api/product/categories", {
      method: payload.id ? "PATCH" : "POST",
      body: JSON.stringify(payload)
    }),
  manufacturers: () => request<ListResult<ProductManufacturer>>("/api/settings/manufacturers"),
  saveManufacturer: (payload: ManufacturerSavePayload) =>
    request<{ manufacturer: ProductManufacturer }>("/api/settings/manufacturers", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  updateManufacturerStatus: (id: number, status: "active" | "inactive") =>
    request<{ manufacturer: ProductManufacturer }>(`/api/settings/manufacturers/${id}/status`, {
      method: "POST",
      body: JSON.stringify({ status })
    }),
  salesPrintSettings: () => request<PrintSettings>("/api/settings/print/sales"),
  saveSalesPrintSettings: (payload: Partial<PrintSettings>) =>
    request<PrintSettings>("/api/settings/print/sales", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  users: (keyword = "", page = 1, pageSize = 20) =>
    request<ListResult<UserListItem>>(
      `/api/users?keyword=${encodeURIComponent(keyword)}&page=${page}&page_size=${pageSize}`
    ),
  updateUser: (id: number, payload: UserUpdatePayload) =>
    request<{ affected: number; id: number }>(`/api/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),
  warehouses: (options?: ApiRequestOptions) =>
    request<ListResult<Warehouse>>("/api/warehouses", withRequestOptions(undefined, options)),
  inventoryCards: (query: InventoryCardsQuery = {}) => {
    const endpoint = "/api/inventory/cards";
    const params = new URLSearchParams();
    params.set("keyword", query.keyword || "");
    params.set("only_in_stock", query.onlyInStock === false ? "0" : "1");
    params.set("limit", String(query.limit || 12));
    return request<InventoryCardsResult>(`${endpoint}?${params.toString()}`);
  },
  inventoryLookup: (query: InventoryLookupQuery = {}) => {
    const endpoint = "/api/inventory/lookup";
    const params = new URLSearchParams();
    params.set("keyword", query.keyword || "");
    if (query.color) params.set("color", query.color);
    if (query.warehouseId !== undefined && query.warehouseId !== null && query.warehouseId !== "") {
      params.set("warehouse_id", String(query.warehouseId));
    }
    params.set("limit", String(query.limit || 40));
    return request<InventoryLookupResult>(`${endpoint}?${params.toString()}`);
  },
  inventoryBalances: (query: InventoryListQuery = {}, options?: ApiRequestOptions) =>
    request<InventoryBalanceResult>(`/api/inventory/balances?${listParams(query)}`, withRequestOptions(undefined, options)),
  inventoryLedger: (query: InventoryListQuery = {}, options?: ApiRequestOptions) =>
    request<InventoryLedgerResult>(`/api/inventory/ledger?${listParams(query)}`, withRequestOptions(undefined, options)),
  stockDocuments: (query: InventoryListQuery = {}, options?: ApiRequestOptions) =>
    request<ListResult<StockDocumentItem>>(`/api/stock-documents?${listParams(query)}`, withRequestOptions(undefined, options)),
  stocktakes: (query: InventoryListQuery = {}, options?: ApiRequestOptions) =>
    request<ListResult<StocktakeItem>>(`/api/stocktakes?${listParams(query)}`, withRequestOptions(undefined, options)),
  transfers: (query: InventoryListQuery = {}, options?: ApiRequestOptions) =>
    request<ListResult<TransferItem>>(`/api/transfers?${listParams(query)}`, withRequestOptions(undefined, options)),
  createInventoryPurchase: (payload: InventoryActionPayload) =>
    request<InventoryActionResult>("/api/inventory/purchase", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  createInventoryTransfer: (payload: InventoryActionPayload) =>
    request<InventoryActionResult>("/api/inventory/transfer", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  createInventoryStocktake: (payload: InventoryActionPayload) =>
    request<InventoryActionResult>("/api/inventory/stocktaking", {
      method: "POST",
      body: JSON.stringify(payload)
    })
};
