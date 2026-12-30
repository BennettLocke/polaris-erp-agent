import { useEffect, useState, type ReactNode } from "react";
import { request } from "@/api";
import { MakingTabs, MakingPage, type Project } from "../products/pouch-pricing";
import { groupProjects } from "../products/making-groups";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ChevronRight, Factory, Package, Plus, Printer, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ProductSearchProps } from "./types";
import { SalesNumberInput } from "./sales-number-input";
import {
  hasVariantPriceDiff,
  money,
  productBasePrice,
  productDisplaySpec,
  productDisplayTitle,
  productThumbnailUrl,
  productVariantPrice,
  productVariants,
  productVariantSwatch
} from "./utils";

const MAKING_STYLE_LABELS: Record<string, string> = {
  center_seal: "中封泡袋",
  side_seal: "侧封泡袋"
};

function makingProjectMeta(project: Project) {
  if (!("bag_styles" in project)) return "按" + project.config.unit + "计价";
  const styles = (project.bag_styles || [])
    .map((style) => project.models[style]?.label || MAKING_STYLE_LABELS[style] || style)
    .filter(Boolean);
  return styles.length ? `${styles.join(" / ")} · 实时试算报价` : "按工艺与数量实时报价";
}

export function ProductSearchInput({ value, placeholder, label, onChange, onSearch }: {
  value: string; placeholder: string; label?: string; onChange: (value: string) => void; onSearch: () => void;
}) {
  return <Input value={value} aria-label={label} placeholder={placeholder}
    onChange={event => onChange(event.target.value)}
    onKeyDown={event => { if (event.key === "Enter") onSearch(); }} />;
}

export function ProductVariantButton({
  spec, swatch, selected, price, disabled, onSelect, selectedLabel = "已加入", children
}: {
  spec: string; swatch: string; selected: boolean; price?: string; disabled?: boolean;
  onSelect: () => void; selectedLabel?: string; children?: ReactNode;
}) {
  return <Button type="button" variant={selected ? "secondary" : "outline"} size="xs"
    className={cn("sales-create-variant whitespace-nowrap shrink-0", selected && "is-selected")}
    disabled={disabled} onClick={onSelect}>
    <i className="sales-create-variant-dot" style={{ backgroundColor: swatch }} aria-hidden="true" />
    <span className="sales-create-variant-name">{spec}</span>
    {price && <span className="sales-create-variant-price">{price}</span>}
    {selected && <span className="sales-create-variant-added">{selectedLabel}</span>}
    {children}
  </Button>;
}

