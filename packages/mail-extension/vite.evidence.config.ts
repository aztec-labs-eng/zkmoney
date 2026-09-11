import { defineConfig } from "vite"
import { realpathSync } from "node:fs"
export default defineConfig({
  root: new URL("./evidence", import.meta.url).pathname,
  cacheDir: new URL("./.cache-evidence", import.meta.url).pathname,
  optimizeDeps: { exclude: ["pdfjs-dist", "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"] },
  resolve: {
    alias: {
      "@obsidion/front-core/invoice-evidence": new URL(
        "../front-core/src/invoice-evidence/index.ts",
        import.meta.url,
      ).pathname,
      "@obsidion/mail-core": new URL("../mail-core/src/index.ts", import.meta.url).pathname,
      "pdfjs-dist": new URL("../front-core/node_modules/pdfjs-dist", import.meta.url).pathname,
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4179,
    strictPort: true,
    fs: {
      allow: [
        new URL("../../", import.meta.url).pathname,
        realpathSync(new URL("../../node_modules", import.meta.url)),
      ],
    },
  },
  build: { target: "es2022", outDir: "../dist-evidence", emptyOutDir: true },
})
