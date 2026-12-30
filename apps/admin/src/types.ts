export type BagType = "岩茶" | "红茶" | "宽版";

export type BagImportCrop = { x: number; y: number; width: number; height: number };
export type BagImportPoint = { x: number; y: number };
export type BagImportDimensions = { width: number; height: number };
export type BagImportLimits = { image_bytes: number; archive_bytes: number; batch_bytes: number; image_pixels: number; max_files: number };
export type BagImportDefaults = { bag_type: BagType; price: number; is_listed: boolean; supplier?: number; cost_price?: number | null };
export type BagImportItem = {
  supplier?: number | null;
  cost_price?: number | null;
  id: string;
  batch_id: string;
  index: number;
  filename: string;
  title: string;
  code: string;
  bag_type: BagType;
  category_id: number;
  category_name: string;
  price: number;
  is_listed: boolean;
  revision: number;
  generated_revision: number | null;
  status: "queued" | "preparing" | "generating" | "ready" | "failed" | "committing" | "committed" | "removed" | "expired";
  error: string;
  target_product: { id: number; title: string } | null;
  product_id?: number;
  spu_id?: number;
  source_url: string;
  editor_url?: string | null;
  editor_pending?: boolean;
  editor_error?: string;
  standard_url?: string;
  main_url?: string;
  detail_url?: string;
  rotation: 0 | 90 | 180 | 270;
  crop: BagImportCrop | null;
  quad_points?: BagImportPoint[] | null;
  auto_quad_points?: BagImportPoint[] | null;
  auto_quad_error?: string;
  expires_at: string;
  preview_stale: boolean;
  dimensions_mm?: BagImportDimensions;
  dimensions_custom?: boolean;
  dimensions_updating?: boolean;
};
export type BagImportBatch = {
  id: string;
  created_at: string;
  expires_at: string;
  items: BagImportItem[];
  defaults: BagImportDefaults;
};
export type BagImportPatch = { revision: number } & Partial<Pick<BagImportItem,
  "title" | "bag_type" | "category_id" | "price" | "cost_price" | "supplier" | "is_listed" | "rotation" | "crop" | "quad_points"
>> & { dimensions_mm?: BagImportDimensions | null };

export type BagUploadOptions = {
  bag_type: BagType;
  price: string;
  is_listed: boolean;
};

export type BagUploadSuccess = {
  index: number;
  title: string;
  code: string;
  action: string;
  category_name: string;
  price: number;
  is_listed: boolean;
  product_id?: number;
  spu_id?: number;
};

export type BagUploadFailure = {
  index: number;
  title: string;
  filename?: string;
  error: string;
};

export type BagUploadResult = {
  bag_type: string;
  price: number;
  is_listed: boolean;
  total: number;
  success: BagUploadSuccess[];
  failures: BagUploadFailure[];
  summary: string;
};

export type ApiResult<T> = {
  code: number;
  msg?: string;
  data: T;
};

export type AuthUser = {
  workorder_scopes?: string[];
  id: number;
  native_user_id?: number;
  username: string;
  display_name: string;
  role: string;
  role_text: string;
  permissions: string[];
  approval_status: string;
  is_admin: number;
  is_active: number;
};

export type DashboardSummary = {
  today_sales_count: number;
  today_sales_amount: string;
  pending_workflow_count: number;
  updated_at: number;
};

export type AnalyticsHotProduct = {
  rank: number;
  product_id: number;
  sku_id: number;
  sku_no?: string;
  title: string;
  color?: string;
  image?: string;
  image_url?: string;
  sold_qty: number;
  amount: string;
  amount_value?: number;
  order_count: number;
  customer_count: number;
  last_sold_at?: string;
};

export type AnalyticsHotProductsResult = {
  period: string;
  dimension: "product" | "sku" | string;
  limit: number;
  category_names?: string[];
  items: AnalyticsHotProduct[];
  source: string;
};

export type AnalyticsSalesOverviewKpi = {
  sales_amount: string;
  sales_amount_value?: number;
  order_count: number;
  item_quantity: number;
  customer_count: number;
  average_order_amount: string;
  average_order_amount_value?: number;
};

export type AnalyticsSalesTrendItem = {
  date: string;
  sales_amount: string;
  sales_amount_value?: number;
  order_count: number;
};

