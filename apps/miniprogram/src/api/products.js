import { request } from './request';
import { getCategories } from './categories';
import { normalizeProductDetail, normalizeProductPage } from '../utils/product';

let categoryCachePromise = null;

function getCategoryCache() {
  if (!categoryCachePromise) {
    categoryCachePromise = getCategories().catch((error) => {
      categoryCachePromise = null;
      throw error;
    });
  }
  return categoryCachePromise;
}

function productSearchKeyword(product = {}) {
  return product.sku_no || product.coding || product.product_code || product.title || product.name || '';
}

function isSameProductGroup(product = {}, item = {}) {
  if (product.spu_id && item.spu_id && String(product.spu_id) === String(item.spu_id)) return true;
  const productCode = productSearchKeyword(product);
  return Boolean(productCode && [item.sku_no, item.coding, item.product_code].some((value) => String(value || '') === String(productCode)));
}

function pickRelatedGroupFields(product = {}, related = {}) {
  if (!related || !Object.keys(related).length) return {};
  return {
    available_colors: product.available_colors || related.available_colors,
    color_count: product.color_count || related.color_count,
    color_names: product.color_names || related.color_names,
    color_text: product.color_text || related.color_text,
    product_group_data: product.product_group_data || related.product_group_data,
    spec_count: product.spec_count || related.spec_count,
  };
}

function getRelatedProductGroup(product = {}) {
  if (product.product_group_data && product.product_group_data.length) return Promise.resolve({});
  const keyword = productSearchKeyword(product);
  if (!keyword) return Promise.resolve({});

  return request('/api/mini/search/datalist', {
    method: 'POST',
    data: { page: 1, page_size: 1, wd: keyword },
  }).then((data) => {
    const items = data.data || data.list || data.items || [];
    return items.find((item) => isSameProductGroup(product, item)) || items[0] || {};
  }).catch(() => ({}));
}

export function getProducts(params = {}) {
  return request('/api/mini/search/datalist', {
    method: 'POST',
    auth: false,
    data: {
      page: params.page || 1,
      page_size: params.page_size || 20,
      wd: params.keyword || '',
      category_id: params.category_id || '',
      category_ids: params.category_ids || params.categoryIds || [],
      sort: params.sort || '',
      ...(params.category_cycle ? {
        category_cycle: true,
        cycle_slot: params.cycle_slot || 0,
        cycle_cursor: params.cycle_cursor || 0,
      } : {}),
    },
  }).then(normalizeProductPage);
}

export function getProductDetail(id) {
  const detailPromise = request('/api/mini/goods/detail', {
    method: 'POST',
    data: { id },
  });

  return detailPromise.then((detailData) => Promise.allSettled([
    getCategoryCache(),
    getRelatedProductGroup(detailData.goods || {}),
  ]).then(([categoriesResult, relatedResult]) => {
    const goods = detailData.goods || {};
    const related = relatedResult.status === 'fulfilled' ? relatedResult.value : {};
    const mergedGoods = {
      ...goods,
      ...pickRelatedGroupFields(goods, related),
    };
    return normalizeProductDetail(mergedGoods, {
      categories: categoriesResult.status === 'fulfilled' ? categoriesResult.value : [],
    });
  }));
}
