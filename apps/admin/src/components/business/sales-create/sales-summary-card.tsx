import { Textarea } from "@/components/ui/textarea";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,

  CardFooter,
  CardHeader,
  CardTitle
} from "@/components/ui/card";
import type { CustomerItem } from "@/types";
import type { PayTypeOption, SalesLoadingKey, SalesPayStatus } from "./types";
import { paymentLabel } from "./utils";

type SalesSummaryCardProps = {
  selectedCustomer: CustomerItem | null;
  selectedCustomerName: string;
  payStatus: SalesPayStatus;
  payType: string;
  payTypeOptions: PayTypeOption[];
  note: string;
  onNoteChange: (value:string)=>void;
  makingAmount: number;
  totalQty: string;
  totalAmount: number;
  lineCount: number;
  loading: SalesLoadingKey;
  canSubmit: boolean;
  disabledReason: string;
  onSubmit: () => void;
};

function SalesSummaryCard({
  selectedCustomer,
  selectedCustomerName,
  payStatus,
  payType,
  payTypeOptions,
  totalQty, note, onNoteChange, makingAmount,
  totalAmount,
  lineCount,
  loading,
  canSubmit,
  disabledReason,
  onSubmit
}: SalesSummaryCardProps) {
  const currency = (n:number) => "¥" + n.toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2});
  return (
    <Card className="sales-create-summary">
      <CardHeader>
        <CardTitle>结算</CardTitle>
        <Badge variant="secondary">{paymentLabel(payStatus, payType, payTypeOptions)}</Badge>
      </CardHeader>
      <CardContent>
        <div className="sale-totals">
          <div>客户<strong>{selectedCustomerName || "未选择"}</strong></div>
          <div>数量<strong>{totalQty} · {lineCount} 行</strong></div>
          <div>商品小计<strong>{currency(totalAmount-makingAmount)}</strong></div>
          <div>加工服务小计<strong>{currency(makingAmount)}</strong></div>
          {payType === "balance" && selectedCustomer?.balance_amount != null && <div>客户余额<strong>{currency(Number(selectedCustomer?.balance_amount || 0))}</strong></div>}
        </div>
        <div className="sale-due">本单应收<strong>{currency(totalAmount)}</strong></div>
        <label className="sale-note">备注 <span>随销售单打印</span>
          <Textarea value={note} maxLength={500} disabled={loading==="submit"} rows={2}
            onChange={e=>onNoteChange(e.target.value)} placeholder="填写本单备忘…" />
        </label>
        {disabledReason ? (
          <p className="sales-create-disabled-reason">{disabledReason}</p>
        ) : null}
      </CardContent>
      <CardFooter>
        <Button className="sales-create-submit-button" type="button" disabled={loading === "submit" || !canSubmit} onClick={onSubmit}>
          {loading === "submit" ? "提交中" : "确认提交开单"}
        </Button>
      </CardFooter>
    </Card>
  );
}

export { SalesSummaryCard };
