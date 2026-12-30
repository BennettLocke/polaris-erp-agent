import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { SalesDestination } from "../print-terminals";
import { Eye, Pencil, Printer, RotateCcw, Trash2, Unlink } from "lucide-react";

import { api } from "@/api";
import { PrintFeedbackToast, useSalesPrintFeedback } from "@/components/business/print-feedback";
import {
  SalesDeleteDialog,
  SalesOrderDetailDialog
} from "@/components/business/sales-list";
import { queryKeys } from "@/lib/admin-query";
import { hasPermission } from "@/lib/permissions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationNext,
  PaginationPrevious
} from "@/components/ui/pagination";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@/components/ui/table";
import type {
  AdminDesignOrderItem,
  AuthUser,
  CustomerBalanceActionPayload,
  CustomerBalanceLedgerItem,
  CustomerBalanceSummary,
  CustomerItem,
  CustomerPriceHistoryItem,
  CustomerSalesItem,
  CustomerSalesSummary,
  CustomerWechatBindingItem,
  SalesCard,
  SalesDetail,
  SalesPaymentUpdatePayload,
  SalesPriceUpdatePayload
} from "@/types";
import { CustomerBalanceActionDialog } from "./customer-balance-action-dialog";
import { CustomerFormDialog } from "./customer-form-dialog";
import { CustomerStatementDialog } from "./customer-statement-dialog";
import {
  customerName,
  customerPhone,
  displayDate,
  money,
  moneyNumber,
  monthOptions,
  shortDate
} from "./utils";

const ledgerPageSize = 12;
const salesPageSize = 12;
const priceHistoryPageSize = 12;
const designSharePageSize = 20;
type CustomerSalesPayStatus = "all" | "unsettled" | "paid" | "monthly" | "unpaid";

type Props = {
  customer: CustomerItem | null;
  currentUser?: AuthUser;
  initialTab?: string;
  onClose: () => void;
  onChanged: (customer?: CustomerItem) => void;
};

