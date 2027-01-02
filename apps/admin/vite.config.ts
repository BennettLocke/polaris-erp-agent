import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  base: "/admin/",
  plugins: [react()],
  resolve: {
    dedupe: ["three"],
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url))
    }
  },
  build: {
    outDir: "../../src/channels/http_api/admin_dist",
    rollupOptions: {
      input: ["index.html", "suite.html", "design-share.html", "wecom-sidebar.html"],
      output: {
        manualChunks(id) {
          if (id.includes("vite/preload-helper")) return "preload";
          if (/\/components\/business\/(products|settings)\/index\.ts$/.test(id)) return "catalog";
          if (!id.includes("/node_modules/")) return;
          if (id.endsWith("/three/build/three.core.js")) return "three-core";
          if (id.includes("/three/")) return;
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react";
          return "vendor";
        }
      }
    },
    emptyOutDir: true
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8081"
    }
  }
});
