import assert from "node:assert/strict";
import test from "node:test";

import {
  hasVariantPriceDiff,
  productBasePrice,
  productThumbnailUrl,
  productVariantPrice,
  productVariantSwatch,
  resolveColorSwatchHex
} from "../apps/admin/src/components/business/sales-create/utils.ts";

test("productBasePrice picks uniform or modal price and flags only differing variant prices", () => {
  const uniform = {
    id: 100,
    price: "22.00",
    product_group_data: [
      { id: 101, spec: "咖色", price: "22.00" },
      { id: 102, spec: "橙色", price: "22.00" },
      { id: 103, spec: "红色", price: "22.00" },
      { id: 104, spec: "蓝色", price: "22.00" },
      { id: 105, spec: "黄色", price: "22.00" }
    ]
  };
  const uniformBase = productBasePrice(uniform);
  assert.equal(uniformBase, 22);
  for (const variant of uniform.product_group_data) {
    assert.equal(hasVariantPriceDiff(uniformBase, productVariantPrice(uniform, variant)), false);
  }

  const mixed = {
    id: 200,
    price: "22.00",
    product_group_data: [
      { id: 201, spec: "咖色", price: "22.00" },
      { id: 202, spec: "橙色", price: "22.00" },
      { id: 203, spec: "金色", price: "25.00" },
      { id: 204, spec: "蓝色", price: "22.00" }
    ]
  };
  const mixedBase = productBasePrice(mixed);
  assert.equal(mixedBase, 22);
  assert.equal(hasVariantPriceDiff(mixedBase, productVariantPrice(mixed, mixed.product_group_data[0])), false);
  assert.equal(hasVariantPriceDiff(mixedBase, productVariantPrice(mixed, mixed.product_group_data[2])), true);

  const tied = {
    id: 300,
    product_group_data: [
      { id: 301, spec: "红色", price: "24.00" },
      { id: 302, spec: "蓝色", price: "20.00" }
    ]
  };
  assert.equal(productBasePrice(tied), 20);
});

test("productThumbnailUrl resolves SPU image, comma-separated images, or variant fallback", () => {
  assert.equal(
    productThumbnailUrl({ spu_main_image_url: "/media/spu.jpg", images: "/media/other.jpg" }),
    "/media/spu.jpg"
  );
  assert.equal(
    productThumbnailUrl({ images: " /media/first.jpg , /media/second.jpg " }),
    "/media/first.jpg"
  );
  assert.equal(
    productThumbnailUrl({ spu_main_image_url: "https://cdn.example.com/box.jpg?x-oss-process=image/resize,w_200" }),
    "https://cdn.example.com/box.jpg?x-oss-process=image/resize,w_200"
  );
  assert.equal(
    productThumbnailUrl({ spu_main_image_url: "data:image/svg+xml;utf8,%3Csvg%3E%3C/svg%3E" }),
    "data:image/svg+xml;utf8,%3Csvg%3E%3C/svg%3E"
  );
  assert.equal(
    productThumbnailUrl({
      product_group_data: [
        { id: 1, spec: "咖色" },
        { id: 2, spec: "橙色", spec_image_url: "/media/sku-orange.jpg" }
      ]
    }),
    "/media/sku-orange.jpg"
  );
  assert.equal(productThumbnailUrl({ id: 9, title: "无图商品" }), "");
});

test("productVariantSwatch prefers explicit SKU hex and falls back to Chinese color names", () => {
  const product = {
    id: 100,
    model_config: {
      sku_colors: {
        "101": "#8B4513",
        "102": "not-a-hex"
      }
    },
    flat_design: {
      revision: 1,
      faces: [],
      sku_colors: {
        "103": "#C81E1E"
      }
    }
  };
  assert.equal(productVariantSwatch(product, { id: 101, spec: "咖色" }), "#8B4513");
  assert.equal(productVariantSwatch(product, { id: 102, spec: "橙色" }), "#f97316");
  assert.equal(productVariantSwatch(product, { id: 103, spec: "红色" }), "#C81E1E");
  assert.equal(resolveColorSwatchHex("蓝色"), "#2563eb");
  assert.equal(resolveColorSwatchHex("黄色"), "#eab308");
  assert.equal(resolveColorSwatchHex("默认颜色"), "#d4d4d8");
});