export type AnalyticsRecentSale = {
  id: number;
  sales_no?: string;
  customer_name: string;
  product_summary: string;
  receivable_amount: string;
  receivable_amount_value?: number;
  pay_status?: string;
  pay_status_text?: string;
  pay_type?: string;
  pay_type_text?: string;
  sales_at?: string;
};

export type AnalyticsSalesOverview = {
  period: string;
  kpi: AnalyticsSalesOverviewKpi;
  trend: AnalyticsSalesTrendItem[];
  recent_sales: AnalyticsRecentSale[];
  source: string;
};

export type TaobaoDetailExportStep = {
  key: string;
  label: string;
  status: "pending" | "running" | "completed" | "failed" | string;
};

export type TaobaoDetailExportJob = {
  job_id: string;
  product_id: number;
  status: "pending" | "running" | "completed" | "failed" | string;
  message?: string;
  progress: number;
  steps: TaobaoDetailExportStep[];
  include_main_image: boolean;
  filename?: string;
  html_filename?: string;
  taobao_title?: string;
  error?: string;
  download_url?: string;
  created_at?: number;
  updated_at?: number;
  completed_at?: number;
};

export type WorkbenchInventoryColor = {
  product_id?: number;
  color: string;
  total_stock: number;
  warehouses: Record<string, number>;
};

export type WorkbenchInventoryCard = {
  product_id?: number;
  title: string;
  piece_text?: string;
  total_stock: number;
  status_text?: string;
  colors: WorkbenchInventoryColor[];
};

export type InventoryCardsResult = {
  list: WorkbenchInventoryCard[];
  source?: string;
};

export type WorkbenchInventoryLookupWarehouse = {
  id?: number | string | null;
  name: string;
};

export type WorkbenchInventoryLookupRow = {
  product_id?: number | string | null;
  sku_id?: number | string | null;
  spu_id?: number | string | null;
  sku_no?: string;
  title: string;
  color?: string;
  unit_name?: string;
  piece_text?: string;
  is_stock_item?: number;
  warehouses: Record<string, number>;
  warehouse_ids?: Record<string, number | string | null>;
  total_stock: number;
};

export type InventoryLookupResult = {
  list: WorkbenchInventoryLookupRow[];
  warehouses: WorkbenchInventoryLookupWarehouse[];
  total?: number;
  keyword?: string;
  color?: string;
  warehouse_id?: number | string | null;
  source?: string;
};

export type AgentMessageHistoryItem = {
  role: "user" | "assistant" | string;
  content: string;
};

export type AgentSessionSnapshot = {
  has_pending?: boolean;
  pending_intent?: string | null;
  pending_action?: string;
  state?: Record<string, unknown> | null;
  last_extraction?: Record<string, unknown>;
  last_order?: Record<string, unknown>;
};

export type AgentChatResponse = {
  response: string;
  session_id: string;
  session?: AgentSessionSnapshot;
  inventory_lookup?: InventoryLookupResult | null;
};

export type AgentHistoryResult = {
  session_id: string;
  history: AgentMessageHistoryItem[];
  session?: AgentSessionSnapshot;
};

export type AgentImageUploadResult = AgentChatResponse & {
  image_path?: string;
  result?: {
    preview_url?: string;
    image_path?: string;
    mode?: string;
    [key: string]: unknown;
  };
};

export type RecentSale = {
  id?: number;
  sales_no?: string;
  customer_name?: string;
  product_summary?: string;
  total_quantity?: number;
  receivable_amount?: string;
  date_text?: string;
};

export type RecentWorkflow = {
  id?: number;
  customer_name?: string;
  goods_name?: string;
  goods_color?: string;
  order_quantity?: number;
  status_text?: string;
};

export type ProcessOrderRaw = {
  sales_order_id?: number | null;
  sales_no?: string;
  progress_level?: number;
  id: number;
  order_id?: number;
  workflow_no?: string;
  customer_name?: string;
  customer_phone?: string;
  goods_name?: string;
  goods_color?: string;
  color?: string;
  order_quantity?: string | number;
  is_screen_print?: number | boolean;
  is_screen_print_text?: string;
  is_made?: number | boolean;
  is_delivered?: number | boolean;
  order_type?: number | string;
  status?: string;
  status_text?: string;
  order_time_text?: string;
  complete_time_text?: string;
  order_images?: string[] | string | null;
  remark?: string;
  created_by_user_id?: number | null;
  created_by_name?: string;
};

