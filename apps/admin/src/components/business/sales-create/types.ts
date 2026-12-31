import type { Design } from "./design-state";
import type { UnitTierProject, SpecProject, PouchProject } from "../products/pouch-pricing";
import type {
  CustomerItem,
  SalesOrderPayload,
  SalesProduct,
  Warehouse
} from "@/types";

export type SalesFormLine = {
  design?: Design;
  screenPrint?:boolean;
  teaPacking?:boolean;
  swatch?: string;
  making?: {project_code:SpecProject["code"]; spec_code:string; spec_name:string; qty:number; unit:string; note:string}
    | {project_code:UnitTierProject["code"]; unit_price?:number; qty:number; note:string; unit:string} | {project_code:PouchProject["code"]; bag_style:string; color_name:string; sides:number; color_count?:1|2|3; qty:number};
  making_total?: number;
  product_id: number;
  spu_id?: number;
  unit_id: number;
  unit_name?: string;
  title: string;
  spec: string;
  coding?: string;
  buy_number: number;
  price: number;
  warehouse_id: number;
  inventory?: string | number;
  is_stock_item?: number;
  purchase_policy?: string;
  is_one_case_purchase?: number;
  case_pack_qty?: string | number;
  piece_text?: string;
  price_source?: string;
  price_policy?: string;
  suggested_history_price?: number | string | null;
  price_warning?: string;
  price_reference_item_id?: number | null;
};

export type SalesLoadingKey = "" | "customer" | "create-customer" | "product" | "submit" | "print-last" | "detail-last" | string;

export type SalesPayStatus = SalesOrderPayload["pay_status"];

export type SalesResultLite = {
  id?: number;
  sales_id?: number;
  sales_no?: string;
  order_no?: string;
} | null;

export type PayTypeOption = {
  value: string;
  label: string;
};

export type CustomerPickerProps = {
  customerKeyword: string;
  customerResults: CustomerItem[];
  selectedCustomer: CustomerItem | null;
  selectedCustomerName: string;
  loading: SalesLoadingKey;
  searched: boolean;
  onKeywordChange: (value: string) => void;
  onSearch: () => void;
  onSelectCustomer: (customer: CustomerItem) => void;
  onOpenCreateCustomer: () => void;
};

export type PaymentFieldsProps = {
  createTime: string;
  payStatus: SalesPayStatus;
  payType: string;
  payTypeOptions: PayTypeOption[];
  warehouses: Warehouse[];
  defaultWarehouseId: number;
  onCreateTimeChange: (value: string) => void;
  onPayStatusChange: (value: SalesPayStatus) => void;
  onPayTypeChange: (value: string) => void;
  onDefaultWarehouseChange: (value: number) => void;
};

export type ProductSearchProps = {
  customerId?: number;
  onAddMaking: (line: SalesFormLine) => void;
  productKeyword: string;
  productResults: SalesProduct[];
  lineQty: number;
  loading: SalesLoadingKey;
  onKeywordChange: (value: string) => void;
  onQtyChange: (value: number) => void;
  onSearchProducts: () => void;
  addedProductIds?: number[];
  onAddLine: (product: SalesProduct, variant?: SalesProduct) => void;
};

export type LineTableProps = {
  lines: SalesFormLine[];
  warehouses: Warehouse[];
  onUpdateLine: (index: number, field: "buy_number" | "price" | "warehouse_id", value: string) => void;
  onRemoveLine: (index: number) => void;
};
