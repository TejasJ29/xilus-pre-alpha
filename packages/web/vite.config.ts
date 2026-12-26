import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const root = resolve(import.meta.dirname, "..", "..");

export default defineConfig({
  server: {
    host: "127.0.0.1",
    cors: false,
    // Without this the development server would hand out any file of the project, also data/app.db.
    fs: { allow: [import.meta.dirname, resolve(root, "packages/core/src"), resolve(root, "node_modules")] },
  },
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      input: ["index.html", "classic.html", "studio.html"].map((page) => resolve(import.meta.dirname, page)),
    },
    // Small fonts would become data: links, which our Content-Security-Policy blocks.
    assetsInlineLimit: 0,
    // The default polyfill is an inline script, which our Content-Security-Policy blocks.
    modulePreload: { polyfill: false },
  },
});