export type ProcessOrder = {
  id: number;
  raw: ProcessOrderRaw;
  customerName: string;
  customerPhone: string;
  goodsName: string;
  color: string;
  quantity: number;
  screenPrint: boolean;
  made: boolean;
  delivered: boolean;
  completed: boolean;
  statusText: string;
  orderTimeText: string;
  completeTimeText: string;
  imageUrls: string[];
  creatorName: string;
  remark: string;
};

export type ProcessOrderListResult = ListResult<ProcessOrderRaw> & {
  summary?: Record<"total" | "pending_make" | "pending_delivery" | "completed" | "screen_print", number>;
  filter?: string;
};

export type ProcessOrderPayload = {
  id?: number;
  order_id?: number;
  customer_name: string;
  customer_phone?: string;
  goods_name: string;
  color?: string;
  order_quantity?: number | string;
  is_screen_print?: number | boolean;
  is_made?: number;
  is_delivered?: number;
  order_type?: number;
  order_images?: string[];
  remark?: string;
};

export type ProcessOrderStatusPayload = {
  field: "is_made" | "is_delivered" | "order_type" | "stage";
  value: number;
};

export type CustomerItem = {
  id: number;
  customer_id?: number;
  name?: string;
  customer_name?: string;
  company_name?: string;
  contacts_name?: string;
  phone?: string;
  mobile?: string;
  contacts_tel?: string;
  address?: string;
  is_monthly_customer?: number;
  existed?: boolean;
  latest_order_at?: string;
  latest_order_amount?: string;
  year_amount?: string;
  balance_amount?: string;
  sales_count?: number;
};

export type CustomerListSummary = {
  total: number;
  monthly: number;
  debt: number;
  normal_debt?: number;
  monthly_debt?: number;
  no_phone?: number;
  credit?: number;
  credit_amount: string;
  debt_amount: string;
};

export type CustomerListResult = ListResult<CustomerItem> & {
  filter?: string;
  summary?: CustomerListSummary;
};

export type CustomerSalesItem = {
  id: number;
  sales_no?: string;
  status?: string;
  status_text?: string;
  pay_type?: string;
  pay_type_text?: string;
  pay_status?: string;
  pay_status_text?: string;
  total_quantity?: string | number;
  goods_amount?: string;
  receivable_amount?: string;
  sales_at?: string;
  created_by_name?: string;
  items_preview?: string;
  note?: string;
};

export type CustomerSalesSummary = {
  period?: string;
  label?: string;
  total: number;
  total_amount: string;
  unpaid_amount: string;
  balance_amount: string;
};

export type CustomerSalesResult = ListResult<CustomerSalesItem> & {
  summary: CustomerSalesSummary;
};

export type CustomerBalanceLedgerItem = {
  id: number;
  ledger_no: string;
  customer_id: number;
  entry_type: string;
  entry_type_text: string;
  pay_type?: string;
  pay_type_text?: string;
  amount: string;
  applied_amount: string;
  balance_delta: string;
  related_month?: string;
  note?: string;
  created_by_name?: string;
  created_at?: string;
};

export type CustomerBalanceSummary = {
  customer_id: number;
  customer_name: string;
  wallet_amount: string;
  debt_amount: string;
  balance_amount: string;
};

export type CustomerBalanceLedgerResult = ListResult<CustomerBalanceLedgerItem> & {
  summary: CustomerBalanceSummary;
};

export type CustomerStatementSalesLine = {
  line_no?: number;
  sku_no?: string;
  title?: string;
  color?: string;
  quantity?: string;
  unit_price?: string;
  amount?: string;
  warehouse_name?: string;
};

export type CustomerStatementSalesItem = {
  id: number;
  sales_no?: string;
  sales_at?: string;
  pay_status?: string;
  pay_status_text?: string;
  pay_type?: string;
  pay_type_text?: string;
  total_quantity?: string;
  goods_amount?: string;
  receivable_amount?: string;
  created_by_name?: string;
  items?: CustomerStatementSalesLine[];
};