function CustomerDetailDialog({ customer, currentUser, initialTab = "overview", onClose, onChanged }: Props) {
  const queryClient = useQueryClient();
  const [current, setCurrent] = useState<CustomerItem | null>(customer);
  const [tab, setTab] = useState(initialTab);
  const [sales, setSales] = useState<CustomerSalesItem[]>([]);
  const [salesSummary, setSalesSummary] = useState<CustomerSalesSummary | null>(null);
  const [salesPage, setSalesPage] = useState(1);
  const [salesTotal, setSalesTotal] = useState(0);
  const [salesPayStatus, setSalesPayStatus] = useState<CustomerSalesPayStatus>("all");
  const [ledger, setLedger] = useState<CustomerBalanceLedgerItem[]>([]);
  const [ledgerSummary, setLedgerSummary] = useState<CustomerBalanceSummary | null>(null);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [priceHistory, setPriceHistory] = useState<CustomerPriceHistoryItem[]>([]);
  const [priceHistoryPage, setPriceHistoryPage] = useState(1);
  const [priceHistoryTotal, setPriceHistoryTotal] = useState(0);
  const [priceMemoryAction, setPriceMemoryAction] = useState<{ mode: "edit" | "delete"; item: CustomerPriceHistoryItem } | null>(null);
  const [priceMemoryValue, setPriceMemoryValue] = useState("");
  const [priceMemoryBusy, setPriceMemoryBusy] = useState(false);
  const [wechatBindings, setWechatBindings] = useState<CustomerWechatBindingItem[]>([]);
  const [wechatLoading, setWechatLoading] = useState(false);
  const [unbindTarget, setUnbindTarget] = useState<CustomerWechatBindingItem | null>(null);
  const [unbindBusy, setUnbindBusy] = useState(false);
  const [designOrders, setDesignOrders] = useState<AdminDesignOrderItem[]>([]);
  const [designLoading, setDesignLoading] = useState(false);
  const [resettingShareId, setResettingShareId] = useState("");
  const [period, setPeriod] = useState("");
  const [month, setMonth] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<CustomerBalanceActionPayload["action"] | null>(null);
  const [detail, setDetail] = useState<SalesDetail | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SalesCard | SalesDetail | null>(null);
  const [busySalesId, setBusySalesId] = useState<number | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [statementOpen, setStatementOpen] = useState(false);
  const printFeedback = useSalesPrintFeedback();
  const months = useMemo(() => monthOptions(), []);
  const selected = current || customer;
  const activeBusySalesId = busySalesId || printFeedback.busySalesId;
  const selectedName = customerName(selected);
  const balance = moneyNumber(ledgerSummary?.balance_amount || selected?.balance_amount);
  const canAdjustBalance = hasPermission(currentUser, "调余额");
  const canManagePriceMemory = hasPermission(currentUser, "设置");
  const canManageDesigns = hasPermission(currentUser, "设计发布");
  const salesPageCount = Math.max(1, Math.ceil(salesTotal / salesPageSize));
  const ledgerPageCount = Math.max(1, Math.ceil(ledgerTotal / ledgerPageSize));
  const priceHistoryPageCount = Math.max(1, Math.ceil(priceHistoryTotal / priceHistoryPageSize));

  async function loadDetail(
    nextPeriod = period,
    nextMonth = month,
    target = selected,
    nextSalesPage = 1,
    nextPayStatus: CustomerSalesPayStatus = salesPayStatus
  ) {
    if (!target) return;
    setLoading(true);
    setError("");
    try {
      const [salesData, ledgerData] = await Promise.all([
        api.customerSales(target.id, {
          page: nextSalesPage,
          pageSize: salesPageSize,
          period: nextPeriod,
          month: nextMonth,
          payStatus: nextPayStatus
        }),
        api.customerBalanceLedger(target.id, 1, ledgerPageSize)
      ]);
      setSales(salesData.list || []);
      setSalesSummary(salesData.summary || null);
      setSalesPage(salesData.page || nextSalesPage);
      setSalesTotal(salesData.total || 0);
      setLedger(ledgerData.list || []);
      setLedgerSummary(ledgerData.summary || null);
      setLedgerPage(1);
      setLedgerTotal(ledgerData.total || 0);
      if (ledgerData.summary) {
        setCurrent((prev) => (
          prev && prev.id === target.id
            ? { ...prev, balance_amount: ledgerData.summary.balance_amount }
            : prev
        ));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "客户详情加载失败");
    } finally {
      setLoading(false);
    }
  }

  async function loadSalesPage(
    nextPage: number,
    target = selected,
    nextPeriod = period,
    nextMonth = month,
    nextPayStatus: CustomerSalesPayStatus = salesPayStatus
  ) {
    if (!target) return;
    const safePage = Math.max(1, Math.min(salesPageCount, nextPage));
    setLoading(true);
    setError("");
    try {
      const salesData = await api.customerSales(target.id, {
        page: safePage,
        pageSize: salesPageSize,
        period: nextPeriod,
        month: nextMonth,
        payStatus: nextPayStatus
      });
      setSales(salesData.list || []);
      setSalesSummary(salesData.summary || null);
      setSalesPage(salesData.page || safePage);
      setSalesTotal(salesData.total || 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "销售记录加载失败");
    } finally {
      setLoading(false);
    }
  }

  async function loadLedgerPage(nextPage: number, target = selected) {
    if (!target) return;
    const safePage = Math.max(1, Math.min(ledgerPageCount, nextPage));
    setLoading(true);
    setError("");
    try {
      const ledgerData = await api.customerBalanceLedger(target.id, safePage, ledgerPageSize);
      setLedger(ledgerData.list || []);
      setLedgerSummary(ledgerData.summary || null);
      setLedgerPage(ledgerData.page || safePage);
      setLedgerTotal(ledgerData.total || 0);
      if (ledgerData.summary) {
        setCurrent((prev) => (
          prev && prev.id === target.id
            ? { ...prev, balance_amount: ledgerData.summary.balance_amount }
            : prev
        ));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "余额明细加载失败");
    } finally {
      setLoading(false);
    }
  }

  async function loadPriceHistory(nextPage = 1, target = selected) {
    if (!target) return;
    const safePage = Math.max(1, nextPage);
    setLoading(true);
    setError("");
    try {
      const data = await api.customerPriceMemories(target.id, safePage, priceHistoryPageSize);
      setPriceHistory(data.list || []);
      setPriceHistoryPage(data.page || safePage);
      setPriceHistoryTotal(data.total || 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "客户价格历史加载失败");
    } finally {
      setLoading(false);
    }
  }

  async function loadWechatBindings(target = selected) {
    if (!target) return;
    setWechatLoading(true);
    try {
      const data = await api.customerWechatBindings(target.id);
      setWechatBindings(data.list || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "微信绑定记录加载失败");
    } finally {
      setWechatLoading(false);
    }
  }

  async function loadCustomerDesigns(target = selected) {
    if (!target || !canManageDesigns) return;
    setDesignLoading(true);
    try {
      const data = await api.adminDesigns({ customerId: target.id, page: 1, pageSize: designSharePageSize });
      setDesignOrders(data.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "设计分享记录加载失败");
    } finally {
      setDesignLoading(false);
    }
  }

  async function confirmUnbindWechat() {
    if (!selected || !unbindTarget) return;
    setUnbindBusy(true);
    setError("");
    setNotice("");
    try {
      await api.unbindCustomerWechat(selected.id, unbindTarget.user_id);
      setNotice(`已解绑微信「${unbindTarget.display_name}」，不影响该客户其他已绑定微信`);
      setUnbindTarget(null);
      await loadWechatBindings(selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : "解绑微信失败");
    } finally {
      setUnbindBusy(false);
    }
  }

  async function resetShareFirstClaim(orderId: string, shareId: string) {
    if (!selected) return;
    setResettingShareId(shareId);
    setError("");
    setNotice("");
    try {
      await api.resetAdminDesignShareClaim(orderId, shareId);
      setNotice("已重置该分享的首位授权名额，下一位外部点开者可一键授权");
      await loadCustomerDesigns(selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : "重置首位名额失败");
    } finally {
      setResettingShareId("");
    }
  }

  function changeTab(nextTab: string) {
    setTab(nextTab);
    if (nextTab === "prices" && !priceHistory.length) void loadPriceHistory(1);
    if (nextTab === "wechat") void loadWechatBindings();
    if (nextTab === "designs" && canManageDesigns) void loadCustomerDesigns();
  }

  function openPriceMemoryAction(mode: "edit" | "delete", item: CustomerPriceHistoryItem) {
    setPriceMemoryAction({ mode, item });
    setPriceMemoryValue(String(item.unit_price ?? ""));
  }

  async function submitPriceMemoryAction() {
    if (!selected || !priceMemoryAction) return;
    const memoryId = Number(priceMemoryAction.item.memory_id || 0);
    if (!memoryId) return;
    setPriceMemoryBusy(true);
    setError("");
    try {
      if (priceMemoryAction.mode === "edit") {
        const price = Number(priceMemoryValue);
        if (!Number.isFinite(price) || price <= 0) {
          setError("请输入大于0的有效价格");
          return;
        }
        await api.updateCustomerPriceMemory(selected.id, memoryId, { unit_price: price });
        setNotice("客户整款价格记忆已修改");
      } else {
        await api.deleteCustomerPriceMemory(selected.id, memoryId);
        setNotice("客户整款价格记忆已清除");
      }
      setPriceMemoryAction(null);
      await loadPriceHistory(priceHistoryPage, selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : "客户价格记忆操作失败");
    } finally {
      setPriceMemoryBusy(false);
    }
  }

  useEffect(() => {
    setCurrent(customer);
    setPeriod("");
    setMonth("");
    setSales([]);
    setLedger([]);
    setSalesSummary(null);
    setLedgerSummary(null);
    setSalesPage(1);
    setSalesTotal(0);
    setSalesPayStatus("all");
    setLedgerPage(1);
    setLedgerTotal(0);
    setPriceHistory([]);
    setPriceHistoryPage(1);
    setPriceHistoryTotal(0);
    setWechatBindings([]);
    setUnbindTarget(null);
    setDesignOrders([]);
    setResettingShareId("");
    setNotice("");
    setTab(initialTab || "overview");
    if (customer) {
      void loadDetail("", "", customer, 1, "all");
      void loadWechatBindings(customer);
    }
  }, [customer?.id, initialTab]);

  function changePeriod(nextPeriod: string, nextMonth = "") {
    setPeriod(nextPeriod);
    setMonth(nextMonth);
    setSalesPage(1);
    void loadDetail(nextPeriod, nextMonth, selected, 1, salesPayStatus);
  }

  function changeSalesPayStatus(nextPayStatus: CustomerSalesPayStatus) {
    setSalesPayStatus(nextPayStatus);
    setSalesPage(1);
    void loadDetail(period, month, selected, 1, nextPayStatus);
  }

  async function toggleMonthly() {
    if (!selected) return;
    const next = !Number(selected.is_monthly_customer || 0);
    setError("");
    setNotice("");
    try {
      await api.updateCustomerMonthly(selected.id, next);
      const updated = { ...selected, is_monthly_customer: next ? 1 : 0 };
      setCurrent(updated);
      onChanged(updated);
      setNotice(next ? "已设为月结客户" : "已取消月结");
    } catch (err) {
      setError(err instanceof Error ? err.message : "月结设置失败");
    }
  }

  async function openSalesDetail(id: number) {
    if (!id) return;
    setError("");
    try {
      setDetail(await api.salesDetail(id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "销售单详情加载失败");
    }
  }

  async function printSales(id: number,terminal?:number) {
    if (!id) return;
    setError("");
    setNotice("");
    try {
      await printFeedback.printSales(id,terminal);
    } catch (err) {
      setError(err instanceof Error ? err.message : "打印任务创建失败");
    }
  }

  function previewSales(id: number) {
    if (!id) return;
    window.open(`/api/sales/${encodeURIComponent(id)}/print-html?auto=0`, "_blank", "noopener");
  }

  async function updateSalesPayment(id: number, payload: SalesPaymentUpdatePayload) {
    if (!id) return;
    setBusySalesId(id);
    setError("");
    setNotice("");
    try {
      const result = await api.updateSalesPayment(id, payload);
      const paymentText = [result.pay_status_text, result.pay_type_text].filter(Boolean).join(" / ") || "已更新";
      setNotice(`销售单收款方式已更新：${paymentText}`);
      setDetail(await api.salesDetail(id));
      await loadDetail(period, month, selected, salesPage, salesPayStatus);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "收款方式更新失败");
      throw err;
    } finally {
      setBusySalesId(null);
    }
  }

  async function updateSalesPrices(id: number, payload: SalesPriceUpdatePayload) {
    if (!id) return;
    setBusySalesId(id);
    setError("");
    setNotice("");
    try {
      const result = await api.updateSalesPrices(id, payload);
      void queryClient.invalidateQueries({ queryKey: queryKeys.sales.root });
      void queryClient.invalidateQueries({ queryKey: queryKeys.customers.root });
      setNotice(
        result.changed_count > 0
          ? `销售单价格已更新，应收金额 ¥${result.receivable_amount}`
          : payload.note !== undefined ? "销售单备注已保存" : "销售单价格没有变化"
      );
      const updated = await api.salesDetail(id);
      queryClient.setQueryData(queryKeys.sales.detail(id), updated);
      setDetail(updated);
      await loadDetail(period, month, selected, salesPage, salesPayStatus);
      await loadPriceHistory(priceHistoryPage);
      onChanged();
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
    setBusySalesId(id);
    setError("");
    setNotice("");
    try {
      await api.deleteSales(id);
      setNotice("销售单已删除，库存和余额已按服务层规则回滚");
      setDeleteTarget(null);
      if (detail && Number(detail.id || detail.sales_id || 0) === id) setDetail(null);
      await loadDetail(period, month, selected, salesPage, salesPayStatus);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "销售单删除失败");
    } finally {
      setBusySalesId(null);
    }
  }

  function afterBalanceSaved() {
    void loadDetail(period, month, selected, salesPage, salesPayStatus);
    onChanged();
  }

  return (
    <Dialog
      open={Boolean(customer)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="customer-detail-dialog">
        <DialogHeader>
          <div className="customer-detail-title-row">
            <div>
              <DialogTitle>{selectedName || "客户详情"}</DialogTitle>
              <DialogDescription>{customerPhone(selected) || "未绑定电话"}</DialogDescription>
            </div>
            <div className="customer-detail-badges">
              <Badge variant={Number(selected?.is_monthly_customer || 0) ? "secondary" : "outline"}>
                {Number(selected?.is_monthly_customer || 0) ? "月结客户" : "普通客户"}
              </Badge>
              <Badge variant={balance < 0 ? "destructive" : "outline"}>{money(balance)}</Badge>
            </div>
          </div>
        </DialogHeader>

        {error ? <div className="form-error">{error}</div> : null}
        {notice ? <div className="form-success">{notice}</div> : null}

        <Tabs value={tab} onValueChange={changeTab} className="customer-detail-tabs">
          <TabsList>
            <TabsTrigger value="overview">概览</TabsTrigger>
            <TabsTrigger value="sales">销售单</TabsTrigger>
            <TabsTrigger value="statement">对账单</TabsTrigger>
            <TabsTrigger value="ledger">余额明细</TabsTrigger>
            <TabsTrigger value="prices">价格历史</TabsTrigger>
            <TabsTrigger value="wechat" className="whitespace-nowrap shrink-0">微信绑定 ({wechatBindings.length})</TabsTrigger>
            {canManageDesigns ? (
              <TabsTrigger value="designs" className="whitespace-nowrap shrink-0">设计分享</TabsTrigger>
            ) : null}
            <TabsTrigger value="profile">资料</TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <div className="customer-detail-metrics">
              <div><span>最近下单</span><strong>{displayDate(selected?.latest_order_at)}</strong></div>
              <div><span>最近金额</span><strong>{money(selected?.latest_order_amount)}</strong></div>
              <div><span>近1年消费</span><strong>{money(selected?.year_amount)}</strong></div>
              <div><span>当前余额</span><strong className={balance < 0 ? "customer-money-negative" : ""}>{money(balance)}</strong></div>
              <div><span>钱包余额</span><strong>{money(ledgerSummary?.wallet_amount)}</strong></div>
              <div><span>未结欠款</span><strong>{money(ledgerSummary?.debt_amount)}</strong></div>
            </div>
            <div className="customer-detail-actions">
              <Button type="button" variant="outline" onClick={() => setAction("receipt")}>收款</Button>
              <Button type="button" variant="outline" onClick={() => setAction("recharge")}>充值</Button>
              <Button type="button" onClick={() => setAction("settlement")}>结款</Button>
              <Button type="button" variant="outline" disabled={!canAdjustBalance} onClick={() => setAction("adjust")}>调余额</Button>
              <Button type="button" variant="outline" onClick={toggleMonthly}>
                {Number(selected?.is_monthly_customer || 0) ? "取消月结" : "设为月结"}
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="sales">
            <div className="customer-tab-header">
              <div>
                <strong>{salesSummary?.label || "全部销售单"}</strong>
                <span>共 {salesTotal || salesSummary?.total || 0} 单 · 第 {Math.min(salesPage, salesPageCount)}/{salesPageCount} 页 · 合计 {money(salesSummary?.total_amount)} · 未结 {money(salesSummary?.unpaid_amount)}</span>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setStatementOpen(true)}>
                导出账单
              </Button>
            </div>
            <div className="customer-filter-row">
              <Button size="sm" type="button" variant={!period && !month ? "default" : "outline"} onClick={() => changePeriod("", "")}>全部</Button>
              <Button size="sm" type="button" variant={period === "1m" ? "default" : "outline"} onClick={() => changePeriod("1m", "")}>近1个月</Button>
              <Button size="sm" type="button" variant={period === "3m" ? "default" : "outline"} onClick={() => changePeriod("3m", "")}>近3个月</Button>
            </div>
            <div className="customer-filter-row customer-filter-row--compact">
              <Button size="sm" type="button" variant={salesPayStatus === "all" ? "default" : "outline"} onClick={() => changeSalesPayStatus("all")}>全部状态</Button>
              <Button size="sm" type="button" variant={salesPayStatus === "unsettled" ? "default" : "outline"} onClick={() => changeSalesPayStatus("unsettled")}>未结</Button>
              <Button size="sm" type="button" variant={salesPayStatus === "paid" ? "default" : "outline"} onClick={() => changeSalesPayStatus("paid")}>已付款</Button>
              <Button size="sm" type="button" variant={salesPayStatus === "monthly" ? "default" : "outline"} onClick={() => changeSalesPayStatus("monthly")}>月结</Button>
              <Button size="sm" type="button" variant={salesPayStatus === "unpaid" ? "default" : "outline"} onClick={() => changeSalesPayStatus("unpaid")}>未付款</Button>
            </div>
            <div className="customer-month-grid customer-month-grid--compact">
              {months.map((item) => (
                <Button
                  key={item.value}
                  type="button"
                  variant={month === item.value ? "default" : "outline"}
                  size="sm"
                  onClick={() => changePeriod("", item.value)}
                >
                  {item.label}
                </Button>
              ))}
            </div>
            <div className="customer-table-wrap">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>单号</TableHead>
                    <TableHead>时间</TableHead>
                    <TableHead>商品摘要</TableHead>
                    <TableHead>数量</TableHead>
                    <TableHead>金额</TableHead>
                    <TableHead>付款</TableHead>
                    <TableHead>开单人</TableHead>
                    <TableHead>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sales.map((order) => (
                    <TableRow key={order.id} className="customer-sales-row" onClick={() => openSalesDetail(order.id)}>
                      <TableCell>{order.sales_no || order.id}</TableCell>
                      <TableCell>{shortDate(order.sales_at)}</TableCell>
                      <TableCell>{order.items_preview || "销售单明细"}</TableCell>
                      <TableCell>{order.total_quantity || 0}</TableCell>
                      <TableCell><strong>{money(order.receivable_amount)}</strong></TableCell>
                      <TableCell>{[order.pay_status_text, order.pay_type_text].filter(Boolean).join(" / ") || "-"}</TableCell>
                      <TableCell>{order.created_by_name || "未记录"}</TableCell>
                      <TableCell>
                        <div className="customer-row-actions" onClick={(event) => event.stopPropagation()}>
                          <Button size="icon-sm" variant="ghost" aria-label="详情" onClick={() => openSalesDetail(order.id)}><Eye /></Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label="打印"
                            disabled={activeBusySalesId === Number(order.id || 0)}
                            onClick={() => printSales(order.id)}
                          >
                            <Printer />
                          </Button>
                          <SalesDestination disabled={activeBusySalesId === Number(order.id || 0)} send={terminal=>printSales(order.id,terminal)}/>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {!loading && !sales.length ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>当前筛选没有销售单</EmptyTitle>
                  <EmptyDescription>换一个月份或查看全部销售单。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : null}
            <Pagination className="sales-pagination-row">
              <PaginationContent>
                <PaginationItem>
                  <PaginationPrevious disabled={salesPage <= 1 || loading} onClick={() => void loadSalesPage(salesPage - 1)}>上一页</PaginationPrevious>
                </PaginationItem>
                <PaginationItem>
                  <Badge className="sales-page-count" variant="outline">{Math.min(salesPage, salesPageCount)} / {salesPageCount}</Badge>
                </PaginationItem>
                <PaginationItem>
                  <PaginationNext disabled={salesPage >= salesPageCount || loading} onClick={() => void loadSalesPage(salesPage + 1)}>下一页</PaginationNext>
                </PaginationItem>
              </PaginationContent>
            </Pagination>
          </TabsContent>

          <TabsContent value="statement">
            <div className="customer-statement-tab">
              <div className="customer-detail-metrics">
                <div><span>当前筛选</span><strong>{salesSummary?.label || "全部销售单"}</strong></div>
                <div><span>销售单</span><strong>{salesSummary?.total || 0} 单</strong></div>
                <div><span>合计金额</span><strong>{money(salesSummary?.total_amount)}</strong></div>
                <div><span>未结金额</span><strong className="customer-money-negative">{money(salesSummary?.unpaid_amount)}</strong></div>
              </div>
              <div className="customer-detail-actions">
                <Button type="button" onClick={() => setStatementOpen(true)}>打开对账单</Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    if (!selected?.id) return;
                    const query = month ? { month } : undefined;
                    window.open(api.customerStatementPdfUrl(selected.id, query), "_blank", "noopener");
                  }}
                >
                  下载PDF
                </Button>
              </div>
            </div>
          </TabsContent>

          <TabsContent value="ledger">
            <div className="customer-tab-header">
              <div>
                <strong>余额明细</strong>
                <span>钱包 {money(ledgerSummary?.wallet_amount)} · 欠款 {money(ledgerSummary?.debt_amount)} · 余额 {money(ledgerSummary?.balance_amount)} · 共 {ledgerTotal} 条</span>
              </div>
            </div>
            <div className="customer-table-wrap">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>类型</TableHead>
                    <TableHead>月份/方式</TableHead>
                    <TableHead>金额</TableHead>
                    <TableHead>余额影响</TableHead>
                    <TableHead>操作人</TableHead>
                    <TableHead>时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ledger.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell>{item.entry_type_text || item.entry_type}</TableCell>
                      <TableCell>{[item.related_month, item.pay_type_text].filter(Boolean).join(" / ") || "-"}</TableCell>
                      <TableCell>{money(item.amount || item.applied_amount)}</TableCell>
                      <TableCell><strong className={moneyNumber(item.balance_delta) < 0 ? "customer-money-negative" : ""}>{money(item.balance_delta)}</strong></TableCell>
                      <TableCell>{item.created_by_name || "未记录"}</TableCell>
                      <TableCell>{displayDate(item.created_at)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <Pagination className="ledger-pagination-row">
              <PaginationContent>
                <PaginationItem>
                  <PaginationPrevious disabled={ledgerPage <= 1 || loading} onClick={() => void loadLedgerPage(ledgerPage - 1)}>上一页</PaginationPrevious>
                </PaginationItem>
                <PaginationItem>
                  <Badge className="ledger-page-count" variant="outline">{Math.min(ledgerPage, ledgerPageCount)} / {ledgerPageCount}</Badge>
                </PaginationItem>
                <PaginationItem>
                  <PaginationNext disabled={ledgerPage >= ledgerPageCount || loading} onClick={() => void loadLedgerPage(ledgerPage + 1)}>下一页</PaginationNext>
                </PaginationItem>
              </PaginationContent>
            </Pagination>
            {!loading && !ledger.length ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>还没有余额流水</EmptyTitle>
                  <EmptyDescription>收款、充值、结款或调余额后会出现在这里。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : null}
          </TabsContent>

          <TabsContent value="prices">
            <div className="customer-tab-header">
              <div>
                <strong>客户整款价格记忆</strong>
                <span>共 {priceHistoryTotal} 款，同款不同颜色共用价格</span>
              </div>
              <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void loadPriceHistory(priceHistoryPage)}>刷新</Button>
            </div>
            {priceHistory.length ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>商品</TableHead>
                    <TableHead>颜色/SKU</TableHead>
                    <TableHead>成交价</TableHead>
                    <TableHead>数量</TableHead>
                    <TableHead>来源单号</TableHead>
                    <TableHead>更新时间</TableHead>
                    <TableHead>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {priceHistory.map((item) => (
                    <TableRow key={item.memory_id}>
                      <TableCell><strong>{item.title || "商品"}</strong><br /><span>{item.category_name || "未分类"}</span></TableCell>
                      <TableCell>{item.color || "默认颜色"}<br /><span>{item.sku_no || "未编号"} · 整款共享</span></TableCell>
                      <TableCell><strong>{money(item.unit_price)}</strong> / {item.unit_name || "单位"}</TableCell>
                      <TableCell>{item.quantity} {item.unit_name || ""}</TableCell>
                      <TableCell>
                        {item.sales_no || item.sales_id || "人工调整"}
                        {item.source_sales_status === "deleted" || item.source_sales_deleted_at ? <><br /><Badge variant="outline">来源订单已删除</Badge></> : null}
                      </TableCell>
                      <TableCell>{displayDate(item.updated_at || item.sales_at)}</TableCell>
                      <TableCell>
                        {canManagePriceMemory ? (
                          <div className="customer-row-actions">
                            <Button size="icon-sm" variant="ghost" aria-label="修改价格记忆" onClick={() => openPriceMemoryAction("edit", item)}><Pencil /></Button>
                            <Button size="icon-sm" variant="ghost" aria-label="清除价格记忆" onClick={() => openPriceMemoryAction("delete", item)}><Trash2 /></Button>
                          </div>
                        ) : "-"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : !loading ? (
              <Empty><EmptyHeader><EmptyTitle>还没有客户价格记忆</EmptyTitle><EmptyDescription>自动使用或只提示的分类，成交后会按整款商品记录。</EmptyDescription></EmptyHeader></Empty>
            ) : null}
            <Pagination>
              <PaginationContent>
                <PaginationItem><PaginationPrevious disabled={priceHistoryPage <= 1 || loading} onClick={() => void loadPriceHistory(priceHistoryPage - 1)}>上一页</PaginationPrevious></PaginationItem>
                <PaginationItem><Badge variant="outline">{Math.min(priceHistoryPage, priceHistoryPageCount)} / {priceHistoryPageCount}</Badge></PaginationItem>
                <PaginationItem><PaginationNext disabled={priceHistoryPage >= priceHistoryPageCount || loading} onClick={() => void loadPriceHistory(priceHistoryPage + 1)}>下一页</PaginationNext></PaginationItem>
              </PaginationContent>
            </Pagination>
          </TabsContent>

          <TabsContent value="wechat">
            <div className="customer-tab-header">
              <div>
                <strong>已绑定微信（{wechatBindings.length} 个）</strong>
                <span>支持同一客户绑定多个微信，单条解绑仅吊销该微信会话，不影响其他已绑定微信</span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="whitespace-nowrap shrink-0"
                disabled={wechatLoading}
                onClick={() => void loadWechatBindings()}
              >
                刷新
              </Button>
            </div>
            {wechatBindings.length ? (
              <div className="customer-table-wrap">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>微信昵称</TableHead>
                      <TableHead>微信标识</TableHead>
                      <TableHead>角色 / 状态</TableHead>
                      <TableHead>绑定时间</TableHead>
                      <TableHead>最近登录</TableHead>
                      <TableHead>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {wechatBindings.map((item) => (
                      <TableRow key={item.user_id}>
                        <TableCell>
                          <strong>{item.display_name || "微信用户"}</strong>
                        </TableCell>
                        <TableCell>{item.wechat_masked}</TableCell>
                        <TableCell>
                          <Badge variant={item.is_active ? "secondary" : "outline"}>
                            {item.role_text || "普通客户"} · {item.is_active ? "已启用" : "已停用"}
                          </Badge>
                        </TableCell>
                        <TableCell>{displayDate(item.bound_at)}</TableCell>
                        <TableCell>{displayDate(item.last_login_at)}</TableCell>
                        <TableCell>
                          {canManagePriceMemory ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="whitespace-nowrap shrink-0"
                              onClick={() => setUnbindTarget(item)}
                            >
                              <Unlink />
                              解绑
                            </Button>
                          ) : "-"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : !wechatLoading ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>暂未绑定微信账号</EmptyTitle>
                  <EmptyDescription>客户通过设计稿分享卡片一键授权后，绑定记录会展示在这里。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : null}
          </TabsContent>

          {canManageDesigns ? (
            <TabsContent value="designs">
              <div className="customer-tab-header">
                <div>
                  <strong>设计分享与首位占位</strong>
                  <span>查看该客户设计分享的首位外部占位状态，如群内误占可一键重置首位名额</span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="whitespace-nowrap shrink-0"
                  disabled={designLoading}
                  onClick={() => void loadCustomerDesigns()}
                >
                  刷新
                </Button>
              </div>
              {designOrders.some((order) => (order.shares || []).length > 0) ? (
                <div className="customer-table-wrap">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>设计稿 / 单号</TableHead>
                        <TableHead>分享状态</TableHead>
                        <TableHead>首位占位状态</TableHead>
                        <TableHead>到期时间</TableHead>
                        <TableHead>操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {designOrders.flatMap((order) =>
                        (order.shares || []).map((share) => {
                          const claimStatus = share.firstClaim?.status || "unclaimed";
                          const claimLabel =
                            claimStatus === "authorized"
                              ? "已授权"
                              : claimStatus === "claimed"
                                ? "已占位待授权"
                                : "未占位";
                          const shareStatusLabel =
                            share.status === "active"
                              ? "分享中"
                              : share.status === "revoked"
                                ? "已撤销"
                                : share.status === "expired"
                                  ? "已过期"
                                  : "已停用";
                          const canReset =
                            share.status === "active" &&
                            (claimStatus === "claimed" || claimStatus === "authorized");
                          const expiresText = share.expiresAt
                            ? displayDate(new Date(share.expiresAt * 1000).toISOString())
                            : "-";
                          return (
                            <TableRow key={share.shareId}>
                              <TableCell>
                                <strong>{order.title}</strong>
                                <br />
                                <span>{order.orderNo} · V{order.versionNo}</span>
                              </TableCell>
                              <TableCell>
                                <Badge variant={share.status === "active" ? "secondary" : "outline"}>
                                  {shareStatusLabel}
                                  {share.confirmedAt ? " · 已定稿" : ""}
                                </Badge>
                              </TableCell>
                              <TableCell>
                                <Badge variant={claimStatus === "authorized" ? "default" : "outline"}>
                                  {claimLabel}
                                  {share.firstClaim?.resetCount ? ` (已重置${share.firstClaim.resetCount}次)` : ""}
                                </Badge>
                              </TableCell>
                              <TableCell>{expiresText}</TableCell>
                              <TableCell>
                                {canReset ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="whitespace-nowrap shrink-0"
                                    disabled={resettingShareId === share.shareId}
                                    onClick={() => void resetShareFirstClaim(order.orderId, share.shareId)}
                                  >
                                    <RotateCcw />
                                    {resettingShareId === share.shareId ? "重置中" : "重置首位名额"}
                                  </Button>
                                ) : "-"}
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
              ) : !designLoading ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>暂无设计分享记录</EmptyTitle>
                    <EmptyDescription>设计师或管理员在小程序生成设计分享后，首位占位状态会同步显示在这里。</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : null}
            </TabsContent>
          ) : null}

          <TabsContent value="profile">
            <div className="customer-tab-header">
              <div>
                <strong>客户资料</strong>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setEditOpen(true)}>
                编辑资料
              </Button>
            </div>
            <div className="customer-profile-grid">
              <div><span>客户名称</span><strong>{selectedName || "-"}</strong></div>
              <div><span>联系人</span><strong>{selected?.contacts_name || "-"}</strong></div>
              <div><span>手机号</span><strong>{customerPhone(selected) || "未绑定"}</strong></div>
              <div><span>客户类型</span><strong>{Number(selected?.is_monthly_customer || 0) ? "月结客户" : "普通客户"}</strong></div>
              <div><span>销售单数</span><strong>{selected?.sales_count || 0} 单</strong></div>
              <div><span>地址</span><strong>{selected?.address || "-"}</strong></div>
            </div>
          </TabsContent>
        </Tabs>

        <CustomerBalanceActionDialog
          action={action}
          customer={selected}
          onClose={() => setAction(null)}
          onSaved={afterBalanceSaved}
        />
        <CustomerFormDialog
          mode="edit"
          open={editOpen}
          customer={selected}
          onOpenChange={setEditOpen}
          onSaved={(updated) => {
            if (updated) {
              setCurrent(updated);
              onChanged(updated);
              void loadDetail(period, month, updated, salesPage, salesPayStatus);
            }
          }}
        />
        <CustomerStatementDialog
          customer={selected || null}
          open={statementOpen}
          initialMonth={month || undefined}
          onOpenChange={setStatementOpen}
        />
        <SalesOrderDetailDialog
          order={detail}
          busySalesId={activeBusySalesId}
          onClose={() => setDetail(null)}
          onPrint={(id,terminal) => void printSales(id,terminal)}
          onPreview={previewSales}
          onUpdatePayment={updateSalesPayment}
          onUpdatePrices={updateSalesPrices}
          onDelete={(order) => setDeleteTarget(order)}
        />
        <SalesDeleteDialog
          order={deleteTarget}
          busy={Boolean(deleteTarget && activeBusySalesId === Number(deleteTarget.id || deleteTarget.sales_id || 0))}
          onClose={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDeleteSales()}
        />
        <Dialog open={Boolean(priceMemoryAction)} onOpenChange={(open) => { if (!open && !priceMemoryBusy) setPriceMemoryAction(null); }}>
          <DialogContent className="customer-price-memory-dialog">
            <DialogHeader>
              <DialogTitle>{priceMemoryAction?.mode === "edit" ? "修改客户价格记忆" : "清除客户价格记忆"}</DialogTitle>
              <DialogDescription>
                {priceMemoryAction?.item.title || "商品"}，同款所有颜色将共用这条价格记忆。
              </DialogDescription>
            </DialogHeader>
            {priceMemoryAction?.mode === "edit" ? (
              <div className="customer-price-memory-form">
                <label htmlFor="customer-price-memory-value">销售单价</label>
                <Input
                  id="customer-price-memory-value"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={priceMemoryValue}
                  disabled={priceMemoryBusy}
                  onChange={(event) => setPriceMemoryValue(event.target.value)}
                />
              </div>
            ) : (
              <div className="customer-price-memory-warning">清除后，下次开单将使用商品零售价；新成交后会重新形成记忆。</div>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={priceMemoryBusy} onClick={() => setPriceMemoryAction(null)}>取消</Button>
              <Button variant={priceMemoryAction?.mode === "delete" ? "destructive" : "default"} disabled={priceMemoryBusy} onClick={() => void submitPriceMemoryAction()}>
                {priceMemoryBusy ? "处理中" : priceMemoryAction?.mode === "edit" ? "保存价格" : "确认清除"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog open={Boolean(unbindTarget)} onOpenChange={(open) => { if (!open && !unbindBusy) setUnbindTarget(null); }}>
          <DialogContent className="customer-price-memory-dialog">
            <DialogHeader>
              <DialogTitle>解绑微信账号</DialogTitle>
              <DialogDescription>
                确认解绑「{unbindTarget?.display_name || "微信用户"}」（{unbindTarget?.wechat_masked || ""}）吗？
              </DialogDescription>
            </DialogHeader>
            <div className="customer-price-memory-warning">
              解绑后仅吊销该微信账号的客户会话与绑定关系，不影响当前客户下其他已绑定的微信账号。
            </div>
            <DialogFooter>
              <Button variant="outline" className="whitespace-nowrap shrink-0" disabled={unbindBusy} onClick={() => setUnbindTarget(null)}>取消</Button>
              <Button variant="destructive" className="whitespace-nowrap shrink-0" disabled={unbindBusy} onClick={() => void confirmUnbindWechat()}>
                {unbindBusy ? "解绑中" : "确认解绑"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {activeBusySalesId && !detail ? <Badge className="customer-floating-badge">处理中</Badge> : null}
        <PrintFeedbackToast feedback={printFeedback.feedback} onClose={printFeedback.closeFeedback} />
      </DialogContent>
    </Dialog>
  );
}

export { CustomerDetailDialog };
