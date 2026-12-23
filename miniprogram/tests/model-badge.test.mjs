import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import { compile, parse } from '@vue/compiler-dom';
import { parse as parseSfc } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import postcss from 'postcss';
import { normalizeProductPage } from '../src/utils/product.js';

const source = readFileSync(new URL('../src/components/SjCategoryProductCard.vue', import.meta.url), 'utf8');
const template = parseSfc(source).descriptor.template.content;
const render = new Function('Vue', compile(template, {
  mode: 'function', prefixIdentifiers: true, isCustomElement: () => true,
}).code)(Vue);

function card(product, codePosition = 'top') {
  const context = { buildCategoryCoverUrl: value => value, buildProductDetailUrl: value => value, navigateToPage() {} };
  vm.createContext(context);
  const script = source.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/^import[^;]+;\s*$/gm, '').replace('export default', 'globalThis.options =');
  vm.runInContext(script, context);
  const instance = { product, codePosition, compact: false, emptyText: '', ...context.options.data() };
  for (const [key, value] of Object.entries(context.options.computed)) Object.defineProperty(instance, key, { get: () => value.call(instance) });
  return instance;
}

function rendered(node) {
  if (!node || node.type === Vue.Comment) return [];
  if (Array.isArray(node)) return node.flatMap(rendered);
  if (typeof node === 'string') return [{ text: node, children: [] }];
  return [{
    classes: String(node.props?.class || '').split(' '),
    tag: node.type,
    src: node.props?.src,
    children: rendered(node.children),
  }];
}

function descendants(nodes) {
  return nodes.flatMap(node => [node, ...descendants(node.children)]);
}

const hasClass = (node, suffix) => node.classes?.includes(`sj-category-product-card__${suffix}`);
const textOf = node => node.text || node.children.map(textOf).join('');

for (const codePosition of ['top', 'footer']) {
  for (const hasCode of [false, true]) {
    for (const hasModel of [false, true]) {
      for (const colorCount of [0, 1, 2, 10]) {
        test(`${codePosition}: code=${hasCode}, model=${hasModel}, colors=${colorCount} renders only the intended badges`, () => {
          const instance = card({ productCode: hasCode ? 'SJ1646' : '', has_model: hasModel, colorCount, priceText: '¥9999.99' }, codePosition);
          const nodes = descendants(rendered(render(instance, [])));
          const badges = nodes.filter(node => hasClass(node, 'badge'));
          const colorLabel = colorCount > 1 ? `${colorCount}色可选` : '';
          const expected = codePosition === 'top'
            ? [hasCode ? 'SJ1646' : '', colorLabel, hasModel ? '3D' : ''].filter(Boolean)
            : [hasModel ? '3D' : hasCode ? 'SJ1646' : ''].filter(Boolean);
          assert.deepEqual(badges.map(textOf), expected);
          assert.ok(badges.length <= (codePosition === 'top' ? 3 : 1));
          const grayPills = badges.filter(node => hasClass(node, 'badge--option'));
          assert.equal(grayPills.length, codePosition === 'top' ? Number(Boolean(colorLabel)) : 0);
          assert.equal(badges.filter(node => hasClass(node, 'badge--model')).length, Number(hasModel));
          const icons = nodes.filter(node => hasClass(node, 'model-icon'));
          assert.equal(icons.length, Number(hasModel));
          if (hasModel) assert.equal(icons[0].src, '/static/icons/lucide/model-box-gray.svg');
          assert.deepEqual(nodes.filter(node => hasClass(node, 'price')).map(textOf), ['¥9999.99']);
          assert.equal(nodes.filter(node => hasClass(node, 'info-badges--top')).length, Number(codePosition === 'top' && expected.length > 0));
          assert.equal(nodes.filter(node => hasClass(node, 'info-badges--footer')).length, Number(codePosition === 'footer' && expected.length > 0));
        });
      }
    }
  }
}

test('boolean list model flags survive normalization without requesting any detail or model URL', () => {
  const page = normalizeProductPage({ data: [{ id: 1, has_model: true }, { id: 2, has_model: false }, { id: 3 }], total: 3 });
  assert.deepEqual(page.data.map(item => card(item).hasModel), [true, false, false]);
  for (const product of page.data) assert.equal(product.modelUrl, '');
});

test('every 3D badge uses a cube icon inside the information area, never the product image', () => {
  const badges = [];
  const visit = (node, ancestors = []) => {
    const cls = node.props?.find(prop => prop.name === 'class')?.value?.content || '';
    if (cls.split(' ').includes('sj-category-product-card__model-icon')) badges.push({ node, ancestors });
    for (const child of node.children || []) visit(child, [...ancestors, cls]);
  };
  visit(parse(parseSfc(source).descriptor.template.content));
  assert.ok(badges.length >= 1);
  for (const { node, ancestors } of badges) {
    assert.ok(ancestors.some(cls => cls.includes('sj-category-product-card__body')));
    assert.ok(!ancestors.some(cls => cls === 'sj-category-product-card__media'));
    assert.equal(node.tag, 'image');
    assert.ok(node.props.some(prop => prop.value?.content === '/static/icons/lucide/model-box-gray.svg'));
  }
  assert.doesNotMatch(template, /3D视图|3D预览/);
  assert.match(source, /\.sj-category-product-card__badge--model\s*\{[^}]*box-shadow:\s*none/);
});

test('gray cube keeps the existing Lucide geometry with an explicit shared gray stroke', () => {
  const original = readFileSync(new URL('../src/static/icons/lucide/model-box.svg', import.meta.url), 'utf8');
  const grayUrl = new URL('../src/static/icons/lucide/model-box-gray.svg', import.meta.url);
  assert.ok(existsSync(grayUrl), 'gray cube variant must exist');
  const gray = readFileSync(grayUrl, 'utf8');
  assert.equal(gray.replace(/\r\n/g, '\n'), original.replace('stroke="currentColor"', 'stroke="#52525b"').replace(/\r\n/g, '\n'));
});

test('narrow top badge rows wrap independent badges instead of hiding color counts', () => {
  assert.match(template, /class="sj-category-product-card__color-label"/);
  assert.match(source, /\.sj-category-product-card__info-badges--top\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.doesNotMatch(source, /__color-label\s*\{\s*display:\s*none/);
});

test('independent model badges reuse the detail thumbnail pastel gradient while color badges stay gray', () => {
  const gallery = readFileSync(new URL('../src/components/SjProductGallery.vue', import.meta.url), 'utf8');
  const declarations = (sfc, selector) => {
    const values = {};
    postcss.parse(parseSfc(sfc).descriptor.styles[0].content).walkRules(rule => {
      if (rule.selector === selector) rule.walkDecls(decl => { values[decl.prop] = decl.value; });
    });
    return values;
  };
  const model = declarations(source, '.sj-category-product-card__badge--model');
  const color = declarations(source, '.sj-category-product-card__badge--option');
  const detail = declarations(gallery, '.sj-product-gallery__model-button');
  assert.match(model.background, /^linear-gradient\(/);
  assert.equal(model.background, detail.background);
  assert.equal(model.color, color.color);
  assert.equal(color.background, '#f4f4f5');
  assert.equal(model['box-shadow'], 'none');
});