export type CustomerStatement = {
  customer: CustomerItem & {
    contact_name?: string;
    is_monthly_customer?: number;
  };
  period_label: string;
  month?: string;
  date_from: string;
  date_to: string;
  generated_at?: string;
  opening_balance: string;
  sales_amount: string;
  receipt_amount: string;
  settlement_amount: string;
  adjust_amount: string;
  ledger_delta?: string;
  unpaid_amount: string;
  ending_balance: string;
  sales_quantity: string;
  sales_count: number;
  ledger_count: number;
  sales: CustomerStatementSalesItem[];
  ledger: CustomerBalanceLedgerItem[];
};

export type CustomerBalanceActionPayload = {
  action: "receipt" | "recharge" | "settlement" | "adjust";
  amount: string;
  pay_type?: string;
  month?: string;
  note?: string;
};

export type FlatFace = {id:string; name:string; width:number; height:number};
export type FlatDesign = {sku_colors?:Record<string,string>; automatic?:boolean; revision:number; faces:FlatFace[]};
export type SalesProduct = {
  flat_design?: FlatDesign | null;
  design_status?: "3D" | "仅2D" | "未配置";
  search_hit?: boolean;
  dimensions_mm?: number[] | null;
  model?: ProductModelAsset | null;
  model_config?: ProductModelConfig | null;
  id?: number;
  item_id?: number;
  product_id?: number;
  spu_id?: number;
  unit_id?: number;
  unit_name?: string;
  name?: string;
  title?: string;
  series?: string;
  size_label?: string;
  product_type?: string;
  default_supplier_id?: number | string | null;
  default_supplier_name?: string;
  default_supplier_status?: string;
  manufacturer_id?: number | string | null;
  manufacturer_name?: string;
  color?: string;
  spec?: string;
  coding?: string;
  sku_no?: string;
  color_count?: number;
  color_names?: string[];
  color_text?: string;
  available_colors?: string[];
  quantity?: string | number;
  buy_number?: string | number;
  price?: string | number;
  min_price?: string | number;
  max_price?: string | number;
  total_price?: string;
  warehouse_name?: string;
  warehouse_id?: number;
  image?: string;
  images?: string;
  main_images?: string;
  spu_main_image_url?: string;
  spec_image_url?: string;
  inventory?: string | number;
  is_stock_item?: number;
  is_listed?: number;
  system_goods_is_shelves?: number;
  listed_sku_count?: number;
  unlisted_sku_count?: number;
  status_text?: string;
  product_category_text?: string;
  piece_text?: string;
  case_pack_qty?: string | number;
  purchase_policy?: string;
  is_one_case_purchase?: number;
  product_group_data?: SalesProduct[];
  product_category_ids?: number[];
  simple_desc?: string;
  content?: string;
  content_html?: string;
  detail_image_urls?: string[] | string;
  main_images_list?: string[];
  primary_category_id?: string | number;
  media_assets?: ProductMediaAsset[];
  base?: Array<{
    id?: number;
    unit_id?: number;
    coding?: string;
    barcode?: string;
    price?: string | number;
    cost_price?: string | number;
    images?: string;
    is_stock_item?: number;
  }>;
};

export type ProductItem = SalesProduct;

export type ProductStatusOption = {
  value: string | number;
  name: string;
};

export type ProductOptions = {
  data?: ProductItem;
  product_category?: ProductCategory[];
  unit_list?: ProductUnit[];
  product_status_list?: ProductStatusOption[];
  manufacturer_list?: ProductManufacturer[];
  media_assets?: ProductMediaAsset[];
};

export type ProductSavePayload = {
  flat_design?: FlatDesign;
  dimensions_mm?: number[] | null;
  model_asset_id?: number | null;
  model_proof?: import("./components/business/products/workbench-layout").Settings;
  model_config?: ProductModelConfig | null;
  id?: string | number;
  title: string;
  product_type?: string;
  product_category_id: Array<string | number>;
  default_supplier_id?: string | number | null;
  status?: string | number;
  purchase_policy: "one_case" | "order_qty";
  simple_desc?: string;
  content?: string;
  main_images: string[];
  base: Record<string, {
    images?: string;
    spec?: string;
    coding?: string;
    is_stock_item?: number;
    unit: Record<string, {
      unit_id: string | number;
      unit_number: number;
      coding?: string;
      barcode?: string;
      weight: number;
      volume: number;
      price: string | number;
      cost_price: string | number;
      extends: string;
    }>;
  }>;
};