function SalesProductSearch({
  customerId,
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
  const [brokenImages, setBrokenImages] = useState<Record<string, true>>({});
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
  const current = selected ?? (showAll ? groupProjects(projects).flatMap(g=>g.projects)[0] : undefined);
  const matches = keyword && !showAll && !selected
    ? projects.filter(p => p.name.includes(keyword)
      || ("bag_styles" in p && "泡袋".includes(keyword))
      || (p.code === "pouch_hotstamp_small" && "小机器烫金泡袋".includes(keyword))
      || (p.code === "pouch_hotstamp_factory"
        && ["厂里烫金泡袋", "厂家烫金泡袋", "大机器烫金泡袋"].some(alias => alias.includes(keyword))))
    : [];
  const hasAnyThumb = productResults.some((product) => {
    const url = productThumbnailUrl(product);
    return Boolean(url && !brokenImages[url]);
  });
  const hasResults = matches.length > 0 || productResults.length > 0;
  function close() {
    setSelected(undefined);
    setShowAll(false);
  }

  return (
    <div className="sales-create-product">
      <div className="sales-create-product-search">
        <ProductSearchInput value={productKeyword} placeholder="搜索礼盒、现货或加工服务"
          onChange={value => { close(); onKeywordChange(value); }} onSearch={onSearchProducts} />
        <SalesNumberInput
          ariaLabel="加入数量"
          value={lineQty}
          onValueChange={onQtyChange}
        />
        <Button variant="outline" type="button" onClick={onSearchProducts}>
          <Search /><span className="sj-sr-only">搜索商品</span>
        </Button>
        <Button className="sale-add-project whitespace-nowrap shrink-0" type="button" variant="outline" aria-expanded={showAll || !!selected}
          onClick={() => showAll || selected ? close() : setShowAll(true)}>
          <Plus data-icon="inline-start" /> 添加加工服务
        </Button>
      </div>

      <Dialog open={showAll || !!selected} onOpenChange={open => { if (!open) close(); }}>
        <DialogContent className="sale-project-dialog" aria-describedby={undefined}>
          <DialogTitle>添加加工服务</DialogTitle>
          <MakingTabs projects={projects} selected={current} change={setSelected}/>
          {!projects.length && <span>{error || "暂无可用加工服务"}</span>}
          {current && <MakingPage key={current.code+"-"+customerId} customerId={customerId} selected={current} onAdd={line => {
            onAddMaking(line);
            close();
            if (keyword) onKeywordChange("");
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

      {hasResults ? (
        <div className="sales-create-product-results" aria-label="商品搜索结果">
          {matches.map((project) => {
            const isSmallMachine = project.code === "pouch_hotstamp_small";
            return (
              <Button
                key={project.code}
                type="button"
                variant="ghost"
                className="sales-create-product-row sales-create-making-row"
                onClick={() => setSelected(project)}
              >
                <div className="sales-create-product-info">
                  {hasAnyThumb ? (
                    <span className="sales-create-product-thumb sales-create-product-thumb--icon" aria-hidden="true">
                      {isSmallMachine ? <Printer /> : <Factory />}
                    </span>
                  ) : null}
                  <div className="sales-create-product-text">
                    <div className="sales-create-product-title-line">
                      <strong className="sales-create-product-title">{project.name}</strong>
                      <Badge variant="secondary" className="sales-making-badge">加工服务</Badge>
                    </div>
                    <div className="sales-create-product-meta">
                      <span className="sales-create-product-category">{makingProjectMeta(project)}</span>
                    </div>
                  </div>
                </div>
                <span className="sales-create-product-price sales-making-price">按量计价</span>
                <div className="sales-create-making-action">
                  <span className="sales-making-action-pill">
                    配置并加入
                    <ChevronRight aria-hidden="true" />
                  </span>
                </div>
              </Button>
            );
          })}

          {productResults.map((product) => {
            const title = productDisplayTitle(product);
            const variants = productVariants(product);
            const basePrice = productBasePrice(product);
            const thumbUrl = productThumbnailUrl(product);
            const showThumbImg = Boolean(thumbUrl && !brokenImages[thumbUrl]);
            const hasMeta = Boolean(product.product_category_text || product.piece_text);

            return (
              <article className="sales-create-product-row" key={product.id || product.product_id}>
                <div className="sales-create-product-info">
                  {hasAnyThumb ? (
                    showThumbImg ? (
                      <img
                        className="sales-create-product-thumb"
                        src={thumbUrl}
                        alt={title}
                        loading="lazy"
                        onError={() => setBrokenImages((prev) => (prev[thumbUrl] ? prev : { ...prev, [thumbUrl]: true }))}
                      />
                    ) : (
                      <span className="sales-create-product-thumb sales-create-product-thumb--icon" aria-hidden="true">
                        <Package />
                      </span>
                    )
                  ) : null}
                  <div className="sales-create-product-text">
                    <strong className="sales-create-product-title" title={title}>{title}</strong>
                    {hasMeta ? (
                      <div className="sales-create-product-meta">
                        {product.product_category_text ? (
                          <span className="sales-create-product-category" title={product.product_category_text}>
                            {product.product_category_text}
                          </span>
                        ) : null}
                        {product.product_category_text && product.piece_text ? (
                          <span className="sales-create-product-sep" aria-hidden="true">·</span>
                        ) : null}
                        {product.piece_text ? (
                          <span className="sales-create-product-piece">{product.piece_text}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>

                <span className="sales-create-product-price">{money(basePrice)}</span>

                <div className="sales-create-variant-list">
                  {variants.map((variant) => {
                    const variantId = Number(variant.id || variant.product_id || product.id || product.product_id || 0);
                    const spec = productDisplaySpec(variant);
                    const variantPrice = productVariantPrice(product, variant);
                    const priceDiff = hasVariantPriceDiff(basePrice, variantPrice);
                    const swatchHex = productVariantSwatch(product, variant);
                    const alreadyAdded = addedSet.has(variantId);

                    return (
                      <ProductVariantButton
                        key={`${product.id || product.product_id}-${variantId}-${spec}`}
                        spec={spec} swatch={swatchHex} selected={alreadyAdded}
                        price={priceDiff ? money(variantPrice) : undefined}
                        disabled={loading === `line-${variantId}`}
                        onSelect={() => onAddLine(product, variant)}
                      />
                    );
                  })}
                </div>
              </article>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export { SalesProductSearch };
