import { useEffect, useState } from "react";
import { request } from "@/api";
import { MakingPage, type Project } from "../products/pouch-pricing";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Plus, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ProductSearchProps } from "./types";
import { SalesNumberInput } from "./sales-number-input";
import {
  money,
  productColorCount,
  productDisplaySpec,
  productDisplayTitle,
  productVariants
} from "./utils";

function SalesProductSearch({
  productKeyword,
  productResults,
  lineQty,
  loading,
  addedProductIds = [],
  onKeywordChange,
  onQtyChange,
  onSearchProducts,
  onAddMaking,
  onAddLine
}: ProductSearchProps) {
  const addedSet = new Set(addedProductIds);
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<Project>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState("");
  const keyword = productKeyword.trim();
  const visible = Boolean(keyword || showAll);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    setError("");
    request<Project[]>("/api/making/projects", {signal:controller.signal})
      .then(items => {
        if (!controller.signal.aborted) setProjects(items.filter(p => p.config.enabled));
      })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [visible, showAll]);
  const matches = projects.filter(p => showAll || p.name.includes(keyword));
  function close() {
    setSelected(undefined);
    setShowAll(false);
  }

  return (
    <div className="sales-create-product">
      <div className="sales-create-product-search">
        <Input
          value={productKeyword}
          placeholder="搜索礼盒、现货或制作项目"
          onChange={(event) => { close(); onKeywordChange(event.target.value); }}
          onKeyDown={(event) => {
            if (event.key === "Enter") onSearchProducts();
          }}
        />
        <SalesNumberInput
          ariaLabel="加入数量"
          value={lineQty}
          onValueChange={onQtyChange}
        />
        <Button variant="outline" type="button" onClick={onSearchProducts}>
          <Search /><span className="sj-sr-only">搜索商品</span>
        </Button>
        <Button className="sale-add-project" type="button" variant="outline" aria-expanded={showAll || !!selected}
          onClick={() => showAll || selected ? close() : setShowAll(true)}>
          <Plus data-icon="inline-start" /> 添加制作项目
        </Button>
      </div>

      {keyword && !showAll && !selected && matches.length > 0 && (
        <div className="sales-making-results" aria-label="制作项目">
          {matches.map(project => (
            <Button key={project.code} type="button" variant="outline" onClick={() => setSelected(project)}>
              <Badge variant="secondary">制作</Badge>{project.name}
            </Button>
          ))}
        </div>
      )}
      <Dialog open={showAll || !!selected} onOpenChange={open => { if (!open) close(); }}>
        <DialogContent className="sale-project-dialog" aria-describedby={undefined}>
          <DialogTitle>添加制作项目</DialogTitle>
          <div className="sales-making-results">
            {projects.map(project => (
              <Button type="button" key={project.code} variant={selected?.code === project.code ? "default" : "outline"}
                onClick={()=>setSelected(project)}>{project.name}</Button>
            ))}
            {!projects.length && <span>{error || "暂无可用制作项目"}</span>}
          </div>
          {selected && <MakingPage key={selected.code} selected={selected} onAdd={line => {
            onAddMaking(line);
            close();
            if (keyword && selected.name.includes(keyword)) onKeywordChange("");
          }} />}
        </DialogContent>
      </Dialog>

      {loading === "product" ? (
        <Empty className="sales-create-inline-empty">
          <EmptyHeader>
            <EmptyTitle>商品搜索中</EmptyTitle>
            <EmptyDescription>正在按名称、分类和颜色搜索。</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}

      {productResults.length ? (
        <div className="sales-create-product-results" aria-label="商品搜索结果">
          {productResults.map((product) => (
            <article className="sales-create-product-card" key={product.id || product.product_id}>
              <header>
                <div>
                  <strong>{productDisplayTitle(product)}</strong>
                  <div className="sales-create-product-meta">
                    {product.product_category_text ? <span className="sales-create-product-category">{product.product_category_text}</span> : null}
                    {product.piece_text ? <span className="sales-create-product-piece">件规：{product.piece_text}</span> : null}
                  </div>
                </div>
                <Badge variant="outline">{productColorCount(product)} 个颜色</Badge>
              </header>
              <div className="sales-create-variant-list">
                {productVariants(product).map((variant) => {
                  const variantId = Number(variant.id || variant.product_id || product.id || product.product_id || 0);
                  const alreadyAdded = addedSet.has(variantId);
                  const stockLabel = Number(variant.is_stock_item ?? product.is_stock_item ?? 1) ? "扣库存" : "不扣库存";
                  return (
                    <Button
                      type="button"
                      variant={alreadyAdded ? "secondary" : "outline"}
                      className={cn("sales-create-variant", alreadyAdded && "is-selected")}
                      key={`${product.id || product.product_id}-${variantId}-${productDisplaySpec(variant)}`}
                      disabled={loading === `line-${variantId}`}
                      onClick={() => onAddLine(product, variant)}
                    >
                      <strong>{productDisplaySpec(variant)}</strong>
                      <span>{money(variant.price || variant.min_price || product.price || 0)} · {alreadyAdded ? "已加入" : stockLabel}</span>
                    </Button>
                  );
                })}
              </div>
            </article>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export { SalesProductSearch };