export type LidPose = "closed" | "open";
export type PhotoOrigin = {
  pose:"closed"; kind:"own"|"borrowed"|"series"; color_name:string;
  source_spu_id:number; source_size_label:string; source_image_url:string;
};
export type ModelSample = {
  origin?: PhotoOrigin;
  source?: "photo" | "flat";
  image?: string;
  center: [number, number];
  radius: number;
  target: string;
  seen: string;
  value: string;
  material: number;
  lighting: string;
  state?: "matched" | "review" | "limit" | "confirmed" | "manual";
};
export type ModelSamples = Record<string, Record<string, ModelSample>>;

export type ProductModelConfig = {
  samples?: ModelSamples;
  pouch_shared_side?: boolean;
  asset_id: number;
  sku_colors: Record<string, string>;
  material_colors?: Record<string, Record<string, string>>;
  lining?: { indices: number[]; color: string };
  default_sku_key: string | null;
  camera_direction: [number, number, number] | null;
  default_pose: "open" | "closed";
} & ({ version: 1; material_index: number | null } | { version: 2; material_indices: number[] });

export type ProductModelAsset = {
  schemaVersion?: number;
  packageType?: "box" | "pouch";
  auto_config?: ProductModelConfig;
  fin?: {width_mm:number};
  size_mm?: number[];
  auto_proof?: import("./components/business/products/workbench-layout").Settings;
  paperFinish?: {albedoMean?: number[]; base:string; fixedMaterials:number[]};
  auto_design_regions?: Array<{id:string;materialIndex:number}>;
  auto_material_indices?: number[];
  auto_lining_indices?: number[];
  modelFamily?: "pouch" | "gift_box";
  sealStyle?: string;
  designRegions?: import("./components/business/products/pouch-model").PouchRegion[];
  linkedMaterialIndices?: number[];
  id: number;
  url: string;
  file_name: string;
  byte_size: number;
  sha256: string;
  animation_count: number;
  materials: Array<{ index: number; name: string }>;
  created_at?: string;
};

export type ProductUploadResult = {
  url?: string;
  full_url?: string;
  images?: string;
  path?: string;
};

export type MiniappAssetImageItem = {
  id: number;
  scene: string;
  name: string;
  title?: string;
  asset_url?: string;
  active_asset_url?: string;
  link_type?: string;
  link_value?: string;
  badge_text?: string;
  subtitle?: string;
  sort_order?: number;
  enabled?: number;
};

export type MiniappDesignPreview = {
  enabled: boolean;
  items: { asset_url: string; title: string }[];
};

export type MiniappImageConfig = {
  design_preview?: MiniappDesignPreview;
  assets: MiniappAssetImageItem[];
  categories: ProductCategory[];
};

export type MiniappImageUpdatePayload = {
  target_type: "miniapp_asset" | "category";
  id: number;
  field: "asset_url" | "active_asset_url" | "icon" | "icon_active";
  url: string;
};

export type MiniappImageCreatePayload = {
  scene: "home_banner";
  name?: string;
  asset_url?: string;
  link_type?: string;
  link_value?: string;
};

export type SalesCard = {
  id: number;
  sales_id?: number;
  sales_no?: string;
  customer_id?: number;
  customer_name?: string;
  status?: string;
  status_text?: string;
  pay_status?: string;
  pay_status_text?: string;
  pay_type?: string;
  pay_type_text?: string;
  receivable_amount?: string;
  total_price?: string;
  total_quantity?: string | number;
  buy_number_count?: string | number;
  sales_at?: string;
  date_text?: string;
  created_by_name?: string;
  product_summary?: string;
  products?: SalesProduct[];
};

export type SalesDetail = SalesCard & {
  sales_id?: number;
  goods_amount?: string;
  created_at?: string;
  updated_at?: string;
  deleted_at?: string;
  delete_reason?: string;
  deleted_by_name?: string;
  note?: string;
  price_editable?: boolean;
  price_edit_block_reason?: string;
  price_change_logs?: SalesPriceChangeLog[];
  detail?: SalesProduct[];
  items?: SalesProduct[];
};

export type AgentImageBatchFile = {
  filename?: string;
  preview_url?: string;
  status: "success" | "failed";
  error?: string;
  result?: Record<string, unknown>;
};

