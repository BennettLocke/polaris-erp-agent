import { useRef, useState } from "react";
import { toBlob } from "html-to-image";
import { Copy, FileSpreadsheet, ImageDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { money, number, qty, root, saveFile, type Report } from "./accounts";

export function SupplierStatement({
  report,
  supplier,
  close,
}: {
  report: Report;
  supplier: number;
  close: () => void;
}) {
  const [detail, setDetail] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, lock] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  const records = detail ? report.details : report.summary;
  const filename = report.name + "-" + report.month + "-进货对账单";
  const warning = [
    report.pending ? "本厂待核对 " + report.pending + " 行" : "",
    report.unknown ? "当月另有 " + report.unknown + " 行未分配供货商" : "",
  ]
    .filter(Boolean)
    .join("，");
  async function send(kind: "image" | "copy" | "xlsx") {
    if (!sheet.current || busy) return;
    lock(true);
    setMessage("");
    try {
      if (kind === "xlsx") {
        const res = await fetch(root + "excel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ month: report.month, supplier, token: report.token }),
        });
        if (!res.ok || !res.headers.get("content-type")?.includes("spreadsheetml"))
          throw Error("请刷新后重新导出");
        saveFile(await res.blob(), filename + ".xlsx");
      } else if (kind === "copy") {
        const list = records.map(
          (r, i) =>
            i +
            1 +
            ". " +
            (detail ? report.details[i].confirmed_at.slice(5, 10) + " " + report.details[i].doc_no + " " : "") +
            r.title +
            " " +
            (r.color || "") +
            "  " +
            number(r.quantity) +
            r.unit +
            " × " +
            money(r.unit_cost) +
            " = " +
            money(r.amount),
        );
        await navigator.clipboard.writeText(
          [
            "肆计包装 · 进货对账单",
            report.name + "　" + report.month,
            warning,
            ...list,
            "已核价合计：" + qty(report.quantities) + "　" + money(report.total),
          ]
            .filter(Boolean)
            .join("\n"),
        );
        setMessage("已复制");
      } else {
        const el = sheet.current;
        const scale = Math.min(2, 15000 / el.scrollHeight);
        if (scale < 0.8) throw Error("明细过长，请切换商品汇总或导出 Excel");
        const blob = await toBlob(el, { pixelRatio: scale, backgroundColor: "#ffffff", skipFonts: true });
        if (!blob) throw Error("生成图片失败");
        saveFile(blob, filename + ".png");
      }
    } catch (e) {
      setMessage(kind === "copy" ? "复制失败，请手动选择文本" : e instanceof Error ? e.message : "导出失败");
    } finally {
      lock(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !busy) close();
      }}
    >
      <DialogContent className="sa-dialog sa-report">
        <DialogTitle>进货对账单</DialogTitle>
        <DialogDescription>
          {report.name} · {report.month}
        </DialogDescription>
        <div className="sa-tools">
          {["商品汇总", "进货流水"].map((label, i) => (
            <Button
              key={label}
              disabled={busy}
              variant={detail === !!i ? "default" : "outline"}
              onClick={() => setDetail(!!i)}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="sa-scroll">
          <div className="sa-paper" ref={sheet}>
            <h2>肆计包装 · 进货对账单</h2>
            <strong>
              {report.name}　{report.month}
            </strong>
            {warning && <p className="sa-warn">{warning}，未计入合计</p>}
            <table>
              <thead>
                <tr>
                  {detail && (
                    <>
                      <th>日期 / 单号</th>
                      <th>仓库</th>
                    </>
                  )}
                  <th>商品</th>
                  <th>颜色</th>
                  <th>件规</th>
                  <th>数量</th>
                  <th>进货单价</th>
                  <th>金额</th>
                </tr>
              </thead>
              <tbody>
                {records.map((r, i) => (
                  <tr key={i}>
                    {detail && (
                      <>
                        <td>
                          {report.details[i].confirmed_at.slice(0, 10)}
                          <small>{report.details[i].doc_no}</small>
                        </td>
                        <td>{report.details[i].warehouse}</td>
                      </>
                    )}
                    <td>{r.title}</td>
                    <td>{r.color || "—"}</td>
                    <td>{r.case_pack ? number(r.case_pack) + r.unit + "/件" : "—"}</td>
                    <td>
                      {number(r.quantity)}
                      {r.unit}
                    </td>
                    <td>{money(r.unit_cost)}</td>
                    <td>{money(r.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="sa-total">
              已核价合计　{qty(report.quantities)}　{money(report.total)}
            </div>
          </div>
        </div>
        <div className="sa-tools">
          {message && <span role="status">{message}</span>}
          <Button variant="outline" disabled={busy} onClick={() => send("copy")}>
            <Copy />
            复制明细
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => send("image")}>
            <ImageDown />
            保存图片
          </Button>
          <Button disabled={busy} onClick={() => send("xlsx")}>
            <FileSpreadsheet />
            导出 Excel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
