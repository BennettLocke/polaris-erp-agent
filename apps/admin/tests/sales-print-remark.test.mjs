import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createServer } from "vite";

test("merged print preview keeps a blank row and safely renders only selected notes", async (t) => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } });
  t.after(() => server.close());
  const { SalesMergePreviewPage } = await server.ssrLoadModule("/src/components/business/sales-list/sales-merge-preview-page.tsx");
  const { queryKeys } = await server.ssrLoadModule("/src/lib/admin-query.ts");
  globalThis.window = { location: { search: "?base=1&ids=1,2" } };
  t.after(() => { delete globalThis.window; });
  function preview(note) {
    const client = new QueryClient();
    client.setQueryData(queryKeys.sales.mergeCandidates(1), {
      customer: { name: "测试" },
      orders: [note, " ", "未选备注"].map((value, index) => ({
        id: index + 1, sales_no: "SO" + (index + 1), note: value, items: []
      }))
    });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(SalesMergePreviewPage)));
  }
  assert.match(preview(""), /<strong>备注：<\/strong><div><\/div>/);
  const long = "A".repeat(500);
  const html = preview(`<script>&"'\n${long}`);
  assert.ok(html.includes(`SO1：&lt;script&gt;&amp;&quot;&#x27;\n${long}`));
  assert.doesNotMatch(html, /未选备注|<script>|SO2：/);
});