export type AgentImageBatchUploadResult = AgentChatResponse & {
  batch: {
    id: string;
    total_files: number;
    success_files: number;
    failed_files: number;
    incomplete: boolean;
    replayed?: boolean;
    files: AgentImageBatchFile[];
  };
  result?: Record<string, unknown>;
};

export type SalesMergeItem = {
  item_id: number;
  line_no: number;
  title: string;
  color: string;
  quantity: string | number;
  unit_price: string | number;
  amount: string | number;
};

export type SalesMergeOrder = {
  id: number;
  sales_no: string;
  status: string;
  status_text: string;
  pay_status: string;
  pay_status_text: string;
  pay_type: string;
  pay_type_text: string;
  total_quantity: string | number;
  goods_amount: string | number;
  discount_amount: string | number;
  receivable_amount: string | number;
  sales_at: string;
  created_by_name?: string;
  note?: string;
  items: SalesMergeItem[];
};

export type SalesMergeCandidates = {
  base_sales_id: number;
  customer: {
    id: number;
    name: string;
    contact_name?: string;
    phone?: string;
    address?: string;
  };
  date_from: string;
  date_to: string;
  orders: SalesMergeOrder[];
};

export type SalesPrintTask = {
  terminal_name?: string;
  offline?: boolean;
  id?: number;
  task_id?: number;
  job_no?: string;
  sales_id?: number;
  sales_no?: string;
  customer_name?: string;
  status?: string;
  copies?: number;
  print_url?: string;
  created_at?: string;
  updated_at?: string;
  printed_at?: string;
};

export type SalesOrderLinePayload = {
  product_id: number;
  unit_id: number;
  warehouse_id: number;
  buy_number: number;
  price: number;
  price_source?: "customer_history" | "retail_price" | "manual_override" | string;
  price_reference_item_id?: number | null;
};

export type SalesPricePreview = {
  customer_id: number;
  product_id: number;
  quantity: number;
  unit_id?: number | null;
  price: number | string | null;
  source: string;
  policy: "auto" | "suggest" | "off" | string;
  effective_policy: "auto" | "suggest" | "off" | string;
  retail_price?: number | string | null;
  history?: {
    memory_id?: number;
    item_id?: number;
    price?: number | string;
    quantity?: number | string;
    sales_no?: string;
    sales_at?: string;
    unit_name?: string;
  } | null;
  warnings?: string[];
  remember_default?: boolean;
  memory_id?: number | null;
  price_scope?: "spu" | string;
  source_sales_status?: string | null;
  source_sales_deleted_at?: string | null;
  price_reference_item_id?: number | null;
  sku?: {
    id?: number;
    spu_id?: number;
    title?: string;
    color?: string;
    unit_id?: number;
  };
};

export type CustomerPriceHistoryItem = {
  memory_id: number;
  item_id?: number | null;
  product_id: number;
  spu_id?: number;
  title?: string;
  color?: string;
  sku_no?: string;
  category_name?: string;
  unit_price: number | string;
  quantity: number | string;
  unit_name?: string;
  price_source?: string;
  sales_id?: number;
  sales_no?: string;
  sales_at?: string;
  source_sales_status?: string;
  source_sales_deleted_at?: string;
  updated_at?: string;
  note?: string;
  updated_by_name?: string;
  updated_by_username?: string;
};

export type CustomerWechatBindingItem = {
  user_id: number;
  identity_id: number;
  display_name: string;
  username: string;
  phone?: string;
  role: string;
  role_text: string;
  approval_status: string;
  is_active: number;
  wechat_masked: string;
  bound_at: string;
  last_login_at?: string;
};

export type CustomerWechatBindingsResult = {
  list: CustomerWechatBindingItem[];
  total: number;
};

export type DesignShareFirstClaim = {
  status: "unclaimed" | "claimed" | "authorized" | string;
  claimedAt?: number | null;
  authorizedAt?: number | null;
  authorizedPartyId?: number | null;
  resetCount: number;
};

export type AdminDesignShareItem = {
  shareId: string;
  versionId: string;
  versionIds?: string[];
  createdAt: number;
  expiresAt: number;
  revokedAt?: number | null;
  confirmedAt?: number | null;
  status: "active" | "revoked" | "expired" | "disabled" | string;
  recoverable: boolean;
  firstClaim?: DesignShareFirstClaim;
  coverUrl?: string;
};

export type AdminDesignOrderItem = {
  orderId: string;
  orderNo: string;
  customer: string;
  designer: string;
  title: string;
  boxLabel?: string;
  productCode?: string;
  color?: string;
  updatedAt: string;
  versionId: string;
  versionNo: number;
  status: string;
  shares?: AdminDesignShareItem[];
  shareTotal?: number;
};

export type AdminDesignsResult = {
  items: AdminDesignOrderItem[];
  total: number;
  page: number;
  pageSize: number;
};

export type SalesOrderPayload = {
  customer_id: number;
  note?: string;
  customer_name?: string;
  warehouse_id: number;
  create_time: string;
  pay_status: "paid" | "monthly" | "unpaid";
  pay_type?: string;
  allow_negative_stock?: boolean | number;
  products: SalesOrderLinePayload[];
};

export type SalesPaymentUpdatePayload = {
  pay_status: "paid" | "monthly" | "unpaid" | "partial";
  pay_type?: string;
  note?: string;
};

export type SalesOrderResult = {
  id?: number;
  sales_id?: number;
  sales_no?: string;
  order_no?: string;
};

export type ProductCategory = {
  id?: number;
  pid?: number;
  parent_id?: number;
  code?: string;
  name: string;
  product_type?: string;
  inventory_policy?: string;
  icon?: string;
  icon_active?: string;
  sort_order?: number;
  is_enabled?: number;
  total?: number;
};

export type ProductCategorySavePayload = {
  id?: number;
  parent_id?: number;
  pid?: number;
  code?: string;
  name: string;
  product_type?: string;
  inventory_policy?: string;
  sort_order?: number;
  is_enabled?: number;
};

export type ProductUnit = {
  id?: number;
  name: string;
  code?: string;
};

export type ProductManufacturer = {
  id: number;
  manufacturer_id?: number;
  name: string;
  kind?: string;
  contact_name?: string;
  phone?: string;
  address?: string;
  note?: string;
  status?: string;
  is_enabled?: number;
  product_count?: number;
};

export type ManufacturerSavePayload = {
  id?: number;
  manufacturer_id?: number;
  name: string;
  contact_name?: string;
  phone?: string;
  address?: string;
  note?: string;
  status?: string;
};

export type Warehouse = {
  id: number;
  warehouse_id?: number;
  code?: string;
  name: string;
  warehouse_name?: string;
  type?: string;
  is_default_sales?: number;
  is_default_inbound?: number;
};

export type InventoryBalance = {
  id?: number;
  sku_id?: number;
  product_id?: number;
  spu_id?: number;
  sku_no?: string;
  title?: string;
  name?: string;
  color?: string;
  spec?: string;
  warehouse_id?: number;
  warehouse_name?: string;
  unit_id?: number;
  unit_name?: string;
  quantity?: string | number;
  inventory?: string | number;
  stock?: string | number;
  available_qty?: string | number;
  reserved_qty?: string | number;
  is_stock_item?: number;
  last_ledger_at?: string;
  last_biz_type?: string;
  simple_desc?: string;
};

export type InventorySummary = {
  total_sku?: number;
  in_stock?: number;
  zero_stock?: number;
  negative_stock?: number;
  warehouse_id?: number;
};

export type InventoryBalanceResult = ListResult<InventoryBalance> & {
  summary?: InventorySummary;
};

export type InventoryLedgerItem = {
  id: number;
  ledger_no?: string;
  sku_id?: number;
  spu_id?: number;
  sku_no_snapshot?: string;
  title?: string;
  color?: string;
  warehouse_id?: number;
  warehouse_name?: string;
  unit_id?: number;
  unit_name?: string;
  change_qty?: string | number;
  before_qty?: string | number;
  after_qty?: string | number;
  biz_type?: string;
  biz_id?: number;
  biz_no?: string;
  counterparty_warehouse_id?: number;
  counterparty_warehouse_name?: string;
  operator_name?: string;
  operator_username?: string;
  note?: string;
  occurred_at?: string;
};

export type SalesPriceUpdatePayload = {
  items: Array<{
    item_id: number;
    unit_price: number;
  }>;
  note?: string;
};

export type SalesPriceChangeLog = {
  id: number;
  item_id?: number;
  title?: string;
  color?: string;
  old_unit_price: string;
  new_unit_price: string;
  quantity: string | number;
  old_amount: string;
  new_amount: string;
  operator_name?: string;
  note?: string;
  created_at?: string;
};

export type InventoryLedgerContext = {
  spu_id?: number;
  title?: string;
  selected_sku_id?: number | null;
  skus?: Array<{
    id: number;
    sku_no?: string;
    color?: string;
  }>;
  warehouses?: Array<{
    id: number;
    name: string;
    quantity?: string | number;
  }>;
  total_quantity?: string | number;
};

export type InventoryLedgerResult = ListResult<InventoryLedgerItem> & {
  context?: InventoryLedgerContext;
};

export type StockDocumentItem = {
  id: number;
  doc_no?: string;
  doc_type?: string;
  direction?: string;
  warehouse_id?: number;
  warehouse_name?: string;
  status?: string;
  total_quantity?: string | number;
  note?: string;
  created_by_name?: string;
  created_by_username?: string;
  created_at?: string;
  confirmed_at?: string;
};

export type StocktakeItem = {
  id: number;
  stocktake_no?: string;
  warehouse_id?: number;
  warehouse_name?: string;
  status?: string;
  total_diff_qty?: string | number;
  note?: string;
  created_by_name?: string;
  created_by_username?: string;
  created_at?: string;
  confirmed_at?: string;
};

export type TransferItem = {
  id: number;
  transfer_no?: string;
  from_warehouse_id?: number;
  from_warehouse_name?: string;
  to_warehouse_id?: number;
  to_warehouse_name?: string;
  status?: string;
  total_quantity?: string | number;
  note?: string;
  created_by_name?: string;
  created_by_username?: string;
  created_at?: string;
  confirmed_at?: string;
};

export type InventoryActionPayload = {
  product_id: number;
  sku_id?: number;
  unit_id?: number;
  warehouse_id?: number;
  out_warehouse_id?: number;
  enter_warehouse_id?: number;
  quantity: string | number;
  note?: string;
};

export type InventoryActionResult = {
  id?: number;
  doc_no?: string;
  transfer_no?: string;
  stocktake_no?: string;
};

export type MediaSummary = {
  total: number;
  pending: number;
  main: number;
  detail: number;
  color: number;
};

export type ProductMediaAsset = {
  id?: number | null;
  sku_id?: number | null;
  spu_id?: number | null;
  media_type: string;
  media_type_text?: string;
  url: string;
  product_name?: string;
  binding_text?: string;
  category_name?: string;
  asset_group_key?: string;
  asset_group_text?: string;
  sku_no?: string;
  sku_color?: string;
  source_text?: string;
  created_at?: string;
};

export type SystemSetting = {
  key: string;
  value: Record<string, unknown>;
  categories?: ProductCategory[];
  units?: ProductUnit[];
  warehouses?: Warehouse[];
  media_summary?: MediaSummary;
};

export type NumberSequenceLog = {
  id: number;
  old_code: string;
  new_code: string;
  note?: string;
  operator_user_id?: number | null;
  created_at?: string;
};

export type NumberSequenceSettings = {
  sequence_key: string;
  prefix: string;
  start_number: number;
  next_number: number;
  pad_width: number;
  next_code: string;
  start_code: string;
  configured_code: string;
  skipped_numbers: number[];
  skipped_numbers_text: string;
  used_count: number;
  numeric_used_count: number;
  used_min_code: string;
  used_max_code: string;
  total_sku_count: number;
  note?: string;
  updated_at?: string;
  change_logs?: NumberSequenceLog[];
};

export type PrintSettings = {
  id?: number;
  name: string;
  paper_size: string;
  orientation: string;
  font_size: number;
  copies: number;
  show_logo?: number;
  show_operator?: number;
  show_customer_phone?: number;
  show_payment?: number;
  show_note?: number;
  header_text: string;
  footer_text?: string;
  custom_css?: string;
  latest_sales_id?: number;
  latest_sales_no?: string;
  latest_print_url?: string;
};

export type UserListItem = {
  id: number;
  username: string;
  account_display?: string;
  display_name?: string;
  phone?: string | null;
  role: string;
  role_text?: string;
  linked_party_id?: number | null;
  party_name?: string | null;
  approval_status?: string;
  is_active: number;
  is_admin?: number;
};

export type ListResult<T> = {
  list: T[];
  total: number;
  page?: number;
  page_size?: number;
  source?: string;
};
